import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { Peer } = await vite.ssrLoadModule('/src/services/webrtc.ts');

const { getItems, requestConsent, offerDownload, remove } = await vite.ssrLoadModule('/src/services/incomingFiles.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));

function pair(t) {
  const frames = [];
  const peers = ['a', 'b'].map(peerId => new Peer({
    signaling: {}, peerId, sessionId: 'session',
    requestConsent: (file, signal) => requestConsent(peerId, file, signal),
    onFileReceived: file => offerDownload(peerId, file),
  }));
  peers.forEach((peer, i) => peer.setupDataChannel({
    readyState: 'open', close() {},
    send(data) {
      frames.push(typeof data === 'string' ? JSON.parse(data).type : 'bytes');
      queueMicrotask(() => peers[1-i].dc?.onmessage({ data: data.buffer ?? data }));
    },
  }));
  t.after(() => {
    peers.forEach(peer => peer.destroy());
    getItems().forEach(remove);
  });
  return { sender: peers[0], receiver: peers[1], frames };
}

test('decline releases queue, accept delivers exact bytes and a manual download', async t => {
  const { sender, frames } = pair(t);
  sender.sendFiles([new File(['skip'], 'skip'), new File(['hello'], 'keep')]);
  await tick();
  assert.deepEqual(frames, ['file-offer']);
  getItems()[0].decide(false);
  await tick();
  assert.deepEqual(frames, ['file-offer', 'decline', 'file-offer']);
  assert.equal(getItems()[0].file.name, 'keep');
  getItems()[0].decide(true);
  await tick();
  assert.equal(await getItems()[0].received.blob.text(), 'hello');
  assert.equal(frames.at(-1), 'file-received');
  assert.equal(frames.filter(type => type === 'bytes').length, 1);
});

test('empty files still need consent and disconnect withdraws the prompt', async t => {
  const { sender, receiver, frames } = pair(t);
  sender.sendFiles([new File([], 'empty'), new File([], 'cancel')]);
  await tick();
  assert.deepEqual(frames, ['file-offer']);
  getItems()[0].decide(true);
  await tick();
  assert.equal(getItems()[0].received.blob.size, 0);
  assert.equal(getItems()[1].file.name, 'cancel');
  receiver.destroy();
  await tick();
  assert.equal(getItems().length, 1);
  assert.equal(frames.filter(type => type === 'file-received').length, 1);
});

test('unanswered offers expire and a stale acceptance cannot start the next file', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sender, frames } = pair(t);
  sender.sendFiles([new File(['A'], 'a'), new File(['B'], 'b')]);
  await tick();
  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(getItems().length, 1);
  assert.equal(getItems()[0].file.name, 'b');
  sender.dc.onmessage({ data: JSON.stringify({ type: 'accept', id: 1 }) });
  await tick();
  assert.deepEqual(frames, ['file-offer', 'cancel', 'file-offer']);
});

test('accept send failure cleans up incoming state without unhandled rejections', async t => {
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => {
    process.off('unhandledRejection', onUnhandled);
    getItems().forEach(remove);
  });

  const peer = new Peer({
    signaling: {}, peerId: 'a', sessionId: 'session',
    requestConsent: (file, signal) => requestConsent('a', file, signal),
    onFileReceived: file => offerDownload('a', file),
  });
  peer.setupDataChannel({
    readyState: 'open',
    close() {},
    send() { throw new Error('accept send failed'); },
  });

  peer.dc.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 1, name: 'x.txt', size: 100 }) });
  await tick();
  assert.equal(getItems().length, 1);
  getItems()[0].decide(true);
  await tick();
  peer.destroy();
  await tick();

  assert.equal(unhandled, 0);
  assert.equal(getItems().length, 0);
});

test('timeout cancel send failure does not leave the outgoing queue stuck', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const peer = new Peer({
    signaling: {}, peerId: 'remote', sessionId: 'session',
    requestConsent: async () => false,
    onFileReceived: () => {},
  });
  peer.pc = { connectionState: 'connected', close() {} };
  const channel = { readyState: 'open', close() {}, send: data => sent.push(data) };
  peer.setupDataChannel(channel);
  t.after(() => peer.destroy());

  peer.sendFiles([new File(['A'], 'a')]);
  await tick();
  assert.equal(sent.length, 1);

  channel.send = () => { throw new Error('cancel send failed'); };
  t.mock.timers.tick(60_000);
  await tick();

  channel.send = data => sent.push(data);
  peer.sendFiles([new File(['B'], 'b')]);
  await tick();
  assert.equal(JSON.parse(sent.at(-1)).name, 'b');
});

test('requestConsent with an already-aborted signal resolves false without adding an item', async t => {
  t.after(() => getItems().forEach(remove));
  const controller = new AbortController();
  controller.abort();
  const accepted = await requestConsent('peer', { name: 'aborted.txt', size: 1 }, controller.signal);
  assert.equal(accepted, false);
  assert.equal(getItems().length, 0);
});

test('completion and abort release chunk references immediately', async () => {
  const { FileDigester } = await vite.ssrLoadModule('/src/services/files.ts');
  const complete = new FileDigester({ name: 'ok', size: 2 });
  complete.unchunk(new Blob(['a']));
  complete.unchunk(new Blob(['b']));
  assert.equal(complete.buffer.length, 0);
  assert.equal(await (await complete.done).blob.text(), 'ab');

  const partial = new FileDigester({ name: 'partial', size: 2 });
  partial.unchunk(new Blob(['a']));
  partial.abort();
  await assert.rejects(partial.done, /aborted/);
  assert.equal(partial.buffer.length, 0);
});

test('dismiss releases the last download while the peer stays open', async t => {
  const { sender, receiver } = pair(t);
  sender.sendFiles([new File(['data'], 'sample')]);
  await tick();
  getItems()[0].decide(true);
  await tick();
  assert.equal(receiver.fileTransfer.digester, null);
  assert.equal(await getItems()[0].received.blob.text(), 'data');
  remove(getItems()[0]);
  assert.equal(getItems().length, 0);
  assert.equal(receiver.dc.readyState, 'open');
});
