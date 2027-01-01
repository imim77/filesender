import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
globalThis.window = new EventTarget();
const { WebRTCController } = await vite.ssrLoadModule('/src/services/webrtccontroller.ts');
const { getItems, remove } = await vite.ssrLoadModule('/src/services/incomingFiles.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));

class FakeRTCPeerConnection {
  connectionState = 'connected';
  iceConnectionState = 'connected';
  remoteDescription = null;
  onicecandidate = null;
  onconnectionstatechange = null;
  oniceconnectionstatechange = null;
  ondatachannel = null;
  closed = false;

  createDataChannel() {
    return { readyState: 'connecting', bufferedAmount: 0, close() { this.readyState = 'closed'; }, send() {} };
  }
  async createOffer() { return { type: 'offer', sdp: 'fake-offer' }; }
  async createAnswer() { return { type: 'answer', sdp: 'fake-answer' }; }
  async setLocalDescription() {}
  async setRemoteDescription(desc) { this.remoteDescription = desc; }
  async addIceCandidate() {}
  async getStats() { return new Map(); }
  close() {
    this.closed = true;
    this.connectionState = 'closed';
  }
}

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const originalWS = globalThis.WebSocket;
  const originalPC = globalThis.RTCPeerConnection;
  globalThis.WebSocket = class {
    readyState = 1;
    sent = [];
    send(data) { this.sent.push(data); }
    close() { this.readyState = 3; }
  };
  globalThis.WebSocket.OPEN = 1;
  globalThis.WebSocket.CONNECTING = 0;
  globalThis.RTCPeerConnection = FakeRTCPeerConnection;

  const controllers = ['a', 'b'].map(id => new WebRTCController(id, 'browser'));
  t.after(() => {
    controllers.forEach(controller => controller.destroy());
    getItems().forEach(remove);
    globalThis.WebSocket = originalWS;
    globalThis.RTCPeerConnection = originalPC;
  });

  const peers = controllers.map((controller, i) => {
    const id = i === 0 ? 'b' : 'a';
    controller.peers = [{ id, alias: 'Device ' + id }];
    const peer = controller.constructPeer(id, 'original');
    controller.peerConnections.set(id, peer);
    peer.createPeerConnection();
    return peer;
  });

  const channels = peers.map((peer, i) => ({
    readyState: 'open',
    bufferedAmount: 0,
    close() { this.readyState = 'closed'; },
    send(data) {
      queueMicrotask(() => peers[1 - i].dc?.onmessage?.({ data: data.buffer ?? data }));
    },
  }));
  peers.forEach((peer, i) => peer.setupDataChannel(channels[i]));

  function disconnect() {
    controllers[0].signaling.socket.onclose({});
    controllers[1].signaling.socket.onmessage({ data: JSON.stringify({ type: 'LEFT', peerId: 'a' }) });
  }
  return { controllers, peers, channels, disconnect };
}

