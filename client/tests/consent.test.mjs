import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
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
