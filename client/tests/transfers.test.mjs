import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
globalThis.window = new EventTarget();
const { Peer } = await vite.ssrLoadModule('/src/services/webrtc.ts');
const { WebRTCController } = await vite.ssrLoadModule('/src/services/webrtccontroller.ts');

const tick = () => new Promise(resolve => setImmediate(resolve));

function createChannel(readyState) {
  const sent = [];
  const channel = {
    readyState,
    bufferedAmount: 0,
    close() { this.readyState = 'closed'; },
    send: data => sent.push(typeof data === 'string' ? JSON.parse(data) : data),
  };
  return { channel, sent, receive: message => channel.onmessage({ data: JSON.stringify(message) }) };
}

function createPeer(t, readyState = 'open') {
  const transfers = [];
  const { channel, sent, receive } = createChannel(readyState);
  const peer = new Peer({
    signaling: {}, peerId: 'test', sessionId: 'session',
    requestConsent: async () => false,
    onFileReceived: () => {},
    onTransfer: state => transfers.push(state),
  });
  peer.pc = { connectionState: 'connected', close() {} };
  peer.setupDataChannel(channel);
  t.after(() => peer.destroy());
  return {
    peer, channel, sent, transfers, receive,
    open() {
      channel.readyState = 'open';
      channel.onopen();
    },
  };
}

// Two devices are known to the controller; `connect` gives one of them an open channel.
function createController(t) {
  const originals = { WebSocket: globalThis.WebSocket, RTCPeerConnection: globalThis.RTCPeerConnection };
  globalThis.WebSocket = class {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 1;
    send() {}
    close() {}
  };
  globalThis.RTCPeerConnection = class {
    connectionState = 'connected';
    createDataChannel() { return { readyState: 'connecting', close() {}, send() {} }; }
    async createOffer() { return { type: 'offer', sdp: 'offer' }; }
    async setLocalDescription() {}
    async getStats() { return new Map(); }
    close() { this.connectionState = 'closed'; }
  };
  const controller = new WebRTCController('local', 'browser');
  t.after(() => {
    controller.destroy();
    Object.assign(globalThis, originals);
  });
  const dispatch = message => controller.signaling.socket.onmessage({ data: JSON.stringify(message) });
  dispatch({ type: 'HELLO', client: { id: 'a' }, peers: [{ id: 'b' }, { id: 'c' }] });
  return {
    controller, dispatch,
    transfers: () => controller.getSnapshot().transfers,
    connect(id) {
      const peer = controller.peerConnections.get(id);
      const connection = createChannel('open');
      peer.setupDataChannel(connection.channel);
      return { peer, ...connection };
    },
  };
}

test('sending waits for the data channel and consent, and clears the entry after the last acknowledgement', async t => {
  const { peer, sent, transfers, open, receive } = createPeer(t, 'connecting');
  const file = new File(['hello'], 'hello.txt');
  peer.sendFiles([file]);
  assert.equal(sent.length, 0);
  assert.equal(transfers.length, 0);

  open();
  assert.equal(sent[0].type, 'file-offer');
  assert.deepEqual(transfers, [
    { status: 'waiting', name: 'hello.txt', size: 5, progress: 0, canCancel: true },
  ]);
  peer.sendFiles([new File([], 'empty.txt')]);
  await tick();
  assert.equal(sent.length, 1);

  receive({ type: 'accept', id: 1 });
  assert.deepEqual(transfers.at(-1), { status: 'sending', name: 'hello.txt', size: 5, progress: 0, canCancel: true });
  await tick();
  assert.equal(transfers.at(-1).canCancel, false);
  receive({ type: 'progress', id: 1, progress: 0.5 });
  for (const progress of [0.4, 2, null, 'x']) receive({ type: 'progress', id: 1, progress });
  assert.equal(transfers.at(-1).progress, 0.5);

  receive({ type: 'file-received', id: 1 });
  assert.deepEqual(transfers.at(-1), { status: 'waiting', name: 'empty.txt', size: 0, progress: 0, canCancel: true });
  receive({ type: 'accept', id: 2 });
  assert.equal(transfers.at(-1).canCancel, false);
  receive({ type: 'file-received', id: 2 });
  assert.equal(transfers.at(-1), null);
});

test('a declined offer is reported and the next file is offered', async t => {
  const { peer, transfers, receive } = createPeer(t);
  peer.sendFiles([new File(['a'], 'a'), new File(['b'], 'b')]);
  receive({ type: 'decline', id: 1 });
  assert.deepEqual(transfers.map(transfer => [transfer.status, transfer.name]), [
    ['waiting', 'a'], ['declined', 'a'], ['waiting', 'b'],
  ]);
  receive({ type: 'decline', id: 2 });
  await tick();
  assert.deepEqual(transfers.at(-1), { status: 'declined', name: 'b' });
});