test('WebSocket close and LEFT preserve a multi-part transfer through HELLO/JOIN/OFFER reconnects', async t => {
  const { controllers, peers, channels, disconnect } = setup(t);
  const bytes = Buffer.alloc(1_100_000, 42);
  controllers[0].sendFiles('b', [new File([bytes], 'transfer')]);
  await tick();
  const send = channels[0].send;
  let interrupted = false;
  channels[0].send = data => {
    if (!interrupted && typeof data !== 'string') {
      interrupted = true;
      disconnect();
      // Detached pc must not emit ICE candidates or accept unexpected data channels.
      assert.equal(peers[0].pc.onicecandidate, null);
      assert.equal(peers[0].pc.ondatachannel, null);
      assert.equal(peers[1].pc.onicecandidate, null);
      assert.equal(peers[1].pc.ondatachannel, null);

      t.mock.timers.tick(5000);
      // 'a2' < 'b' exercises connectToPeer('b') alongside the detached peer for 'b'.
      const hello = { type: 'HELLO', client: { id: 'a2' }, peers: [{ id: 'b', alias: 'Device b' }] };
      controllers[0].signaling.socket.onmessage({ data: JSON.stringify(hello) });
      // Also exercise JOIN + OFFER on controllers[1] while its detached peer is still receiving.
      controllers[1].signaling.socket.onmessage({ data: JSON.stringify({ type: 'JOIN', peer: { id: 'a2', alias: 'Device a2' } }) });
      controllers[1].signaling.socket.onmessage({
        data: JSON.stringify({ type: 'OFFER', peer: { id: 'a2', alias: 'Device a2' }, sessionId: 'reconnected', sdp: 'fake' }),
      });
    }
    send(data);
  };
  getItems()[0].decide(true);
  for (let i = 0; i < 100 && !getItems()[0]?.received; i++) await tick();
  assert.ok(interrupted);
  assert.equal(controllers[0].getSnapshot().myId, 'a2');
  const reconnectedPeer = controllers[0].peerConnections.get('b');
  assert.ok(reconnectedPeer);
  assert.notEqual(reconnectedPeer, peers[0]);
  assert.ok(controllers[1].peerConnections.has('a2'));
  assert.equal(getItems()[0].sender, 'Device a');
  assert.deepEqual(Buffer.from(await getItems()[0].received.blob.arrayBuffer()), bytes);

  // Open the newly reconnected peer's data channel so its state becomes 'connected',
  // then verify detached teardown after the 10s idle grace cannot overwrite it.
  reconnectedPeer.dc.readyState = 'open';
  reconnectedPeer.dc.onopen();
  assert.equal(controllers[0].getSnapshot().peerConnectionState.b, 'connected');

  t.mock.timers.tick(9_999);
  assert.ok(channels.every(channel => channel.readyState === 'open'));
  t.mock.timers.tick(1);
  assert.ok(channels.every(channel => channel.readyState === 'closed'));
  assert.ok(controllers.every(controller => controller.detachedPeers.size === 0));
  assert.equal(controllers[0].getSnapshot().peerConnectionState.b, 'connected');
});

test('detached channels close on teardown or remote close and cannot update new peer state', t => {
  const { controllers, channels, disconnect } = setup(t);
  disconnect();
  controllers[0].destroy();
  channels[1].readyState = 'closed';
  channels[1].onclose();
  assert.equal(channels[0].readyState, 'closed');
  assert.ok(controllers.every(controller => controller.detachedPeers.size === 0));
  assert.deepEqual(controllers[1].getSnapshot().peerConnectionState, {});
});

