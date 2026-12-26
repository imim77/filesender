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

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const bytesIn = messages => messages.reduce((total, message) => total + (message.byteLength ?? 0), 0);

test('sending runs ahead of confirmations by a limited amount and continues as they arrive', async () => {
  const { peer, sent, transfers, open, receive } = createPeer();
  open();
  const content = Uint8Array.from({ length: 1_000_000 }, (_, i) => i % 251);
  peer.sendFiles([new File([content], 'large')]);
  await settle();
  assert.equal(bytesIn(sent), 256_000);

  const { transferId } = sent[0];
  for (let i = 0; i < sent.length; i++) {
    if (sent[i].type !== 'partition') continue;
    receive({ type: 'partition-received', offset: sent[i].offset, transferId });
    await settle();
  }
  const received = await new Blob(sent.filter(message => message.byteLength)).arrayBuffer();
  assert.deepEqual(new Uint8Array(received), content);
  receive({ type: 'transfer-complete', transferId });
  assert.equal(transfers.at(-1), null);
});

test('canceling while running ahead stops the file and lets the next one send in full', async () => {
  const { peer, sent, open, receive } = createPeer();
  open();
  peer.sendFiles([new File([new Uint8Array(1_000_000)], 'first')]);
  await settle();
  const { transferId } = sent[0];
  peer.cancelSend();
  sent.length = 0;

  const content = new Uint8Array(200_000).fill(7);
  peer.sendFiles([new File([content], 'second')]);
  receive({ type: 'partition-received', offset: 64_000, transferId });
  await settle();

  const received = await new Blob(sent.filter(message => message.byteLength)).arrayBuffer();
  assert.deepEqual(new Uint8Array(received), content);
});
