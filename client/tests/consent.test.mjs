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

test('completion and abort release chunk references immediately across Blob, ArrayBuffer, oversized, and late chunks', async () => {
  const { FileDigester } = await vite.ssrLoadModule('/src/services/files.ts');
  const encoder = new TextEncoder();

  const completeBlob = new FileDigester({ name: 'ok-blob', size: 2 });
  completeBlob.unchunk(new Blob(['a']));
  completeBlob.unchunk(new Blob(['b']));
  assert.equal(completeBlob.buffer.length, 0);
  completeBlob.unchunk(new Blob(['late']));
  assert.equal(completeBlob.buffer.length, 0);
  assert.equal(await (await completeBlob.done).blob.text(), 'ab');

  const completeBuf = new FileDigester({ name: 'ok-buf', size: 4 });
  completeBuf.unchunk(encoder.encode('hi').buffer);
  completeBuf.unchunk(encoder.encode('ya').buffer);
  assert.equal(completeBuf.buffer.length, 0);
  completeBuf.unchunk(encoder.encode('!').buffer);
  assert.equal(completeBuf.buffer.length, 0);
  assert.equal(await (await completeBuf.done).blob.text(), 'hiya');

  const partial = new FileDigester({ name: 'partial', size: 4 });
  partial.unchunk(encoder.encode('ab').buffer);
  assert.equal(partial.buffer.length, 1);
  partial.abort();
  await assert.rejects(partial.done, /aborted/);
  assert.equal(partial.buffer.length, 0);
  partial.unchunk(new Blob(['cd']));
  assert.equal(partial.buffer.length, 0);

  const oversized = new FileDigester({ name: 'oversized', size: 3 });
  oversized.unchunk(encoder.encode('ab').buffer);
  assert.equal(oversized.buffer.length, 1);
  oversized.unchunk(encoder.encode('cd').buffer);
  await assert.rejects(oversized.done, /larger than expected/);
  assert.equal(oversized.buffer.length, 0);
  oversized.unchunk(encoder.encode('e').buffer);
  assert.equal(oversized.buffer.length, 0);
});

test('mid-transfer cancel, dc.onclose, and destroy release digester buffers and clear active digester', async t => {
  const encoder = new TextEncoder();
  const makeReceiver = () => {
    const receiver = new Peer({
      signaling: {}, peerId: 'a', sessionId: 'session',
      requestConsent: (file, signal) => requestConsent('a', file, signal),
      onFileReceived: file => offerDownload('a', file),
    });
    const channel = { readyState: 'open', close() {}, send() {} };
    receiver.setupDataChannel(channel);
    t.after(() => {
      receiver.destroy();
      getItems().forEach(remove);
    });
    return { receiver, channel };
  };

  // 1) Mid-transfer cancel
  {
    const { receiver, channel } = makeReceiver();
    channel.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 1, name: 'cancel.bin', size: 10 }) });
    await tick();
    getItems()[0].decide(true);
    await tick();
    const digester = receiver.fileTransfer.digester;
    assert.ok(digester);
    channel.onmessage({ data: encoder.encode('part').buffer });
    assert.equal(digester.buffer.length, 1);
    channel.onmessage({ data: JSON.stringify({ type: 'cancel', id: 1 }) });
    await tick();
    assert.equal(digester.buffer.length, 0);
    assert.equal(receiver.fileTransfer.digester, null);
    assert.equal(getItems().length, 0);
  }

  // 2) Mid-transfer dc.onclose
  {
    const { receiver, channel } = makeReceiver();
    channel.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 2, name: 'close.bin', size: 10 }) });
    await tick();
    getItems()[0].decide(true);
    await tick();
    const digester = receiver.fileTransfer.digester;
    assert.ok(digester);
    channel.onmessage({ data: new Blob(['part']) });
    assert.equal(digester.buffer.length, 1);
    channel.readyState = 'closed';
    channel.onclose();
    await tick();
    assert.equal(digester.buffer.length, 0);
    assert.equal(receiver.fileTransfer.digester, null);
    assert.equal(getItems().length, 0);
  }

  // 3) Mid-transfer peer.destroy()
  {
    const { receiver, channel } = makeReceiver();
    channel.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 3, name: 'destroy.bin', size: 10 }) });
    await tick();
    getItems()[0].decide(true);
    await tick();
    const digester = receiver.fileTransfer.digester;
    assert.ok(digester);
    channel.onmessage({ data: encoder.encode('part').buffer });
    assert.equal(digester.buffer.length, 1);
    receiver.destroy();
    await tick();
    assert.equal(digester.buffer.length, 0);
    assert.equal(receiver.fileTransfer.digester, null);
    assert.equal(getItems().length, 0);
  }
});