test('JOIN -> UPDATE -> LEFT and WS close preserve the updated sender alias on detached transfers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const originalWS = globalThis.WebSocket;
  const originalPC = globalThis.RTCPeerConnection;
  globalThis.WebSocket = class { readyState = 1; send() {} close() {} };
  globalThis.WebSocket.OPEN = 1;
  globalThis.WebSocket.CONNECTING = 0;
  globalThis.RTCPeerConnection = FakeRTCPeerConnection;

  const receiver = new WebRTCController('Receiver', 'browser');
  t.after(() => {
    receiver.destroy();
    getItems().forEach(remove);
    globalThis.WebSocket = originalWS;
    globalThis.RTCPeerConnection = originalPC;
  });

  // Server flow: HELLO -> JOIN with only id -> OFFER constructs peer -> UPDATE delivers alias -> LEFT.
  receiver.signaling.socket.onmessage({ data: JSON.stringify({ type: 'HELLO', client: { id: 'uuid-b' }, peers: [] }) });
  receiver.signaling.socket.onmessage({ data: JSON.stringify({ type: 'JOIN', peer: { id: 'uuid-a', alias: '' } }) });
  receiver.signaling.socket.onmessage({
    data: JSON.stringify({ type: 'OFFER', peer: { id: 'uuid-a', alias: '' }, sessionId: 's1', sdp: 'fake' }),
  });
  const peer = receiver.peerConnections.get('uuid-a');
  const dc = { readyState: 'open', bufferedAmount: 0, close() { this.readyState = 'closed'; }, send() {} };
  peer.setupDataChannel(dc);

  receiver.signaling.socket.onmessage({
    data: JSON.stringify({ type: 'UPDATE', peer: { id: 'uuid-a', alias: 'Happy Fox' } }),
  });
  receiver.signaling.socket.onmessage({ data: JSON.stringify({ type: 'LEFT', peerId: 'uuid-a' }) });

  // Even if a new peer joins with the same id and a different alias, the detached peer keeps 'Happy Fox'.
  receiver.signaling.socket.onmessage({
    data: JSON.stringify({ type: 'JOIN', peer: { id: 'uuid-a', alias: 'Different Peer' } }),
  });

  // In-flight file-offer arrives on the detached channel after LEFT.
  dc.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 1, name: 'note.txt', size: 2 }) });
  await tick();
  assert.equal(getItems()[0].sender, 'Happy Fox');
  getItems()[0].decide(true);
  await tick();
  dc.onmessage({ data: new Uint8Array([65, 66]).buffer });
  await tick();
  assert.equal(getItems()[0].sender, 'Happy Fox');
  assert.equal(await getItems()[0].received.blob.text(), 'AB');

  // Also verify alias preservation when WS onClose detaches the peer.
  const receiver2 = new WebRTCController('Receiver2', 'browser');
  t.after(() => receiver2.destroy());
  receiver2.signaling.socket.onmessage({ data: JSON.stringify({ type: 'HELLO', client: { id: 'uuid-d' }, peers: [] }) });
  receiver2.signaling.socket.onmessage({ data: JSON.stringify({ type: 'JOIN', peer: { id: 'uuid-c', alias: '' } }) });
  receiver2.signaling.socket.onmessage({
    data: JSON.stringify({ type: 'OFFER', peer: { id: 'uuid-c', alias: '' }, sessionId: 's2', sdp: 'fake' }),
  });
  const peer2 = receiver2.peerConnections.get('uuid-c');
  const dc2 = { readyState: 'open', bufferedAmount: 0, close() { this.readyState = 'closed'; }, send() {} };
  peer2.setupDataChannel(dc2);
  receiver2.signaling.socket.onmessage({
    data: JSON.stringify({ type: 'UPDATE', peer: { id: 'uuid-c', alias: 'Clever Owl' } }),
  });
  receiver2.signaling.socket.onclose({});
  dc2.onmessage({ data: JSON.stringify({ type: 'file-offer', id: 1, name: 'photo.png', size: 1 }) });
  await tick();
  assert.equal(getItems().at(-1).sender, 'Clever Owl');
});

test('idle detached peers close after the 10s grace timeout instead of lingering for 120s', t => {
  const { controllers, channels, disconnect } = setup(t);
  disconnect();

  t.mock.timers.tick(9_999);
  assert.ok(channels.every(c => c.readyState === 'open'));
  assert.ok(controllers.every(c => c.detachedPeers.size === 1));

  t.mock.timers.tick(1);
  assert.ok(channels.every(c => c.readyState === 'closed'));
  assert.ok(controllers.every(c => c.detachedPeers.size === 0));
});

test('in-flight offer upgrades an idle detached peer to 120s and activity refreshes past 120s total', async t => {
  const { controllers, channels, disconnect } = setup(t);
  disconnect();

  t.mock.timers.tick(5_000);
  channels[1].onmessage({ data: JSON.stringify({ type: 'file-offer', id: 1, name: 'slow.bin', size: 4 }) });
  await tick();
  // Still open past the 10s idle window while awaiting consent.
  t.mock.timers.tick(45_000);
  assert.equal(channels[1].readyState, 'open');
  assert.equal(controllers[1].detachedPeers.size, 1);

  getItems()[0].decide(true);
  await tick();
  // Drip chunks 70s apart (total 140s > 120s) to verify activity refreshes the 120s timer.
  t.mock.timers.tick(70_000);
  channels[1].onmessage({ data: new Uint8Array([1, 2]).buffer });
  await tick();
  assert.equal(channels[1].readyState, 'open');

  t.mock.timers.tick(70_000);
  channels[1].onmessage({ data: new Uint8Array([3, 4]).buffer });
  await tick();
  assert.ok(getItems()[0].received);
  assert.equal(channels[1].readyState, 'open');

  // After completion, receiver becomes idle and closes after 10s grace.
  t.mock.timers.tick(10_000);
  assert.equal(channels[1].readyState, 'closed');
  assert.equal(controllers[1].detachedPeers.size, 0);
});

