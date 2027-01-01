import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { Peer } = await vite.ssrLoadModule('/src/services/webrtc.ts');

const PARTITION = 64_000;
const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 100; i += 1) await tick(); };
async function waitFor(predicate) {
  for (let i = 0; i < 2000 && !predicate(); i += 1) await tick();
  assert.ok(predicate(), 'condition was not reached');
}

function createPeer(t, { send, onFileReceived = () => {} }) {
  const transfers = [];
  const peer = new Peer({
    signaling: {}, peerId: 'remote', sessionId: 'session',
    requestConsent: async () => true,
    onFileReceived,
    onTransfer: state => transfers.push(state),
  });
  const channel = { readyState: 'open', close() {}, send };
  peer.setupDataChannel(channel);
  t.after(() => peer.destroy());
  return { peer, transfers, receive: message => channel.onmessage({ data: JSON.stringify(message) }), channel };
}

// Connects two peers. `tamper` can change a control message on its way to the other side.
function pair(t, { tamper = () => {}, onFileReceived = () => {} } = {}) {
  const frames = [];
  const received = { a: [], b: [] };
  const sides = {};
  for (const [name, other] of [['a', 'b'], ['b', 'a']]) {
    sides[name] = createPeer(t, {
      onFileReceived: file => {
        onFileReceived(name, file);
        received[name].push(file);
      },
      send(data) {
        let payload = data.buffer ?? data;
        if (typeof data === 'string') {
          const message = JSON.parse(data);
          frames.push({ from: name, type: message.type, id: message.id });
          tamper(name, message);
          payload = JSON.stringify(message);
        } else {
          frames.push({ from: name, type: 'bytes' });
        }
        queueMicrotask(() => sides[other].peer.dc?.onmessage({ data: payload }));
      },
    });
  }
  return { a: sides.a.peer, b: sides.b.peer, transfers: sides.a.transfers, frames, received };
}

// Transfer states without repeated progress updates.
const statuses = transfers => transfers
  .map(state => state && `${state.name}:${state.status}`)
  .filter((state, i, all) => state !== all[i - 1]);

const shrinkOffer = name => (from, message) => {
  if (from === 'a' && message.type === 'file-offer' && message.name === name) message.size = 10;
};

function trackUnhandled(t) {
  const errors = [];
  const onUnhandled = error => errors.push(error);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  return errors;
}

test('an oversized chunk stops the sender at once and the next file arrives intact', async t => {
  const { a, b, frames, received, transfers } = pair(t, { tamper: shrinkOffer('broken') });
  a.sendFiles([new File([new Uint8Array(3_000_000)], 'broken'), new File(['hello'], 'next')]);

  await waitFor(() => received.b.length === 1);
  await settle();
  assert.equal(received.b[0].name, 'next');
  assert.deepEqual(statuses(transfers), [
    'broken:waiting', 'broken:sending', 'broken:failed', 'next:waiting', 'next:sending', null,
  ]);
  assert.equal(await received.b[0].blob.text(), 'hello');

  const nextOffer = frames.findIndex(frame => frame.type === 'file-offer' && frame.id === 2);
  assert.equal(frames.slice(nextOffer).filter(frame => frame.type === 'bytes').length, 1);
  assert.ok(a.fileTransfer.isIdle());
  assert.ok(b.fileTransfer.isIdle());
});

test('an error while handing over the received file releases the sender queue', async t => {
  const { a, b, received, transfers } = pair(t, {
    onFileReceived: (_, file) => { if (file.name === 'broken') throw new Error('handover failed'); },
  });
  a.sendFiles([new File(['data'], 'broken'), new File(['hello'], 'next')]);

  await waitFor(() => received.b.length === 1);
  await settle();
  assert.equal(received.b[0].name, 'next');
  assert.deepEqual(statuses(transfers), [
    'broken:waiting', 'broken:sending', 'broken:failed', 'next:waiting', 'next:sending', null,
  ]);
  assert.ok(a.fileTransfer.isIdle());
  assert.ok(b.fileTransfer.isIdle());
});

test('a receive failure leaves the opposite transfer with the same id running', async t => {
  const { a, b, frames, received, transfers } = pair(t, { tamper: shrinkOffer('broken') });
  const content = new Uint8Array(3_000_000).fill(7);
  a.sendFiles([new File([content], 'broken')]);
  b.sendFiles([new File([content], 'opposite')]);

  await waitFor(() => received.a.length === 1 && a.fileTransfer.isIdle() && b.fileTransfer.isIdle());
  assert.deepEqual(new Uint8Array(await received.a[0].blob.arrayBuffer()), content);
  assert.equal(received.b.length, 0);
  assert.deepEqual(statuses(transfers), ['broken:waiting', 'broken:sending', 'broken:failed']);

  const failure = frames.findIndex(frame => frame.type === 'receive-failed');
  assert.deepEqual(frames[failure], { from: 'b', type: 'receive-failed', id: 1 });
  // The opposite transfer also uses id 1 and was still active when the failure was reported.
  assert.ok(failure < frames.findIndex(frame => frame.from === 'a' && frame.type === 'file-received' && frame.id === 1));
  assert.ok(!frames.some(frame => frame.type === 'cancel'));
});