test('synchronous Blob chunk handling avoids cancel/destroy races and cross-transfer corruption', async t => {
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => {
    process.off('unhandledRejection', onUnhandled);
    getItems().forEach(remove);
  });

  const receiver = new Peer({
    signaling: {}, peerId: 'a', sessionId: 'session',
    requestConsent: (file, signal) => requestConsent('a', file, signal),
    onFileReceived: file => offerDownload('a', file),
  });
  const channel = { readyState: 'open', close() {}, send() {} };
  receiver.setupDataChannel(channel);
  t.after(() => receiver.destroy());

  // Blob chunk immediately followed by cancel
  channel.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 1, name: 'old.txt', size: 10 }) });
  await tick();
  getItems()[0].decide(true);
  await tick();
  const firstDigester = receiver.fileTransfer.digester;
  assert.ok(firstDigester);
  channel.onmessage({ data: new Blob(['STALE']) });
  channel.onmessage({ data: JSON.stringify({ type: 'cancel', id: 1 }) });
  await tick();
  assert.equal(firstDigester.buffer.length, 0);
  assert.equal(receiver.fileTransfer.digester, null);

  // Blob chunk immediately followed by superseded file-offer
  channel.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 2, name: 'superseded.txt', size: 10 }) });
  await tick();
  getItems()[0].decide(true);
  await tick();
  const secondDigester = receiver.fileTransfer.digester;
  assert.ok(secondDigester);
  channel.onmessage({ data: new Blob(['STALE']) });
  channel.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 3, name: 'new.txt', size: 4 }) });
  await tick();
  assert.equal(secondDigester.buffer.length, 0);
  assert.equal(getItems().length, 1);
  assert.equal(getItems()[0].file.name, 'new.txt');
  getItems()[0].decide(true);
  await tick();
  const thirdDigester = receiver.fileTransfer.digester;
  assert.ok(thirdDigester);
  channel.onmessage({ data: new Blob(['GOOD']) });
  await tick();
  assert.equal(thirdDigester.buffer.length, 0);
  assert.equal(receiver.fileTransfer.digester, null);
  assert.equal(await getItems()[0].received.blob.text(), 'GOOD');
  assert.equal(unhandled, 0);
});

test('terminal RTCPeerConnection failed and closed states destroy FileTransfer without dc.onclose', async t => {
  const OriginalRTCPeerConnection = globalThis.RTCPeerConnection;
  class MockRTCPeerConnection {
    connectionState = 'connected';
    iceConnectionState = 'connected';
    close() {}
  }
  globalThis.RTCPeerConnection = MockRTCPeerConnection;
  t.after(() => {
    globalThis.RTCPeerConnection = OriginalRTCPeerConnection;
    getItems().forEach(remove);
  });

  for (const terminalState of ['failed', 'closed']) {
    const peer = new Peer({
      signaling: { send() {} }, peerId: 'a', sessionId: 'session',
      requestConsent: (file, signal) => requestConsent('a', file, signal),
      onFileReceived: file => offerDownload('a', file),
    });
    peer.createPeerConnection();
    const channel = { readyState: 'open', close() {}, send() {} };
    peer.setupDataChannel(channel);
    t.after(() => peer.destroy());

    channel.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 1, name: `${terminalState}.bin`, size: 10 }) });
    await tick();
    getItems()[0].decide(true);
    await tick();
    const digester = peer.fileTransfer.digester;
    assert.ok(digester);
    channel.onmessage({ data: new Blob(['chunk']) });
    assert.equal(digester.buffer.length, 1);

    peer.pc.connectionState = terminalState;
    peer.pc.onconnectionstatechange();
    await tick();

    assert.equal(digester.buffer.length, 0);
    assert.equal(peer.fileTransfer.digester, null);
    assert.equal(getItems().length, 0);
  }
});