test('draining bufferedAmount extends the 120s active timeout while stalled bufferedAmount times out', async t => {
  const { controllers, channels, disconnect } = setup(t);
  channels[0].send = data => {
    const size = typeof data === 'string' ? data.length : data.byteLength;
    channels[0].bufferedAmount += size;
  };

  controllers[0].sendFiles('b', [new File([Buffer.alloc(2_000_000, 7)], 'large.bin')]);
  await tick();
  channels[0].onmessage({ data: JSON.stringify({ type: 'accept', id: 1 }) });
  await tick();
  assert.ok(channels[0].bufferedAmount >= 256_000);

  disconnect();
  // Drain partially before 120s -> must stay open and re-arm.
  channels[0].bufferedAmount = 200_000;
  t.mock.timers.tick(120_000);
  assert.equal(channels[0].readyState, 'open');
  assert.equal(controllers[0].detachedPeers.size, 1);

  // Drain further before 240s -> must stay open and re-arm again.
  channels[0].bufferedAmount = 100_000;
  t.mock.timers.tick(120_000);
  assert.equal(channels[0].readyState, 'open');
  assert.equal(controllers[0].detachedPeers.size, 1);

  // Stall at 100_000 with no drain progress -> must close at 360s.
  t.mock.timers.tick(120_000);
  assert.equal(channels[0].readyState, 'closed');
  assert.equal(controllers[0].detachedPeers.size, 0);
});

test('bufferedAmount stalled from detach time destroys the detached peer at 120s', async t => {
  const { controllers, channels, disconnect } = setup(t);
  channels[0].send = data => {
    channels[0].bufferedAmount += typeof data === 'string' ? data.length : data.byteLength;
  };
  controllers[0].sendFiles('b', [new File([Buffer.alloc(2_000_000, 1)], 'stalled.bin')]);
  await tick();
  channels[0].onmessage({ data: JSON.stringify({ type: 'accept', id: 1 }) });
  await tick();
  assert.ok(channels[0].bufferedAmount >= 256_000);
  disconnect();

  // No drain progress at all during 120s -> destroyed at 120s.
  t.mock.timers.tick(120_000);
  assert.equal(channels[0].readyState, 'closed');
  assert.equal(controllers[0].detachedPeers.size, 0);
});

test('already-terminal pc failed/closed state destroys peer immediately at detach', t => {
  const { controllers, peers, channels, disconnect } = setup(t);
  peers[0].pc.connectionState = 'failed';
  peers[1].pc.connectionState = 'closed';
  disconnect();
  assert.equal(channels[0].readyState, 'closed');
  assert.equal(channels[1].readyState, 'closed');
  assert.equal(controllers[0].detachedPeers.size, 0);
  assert.equal(controllers[1].detachedPeers.size, 0);
});

test('pc transitioning to failed or closed after detach tears down detached peers', t => {
  const { controllers, peers, channels, disconnect } = setup(t);
  disconnect();
  assert.equal(controllers[0].detachedPeers.size, 1);
  assert.equal(controllers[1].detachedPeers.size, 1);

  peers[0].pc.connectionState = 'failed';
  peers[0].pc.onconnectionstatechange();
  assert.equal(channels[0].readyState, 'closed');
  assert.equal(controllers[0].detachedPeers.size, 0);

  peers[1].pc.connectionState = 'closed';
  peers[1].pc.onconnectionstatechange();
  assert.equal(channels[1].readyState, 'closed');
  assert.equal(controllers[1].detachedPeers.size, 0);
});