test('an unanswered offer expires after 60 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { peer, sent, transfers } = createPeer(t);
  peer.sendFiles([new File(['a'], 'a')]);
  t.mock.timers.tick(59_999);
  assert.equal(transfers.at(-1).status, 'waiting');
  t.mock.timers.tick(1);
  await tick();
  assert.deepEqual(transfers.at(-1), { status: 'expired', name: 'a' });
  assert.deepEqual(sent.at(-1), { type: 'cancel', id: 1 });
});

test('send errors and a lost connection are reported as failed', async t => {
  const { peer, channel, sent, transfers, receive } = createPeer(t);
  const { send } = channel;
  channel.send = () => { throw new Error('offer failed'); };
  peer.sendFiles([new File(['a'], 'a')]);
  await tick();
  assert.deepEqual(transfers, [{ status: 'failed', name: 'a' }]);

  channel.send = data => {
    if (typeof data !== 'string') throw new Error('chunk failed');
    send(data);
  };
  peer.sendFiles([new File(['b'], 'b')]);
  receive({ type: 'accept', id: 2 });
  await tick();
  assert.deepEqual(transfers.at(-1), { status: 'failed', name: 'b' });
  assert.deepEqual(sent.at(-1), { type: 'cancel', id: 2 });

  peer.sendFiles([new File(['c'], 'c')]);
  await tick();
  channel.readyState = 'closed';
  channel.onclose();
  assert.deepEqual(transfers.at(-1), { status: 'failed', name: 'c' });
});

test('the snapshot keeps one transfer per device', async t => {
  const { controller, transfers, connect } = createController(t);
  const b = connect('b');
  const c = connect('c');
  controller.sendFiles('b', [new File(['b'], 'for-b')]);
  const before = controller.getSnapshot();
  controller.sendFiles('c', [new File(['c'], 'for-c')]);
  assert.deepEqual(Object.keys(before.transfers), ['b']);
  assert.equal(transfers().b.name, 'for-b');
  assert.equal(transfers().c.status, 'waiting');

  c.receive({ type: 'decline', id: 1 });
  assert.deepEqual(transfers().c, { status: 'declined', name: 'for-c' });
  b.receive({ type: 'accept', id: 1 });
  await tick();
  b.receive({ type: 'file-received', id: 1 });
  assert.deepEqual(Object.keys(transfers()), ['c']);
});

for (const reason of ['LEFT', 'signaling loss']) {
  test(`${reason} clears the entry while the detached transfer continues without affecting a new peer`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { controller, dispatch, transfers, connect } = createController(t);
    const old = connect('b');
    controller.sendFiles('b', [new File(['old'], 'old'), new File(['next'], 'next')]);
    if (reason === 'LEFT') dispatch({ type: 'LEFT', peerId: 'b' });
    else controller.signaling.socket.onclose({});
    assert.deepEqual(transfers(), {});

    if (reason === 'LEFT') dispatch({ type: 'JOIN', peer: { id: 'b' } });
    else {
      t.mock.timers.tick(5_000);
      dispatch({ type: 'HELLO', client: { id: 'a' }, peers: [{ id: 'b' }] });
    }
    const fresh = connect('b');
    assert.notEqual(fresh.peer, old.peer);
    controller.sendFiles('b', [new File(['new'], 'new')]);
    const shown = transfers().b;
    assert.equal(shown.name, 'new');

    old.receive({ type: 'accept', id: 1 });
    await tick();
    assert.equal(new TextDecoder().decode(old.sent.find(data => data.byteLength)), 'old');
    old.receive({ type: 'file-received', id: 1 });
    assert.equal(old.sent.at(-1).name, 'next');
    old.channel.onclose();
    assert.deepEqual(transfers().b, shown);
  });
}

test('cancel while waiting for consent drops queued files, and a late accept cannot affect a retry', async t => {
  const { peer, sent, transfers, receive } = createPeer(t);
  peer.sendFiles([new File(['first'], 'first'), new File(['second'], 'second')]);
  peer.cancelSend();
  assert.deepEqual(transfers.at(-1), { status: 'canceled', name: 'first' });
  assert.deepEqual(sent.at(-1), { type: 'cancel', id: 1 });
  assert.ok(peer.fileTransfer.isIdle());
  await tick();
  assert.equal(sent.length, 2);

  peer.sendFiles([new File(['retry'], 'retry')]);
  receive({ type: 'accept', id: 1 });
  await tick();
  assert.equal(transfers.at(-1).status, 'waiting');
  receive({ type: 'accept', id: 2 });
  await tick();
  assert.deepEqual(sent.slice(2).map(data => data.type ?? new TextDecoder().decode(data)), ['file-offer', 'retry']);
});