test('sendProgress and partition-received errors on closed channel do not cause unhandled rejections', async t => {
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => {
    process.off('unhandledRejection', onUnhandled);
    getItems().forEach(remove);
  });

  const receiver = new Peer({
    signaling: {}, peerId: 'a', sessionId: 'session',
    requestConsent: (file, signal) => requestConsent('a', file, signal),
    onFileReceived: file => offerDownload('a', file),
  });
  let failSends = false;
  const channel = {
    readyState: 'open',
    close() {},
    send() {
      if (failSends) throw new Error('data channel closed');
    },
  };
  receiver.setupDataChannel(channel);
  t.after(() => receiver.destroy());

  channel.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 1, name: 'x.txt', size: 10 }) });
  await tick();
  getItems()[0].decide(true);
  await tick();

  failSends = true;
  channel.onmessage({ data: new Blob(['12345']) });
  channel.onmessage({ data: JSON.stringify({ type: 'partition', id: 1, offset: 5 }) });
  await tick();

  assert.equal(unhandled, 0);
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

test('late acknowledgement and progress from a previous transfer do not affect the next one', async t => {
  const sent = [];
  const progress = [];
  let failNextSend = false;
  const peer = new Peer({
    signaling: {}, peerId: 'remote', sessionId: 'session',
    requestConsent: async () => false,
    onFileReceived: () => {},
  });
  const channel = {
    readyState: 'open',
    close() {},
    send(data) {
      if (failNextSend) {
        failNextSend = false;
        throw new Error('send failed');
      }
      sent.push(typeof data === 'string' ? JSON.parse(data) : { type: 'bytes' });
    },
  };
  peer.setupDataChannel(channel);
  peer.fileTransfer.onProgress = value => progress.push(value);
  t.after(() => peer.destroy());

  const receive = message => channel.onmessage({ data: JSON.stringify(message) });
  const settle = async () => { for (let i = 0; i < 100; i += 1) await tick(); };
  const waitFor = async predicate => {
    for (let i = 0; i < 2000 && !predicate(); i += 1) await tick();
    assert.ok(predicate());
  };
  const offsets = id => sent.filter(message => message.type === 'partition' && message.id === id).map(({ offset }) => offset);
  // The window depends on measured time, so wait until it is full instead of for a fixed amount.
  const windowFull = async id => {
    const { fileTransfer } = peer;
    await waitFor(() => offsets(id).at(-1) >= fileTransfer.window && !fileTransfer.chunker.isReading);
    return offsets(id);
  };

  const content = new Uint8Array(3_000_000);
  peer.sendFiles([new File([content], 'old'), new File([content], 'new')]);
  receive({ type: 'accept', id: 1 });
  const oldOffsets = await windowFull(1);

  // The first transfer ends early, while its acknowledgements can still be in flight.
  failNextSend = true;
  for (const offset of oldOffsets) receive({ type: 'partition-received', id: 1, offset });
  await waitFor(() => sent.some(message => message.type === 'file-offer' && message.id === 2));
  receive({ type: 'progress', id: 1, progress: 0.4 });
  receive({ type: 'accept', id: 2 });
  const newOffsets = await windowFull(2);

  // These offsets are unconfirmed in the second transfer, so only the id tells them apart.
  const sentBefore = sent.length;
  for (const offset of newOffsets) receive({ type: 'partition-received', id: 1, offset });
  receive({ type: 'progress', id: 1, progress: 0.5 });
  await settle();
  assert.equal(sent.length, sentBefore);
  assert.deepEqual(progress, []);

  for (const offset of newOffsets) receive({ type: 'partition-received', id: 2, offset });
  receive({ type: 'progress', id: 2, progress: 0.25 });
  await waitFor(() => offsets(2).length > newOffsets.length);
  assert.deepEqual(progress, [0.25]);
});

test('receiver returns the transfer id in acknowledgements and progress', async t => {
  const sent = [];
  const receiver = new Peer({
    signaling: {}, peerId: 'a', sessionId: 'session',
    requestConsent: async () => true,
    onFileReceived: () => {},
  });
  const channel = { readyState: 'open', close() {}, send: data => sent.push(JSON.parse(data)) };
  receiver.setupDataChannel(channel);
  t.after(() => receiver.destroy());

  channel.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 7, name: 'x.txt', size: 10 }) });
  await tick();
  channel.onmessage({ data: new Blob(['12345']) });
  channel.onmessage({ data: JSON.stringify({ type: 'partition', id: 6, offset: 5 }) });
  channel.onmessage({ data: JSON.stringify({ type: 'partition', id: 7, offset: 5 }) });
  await tick();

  assert.deepEqual(sent, [
    { type: 'accept', id: 7 },
    { type: 'progress', id: 7, progress: 0.5 },
    { type: 'partition-received', id: 7, offset: 5 },
  ]);
});
