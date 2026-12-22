import assert from 'node:assert/strict';
import test from 'node:test';
import { runnerImport } from 'vite';

const { module: { Peer } } = await runnerImport('./src/services/webrtc.ts', { configFile: false });

function createPeer() {
  const transfers = [];
  const sent = [];
  const ready = [];
  const channel = {
    readyState: 'connecting',
    send: data => sent.push(typeof data === 'string' ? JSON.parse(data) : data),
  };
  const peer = new Peer({
    peerId: 'test',
    sessionId: 'session',
    onTransfer: state => transfers.push(state),
    onReadyChange: value => ready.push(value),
  });
  peer.pc = { connectionState: 'connected' };
  peer.setupDataChannel(channel);
  return {
    peer, sent, transfers, ready,
    open() {
      channel.readyState = 'open';
      channel.onopen();
    },
    receive(message) {
      channel.onmessage({ data: JSON.stringify(message) });
    },
  };
}

test('sending waits for the data channel and clears the row after the last acknowledgment', async () => {
  const { peer, sent, transfers, ready, open, receive } = createPeer();
  const file = new File(['hello'], 'hello.txt');
  peer.sendFiles([file]);
  assert.equal(sent.length, 0);
  open();
  assert.deepEqual(ready, [true]);
  peer.sendFiles([file, new File([], 'empty.txt')]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(transfers.at(-1).name, 'hello.txt');
  assert.equal(transfers.at(-1).canCancel, false);
  receive({ type: 'transfer-complete', transferId: sent[0].transferId });
  assert.equal(transfers.at(-1).name, 'empty.txt');
  // Previous clients acknowledge without an id.
  receive({ type: 'transfer-complete' });
  assert.equal(transfers.at(-1), null);
});

test('cancel drops pending reads and queued files, and late replies cannot affect a retry', async () => {
  const { peer, sent, transfers, open, receive } = createPeer();
  open();
  peer.sendFiles([new File(['first'], 'first'), new File(['second'], 'second')]);
  const { transferId } = sent[0];
  peer.cancelSend();
  assert.deepEqual(transfers.at(-1), { status: 'canceled', name: 'first' });
  assert.deepEqual(sent[1], { type: 'transfer-cancel', transferId });

  peer.sendFiles([new File(['retry'], 'retry')]);
  const retryId = sent[2].transferId;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 4);
  assert.equal(new TextDecoder().decode(sent[3]), 'retry');
  receive({ type: 'progress', transferId, progress: 1 });
  receive({ type: 'transfer-complete', transferId });
  assert.equal(transfers.at(-1).name, 'retry');
  assert.equal(transfers.at(-1).progress, 0);
  receive({ type: 'progress', transferId: retryId, progress: 0.5 });
  assert.equal(transfers.at(-1).progress, 0.5);
  receive({ type: 'transfer-complete', transferId: retryId });
  assert.equal(transfers.at(-1), null);
  assert.equal(sent.length, 4);
});