test('cancel during sending drops pending reads, and late replies cannot affect a retry', async t => {
  const { peer, sent, transfers, receive } = createPeer(t);
  peer.sendFiles([new File(['first'], 'first'), new File(['second'], 'second')]);
  receive({ type: 'accept', id: 1 });
  peer.cancelSend();
  assert.deepEqual(transfers.at(-1), { status: 'canceled', name: 'first' });
  assert.ok(peer.fileTransfer.isIdle());

  peer.sendFiles([new File(['retry'], 'retry')]);
  receive({ type: 'accept', id: 2 });
  await tick();
  assert.deepEqual(sent.map(data => data.type ?? new TextDecoder().decode(data)), [
    'file-offer', 'cancel', 'file-offer', 'retry',
  ]);
  receive({ type: 'progress', id: 1, progress: 1 });
  receive({ type: 'file-received', id: 1 });
  assert.equal(transfers.at(-1).name, 'retry');
  assert.equal(transfers.at(-1).progress, 0);

  // The last chunk is already sent, so there is nothing left to cancel.
  peer.cancelSend();
  assert.equal(transfers.at(-1).status, 'sending');
  receive({ type: 'file-received', id: 2 });
  assert.equal(transfers.at(-1), null);
});

test('cancel drops files that are still waiting for the data channel', async t => {
  const { peer, sent, open } = createPeer(t, 'connecting');
  peer.sendFiles([new File(['a'], 'a')]);
  peer.cancelSend();
  open();
  await tick();
  assert.equal(sent.length, 0);
});

test('the controller cancels only the selected device', async t => {
  const { controller, transfers, connect } = createController(t);
  const b = connect('b');
  connect('c');
  controller.sendFiles('b', [new File(['b'], 'for-b')]);
  controller.sendFiles('c', [new File(['c'], 'for-c')]);
  controller.cancelSend('b');
  controller.cancelSend('unknown');
  assert.deepEqual(b.sent.at(-1), { type: 'cancel', id: 1 });
  assert.deepEqual(transfers().b, { status: 'canceled', name: 'for-b' });
  assert.equal(transfers().c.status, 'waiting');
});

for (const stage of ['waiting', 'sending']) {
  test(`cancel while ${stage} on a detached peer closes it after the 10s idle timeout`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { peer, channel, receive } = createPeer(t);
    let closed = false;
    peer.sendFiles([new File([new Uint8Array(2_000_000)], 'large')]);
    if (stage === 'sending') {
      receive({ type: 'accept', id: 1 });
      await tick();
    }
    peer.detachSignaling(() => { closed = true; });
    // As in a browser, the cancel message itself stays buffered for a moment.
    channel.send = data => { channel.bufferedAmount += data.length; };
    peer.cancelSend();
    assert.ok(peer.fileTransfer.isIdle());
    channel.bufferedAmount = 0;
    channel.onbufferedamountlow();
    t.mock.timers.tick(9_999);
    assert.equal(closed, false);
    t.mock.timers.tick(1);
    assert.equal(closed, true);
  });
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const bytesIn = messages => messages.reduce((total, message) => total + (message.byteLength ?? 0), 0);
const contentOf = async messages =>
  new Uint8Array(await new Blob(messages.filter(message => message.byteLength)).arrayBuffer());

test('sending runs ahead of confirmations by a limited amount and continues as they arrive', async t => {
  const { peer, sent, transfers, receive } = createPeer(t);
  const content = Uint8Array.from({ length: 1_000_000 }, (_, i) => i % 251);
  peer.sendFiles([new File([content], 'large')]);
  await settle();
  assert.equal(bytesIn(sent), 0);
  receive({ type: 'accept', id: 1 });
  await settle();
  assert.equal(bytesIn(sent), 256_000);

  for (let i = 0; i < sent.length; i++) {
    if (sent[i].type !== 'partition') continue;
    receive({ type: 'partition-received', id: 1, offset: sent[i].offset });
    await settle();
  }
  assert.deepEqual(await contentOf(sent), content);
  receive({ type: 'file-received', id: 1 });
  assert.equal(transfers.at(-1), null);
});

test('canceling while running ahead stops the file and lets the next one send in full', async t => {
  const { peer, sent, receive } = createPeer(t);
  peer.sendFiles([new File([new Uint8Array(1_000_000)], 'first')]);
  receive({ type: 'accept', id: 1 });
  await settle();
  peer.cancelSend();
  sent.length = 0;

  const content = new Uint8Array(200_000).fill(7);
  peer.sendFiles([new File([content], 'second')]);
  receive({ type: 'accept', id: 2 });
  receive({ type: 'partition-received', id: 1, offset: 64_000 });
  await settle();
  assert.deepEqual(await contentOf(sent), content);
});

test('time spent waiting for consent does not count as connection delay', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const { peer, receive } = createPeer(t);
  peer.sendFiles([new File([new Uint8Array(1_000_000)], 'large')]);
  now = 50_000;
  receive({ type: 'accept', id: 1 });
  await settle();
  now += 10;
  receive({ type: 'partition-received', id: 1, offset: 64_000 });
  assert.equal(peer.fileTransfer.shortestDelay, 10);
  assert.equal(peer.fileTransfer.bytesPerMs, 6_400);
});