test('non-open peers are destroyed immediately on WS close and LEFT', t => {
  const { controllers, channels, disconnect } = setup(t);
  channels[0].readyState = 'connecting';
  channels[1].readyState = 'connecting';
  disconnect();
  assert.equal(channels[0].readyState, 'closed');
  assert.equal(channels[1].readyState, 'closed');
  assert.equal(controllers[0].detachedPeers.size, 0);
  assert.equal(controllers[1].detachedPeers.size, 0);
});

test('failed sendData does not extend the detached idle timer', async t => {
  const { controllers, peers, channels, disconnect } = setup(t);
  // Start an accepted transfer paused mid-way (no 60s offer timer, only the 120s active idle timer).
  channels[0].send = () => {};
  controllers[0].sendFiles('b', [new File([Buffer.alloc(2_000_000, 1)], 'active.bin')]);
  await tick();
  channels[0].onmessage({ data: JSON.stringify({ type: 'accept', id: 1 }) });
  await tick();
  disconnect();

  t.mock.timers.tick(110_000);
  assert.equal(channels[0].readyState, 'open');
  assert.equal(controllers[0].detachedPeers.size, 1);

  channels[0].send = () => { throw new Error('send failed'); };
  assert.throws(() => peers[0].sendData('ping'), /send failed/);

  channels[0].readyState = 'closing';
  assert.throws(() => peers[0].sendData('ping'), /not open/);
  channels[0].readyState = 'open';

  // Original 120s deadline must still fire exactly 10s later (not extended).
  t.mock.timers.tick(9_999);
  assert.equal(channels[0].readyState, 'open');
  t.mock.timers.tick(1);
  assert.equal(channels[0].readyState, 'closed');
  assert.equal(controllers[0].detachedPeers.size, 0);
});

test('Peer.destroy clears idleTimer and onDetachedClose before invoking callback', t => {
  const { peers } = setup(t);
  let calls = 0;
  let timerDuringCallback = 'unset';
  peers[0].detachSignaling(() => {
    calls += 1;
    timerDuringCallback = peers[0].idleTimer;
    peers[0].destroy();
  });
  peers[0].destroy();
  assert.equal(calls, 1);
  assert.equal(timerDuringCallback, null);
  assert.equal(peers[0].idleTimer, null);
});

test('disconnect during a pending consent prompt preserves the prompt until accepted', async t => {
  const { controllers, channels, disconnect } = setup(t);
  controllers[0].sendFiles('b', [new File(['consent-ok'], 'consent.txt')]);
  await tick();
  assert.equal(getItems().length, 1);
  assert.equal(getItems()[0].file.name, 'consent.txt');

  disconnect();
  t.mock.timers.tick(40_000);
  assert.equal(getItems().length, 1);
  assert.ok(channels.every(c => c.readyState === 'open'));

  getItems()[0].decide(true);
  await tick();
  assert.equal(getItems()[0].sender, 'Device a');
  assert.equal(await getItems()[0].received.blob.text(), 'consent-ok');

  t.mock.timers.tick(10_000);
  assert.ok(channels.every(c => c.readyState === 'closed'));
  assert.ok(controllers.every(c => c.detachedPeers.size === 0));
});

test('unanswered consent prompt on detached peers expires at 60s and closes after 10s idle grace', async t => {
  const { controllers, channels, disconnect } = setup(t);
  controllers[0].sendFiles('b', [new File(['unanswered'], 'expire.txt')]);
  await tick();
  assert.equal(getItems().length, 1);
  disconnect();

  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(getItems().length, 0);
  assert.ok(channels.every(c => c.readyState === 'open'));

  t.mock.timers.tick(10_000);
  assert.ok(channels.every(c => c.readyState === 'closed'));
  assert.ok(controllers.every(c => c.detachedPeers.size === 0));
});