test('a late failure of a previous transfer does not affect the current one', async t => {
  const sent = [];
  const { peer, receive, transfers } = createPeer(t, {
    send: data => sent.push(typeof data === 'string' ? JSON.parse(data) : { type: 'bytes' }),
  });
  const has = (type, id) => sent.some(message => message.type === type && message.id === id);

  peer.sendFiles([new File(['A'], 'a'), new File([new Uint8Array(3_000_000)], 'b'), new File(['C'], 'c')]);
  receive({ type: 'accept', id: 1 });
  await waitFor(() => sent.some(message => message.type === 'bytes'));
  receive({ type: 'receive-failed', id: 1 });
  await waitFor(() => has('file-offer', 2));

  // While waiting for consent.
  receive({ type: 'receive-failed', id: 1 });
  await settle();
  assert.ok(!has('file-offer', 3));

  // While sending.
  receive({ type: 'accept', id: 2 });
  await waitFor(() => has('partition', 2));
  receive({ type: 'receive-failed', id: 1 });
  await settle();
  assert.ok(!has('file-offer', 3));
  const partitions = () => sent.filter(message => message.type === 'partition' && message.id === 2).length;
  const before = partitions();
  receive({ type: 'partition-received', id: 2, offset: before * PARTITION });
  await waitFor(() => partitions() > before);
  assert.ok(!transfers.some(state => state.name === 'b' && state.status === 'failed'));

  receive({ type: 'receive-failed', id: 2 });
  await waitFor(() => has('file-offer', 3));
  assert.deepEqual(statuses(transfers), [
    'a:waiting', 'a:sending', 'a:failed', 'b:waiting', 'b:sending', 'b:failed', 'c:waiting',
  ]);
});

test('unconfirmed data of a failed file does not count towards the next one', async t => {
  const sent = [];
  const { peer, receive } = createPeer(t, {
    send: data => sent.push(typeof data === 'string' ? JSON.parse(data) : { type: 'bytes' }),
  });
  const partitions = id => sent.filter(message => message.type === 'partition' && message.id === id).length;
  const size = 20_000_000;
  peer.sendFiles([new File([new Uint8Array(size)], 'broken'), new File([new Uint8Array(size)], 'next')]);

  receive({ type: 'accept', id: 1 });
  await settle();
  receive({ type: 'partition-received', id: 1, offset: partitions(1) * PARTITION });
  await settle();
  assert.ok(peer.fileTransfer.bytesConfirmed > 0);
  assert.ok(peer.fileTransfer.unconfirmed.size > 0);

  receive({ type: 'receive-failed', id: 1 });
  receive({ type: 'accept', id: 2 });
  await settle();
  // A late confirmation of the failed file must not open the window either.
  receive({ type: 'partition-received', id: 1, offset: PARTITION });
  await settle();

  const ahead = Math.ceil(peer.fileTransfer.window / PARTITION);
  assert.ok(ahead * PARTITION < size);
  assert.equal(partitions(2), ahead);
  assert.equal(peer.fileTransfer.bytesConfirmed, 0);
  assert.equal(peer.fileTransfer.unconfirmed.size, ahead);
});

test('a receive failure on a closed channel is cleaned up without unhandled rejections', async t => {
  const unhandled = trackUnhandled(t);
  let closed = false;
  const attempts = [];
  const { peer, receive, channel } = createPeer(t, {
    send(data) {
      attempts.push(JSON.parse(data).type);
      if (closed) throw new Error('data channel closed');
    },
  });
  receive({ type: 'file-offer', id: 1, name: 'x.txt', size: 2 });
  await tick();
  closed = true;
  channel.onmessage({ data: new Blob(['too long']) });
  await settle();

  assert.deepEqual(attempts, ['accept', 'receive-failed']);
  assert.ok(peer.fileTransfer.isIdle());
  assert.deepEqual(unhandled, []);
});

test('cancellation and disconnect are not reported as receive failures', async t => {
  for (const stop of [
    ({ receive }) => receive({ type: 'cancel', id: 1 }),
    ({ peer }) => peer.destroy(),
  ]) {
    const sent = [];
    const side = createPeer(t, { send: data => sent.push(JSON.parse(data).type) });
    side.receive({ type: 'file-offer', id: 1, name: 'x.txt', size: 10 });
    await tick();
    stop(side);
    await settle();
    assert.deepEqual(sent, ['accept']);
  }
});
