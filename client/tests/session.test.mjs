import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
globalThis.window = new EventTarget();
const { WebRTCController } = await vite.ssrLoadModule('/src/services/webrtccontroller.ts');
const { Peer } = await vite.ssrLoadModule('/src/services/webrtc.ts');

function mockGlobals(t, overrides = {}) {
  const originals = {
    WebSocket: globalThis.WebSocket,
    RTCPeerConnection: globalThis.RTCPeerConnection,
    RTCIceCandidate: globalThis.RTCIceCandidate,
  };
  const sent = [];

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = FakeWebSocket.OPEN;
    send(data) { sent.push(JSON.parse(data)); }
    close() {}
  }

  class FakeRTCIceCandidate {
    constructor(init) { Object.assign(this, init); }
    toJSON() { return { candidate: this.candidate, sdpMid: this.sdpMid, sdpMLineIndex: this.sdpMLineIndex }; }
  }

  class FakeRTCPeerConnection {
    connectionState = 'new';
    remoteDescription = null;
    localDescription = null;
    addedCandidates = [];
    closed = false;
    createDataChannel() { return { readyState: 'connecting', close() {} }; }
    async createOffer() { return { type: 'offer', sdp: 'offer-sdp' }; }
    async createAnswer() { return { type: 'answer', sdp: 'answer-sdp' }; }
    async setRemoteDescription(desc) { this.remoteDescription = desc; }
    async setLocalDescription(desc) { this.localDescription = desc; }
    async addIceCandidate(candidate) { this.addedCandidates.push(candidate); }
    close() { this.closed = true; this.connectionState = 'closed'; }
  }

  globalThis.WebSocket = overrides.WebSocket ?? FakeWebSocket;
  globalThis.RTCPeerConnection = overrides.RTCPeerConnection ?? FakeRTCPeerConnection;
  globalThis.RTCIceCandidate = overrides.RTCIceCandidate ?? FakeRTCIceCandidate;

  t.after(() => {
    globalThis.WebSocket = originals.WebSocket;
    globalThis.RTCPeerConnection = originals.RTCPeerConnection;
    globalThis.RTCIceCandidate = originals.RTCIceCandidate;
  });

  return { sent, FakeRTCPeerConnection };
}

test('only the current session can deliver answers and ICE candidates', t => {
  mockGlobals(t);
  const controller = new WebRTCController('local', 'browser');
  t.after(() => controller.destroy());
  const calls = [];
  const peer = { id: 'remote' };
  const dispatch = message => controller.signaling.socket.onmessage({ data: JSON.stringify({ peer, ...message }) });
  const mockPeer = {
    sessionId: 'current',
    isCaller: true,
    HandleAnswer: answer => calls.push(answer),
    HandleCandidate: candidate => calls.push(candidate),
    destroy: () => calls.push('destroy'),
  };
  controller.peerConnections.set(peer.id, mockPeer);
  const candidate = { candidate: 'candidate' };
  for (const sessionId of ['old', undefined, null, '', '  ', 123, {}]) {
    dispatch({ type: 'ANSWER', sessionId, sdp: 'old answer' });
    dispatch({ type: 'CANDIDATE', sessionId, candidate });
    if (sessionId !== 'old') dispatch({ type: 'OFFER', sessionId, sdp: 'invalid' });
  }
  assert.deepEqual(calls, []);
  assert.equal(controller.peerConnections.get(peer.id), mockPeer);
  dispatch({ type: 'ANSWER', sessionId: 'current', sdp: 'valid' });
  dispatch({ type: 'CANDIDATE', sessionId: 'current', candidate });
  assert.deepEqual(calls, [{ type: 'answer', sdp: 'valid' }, candidate]);
});

test('valid offer replaces existing session, drops stale signaling, and delivers new candidates', async t => {
  const { sent } = mockGlobals(t);
  const controller = new WebRTCController('local', 'browser');
  t.after(() => controller.destroy());
  const peer = { id: 'remote' };
  const dispatch = message => controller.signaling.socket.onmessage({ data: JSON.stringify({ peer, ...message }) });

  let oldDestroyed = false;
  const oldCalls = [];
  controller.peerConnections.set(peer.id, {
    sessionId: 'old-session',
    isCaller: true,
    HandleAnswer: answer => oldCalls.push(answer),
    HandleCandidate: candidate => oldCalls.push(candidate),
    destroy: () => { oldDestroyed = true; },
  });

  dispatch({ type: 'OFFER', sessionId: 'new-session', sdp: 'remote-offer' });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(oldDestroyed, true);
  const replacedPeer = controller.peerConnections.get(peer.id);
  assert.ok(replacedPeer);
  assert.equal(replacedPeer.sessionId, 'new-session');
  assert.equal(replacedPeer.isCaller, false);
  assert.deepEqual(sent, [
    { type: 'ANSWER', sessionId: 'new-session', target: 'remote', sdp: 'answer-sdp' },
  ]);

  dispatch({ type: 'ANSWER', sessionId: 'old-session', sdp: 'stale-answer' });
  dispatch({ type: 'CANDIDATE', sessionId: 'old-session', candidate: { candidate: 'stale-cand' } });
  dispatch({ type: 'CANDIDATE', sessionId: 'new-session', candidate: { candidate: 'new-cand' } });
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(oldCalls, []);
  assert.equal(replacedPeer.pc.addedCandidates.length, 1);
  assert.equal(replacedPeer.pc.addedCandidates[0].candidate, 'new-cand');
});

test('destroyed Peer does not emit stale OFFER or ANSWER after async setLocalDescription', async t => {
  let resolveLocalDescription;
  let notifyLocalDescriptionStarted;
  let localDescriptionStarted;
  const resetDeferred = () => {
    localDescriptionStarted = new Promise(resolve => { notifyLocalDescriptionStarted = resolve; });
  };

  const { FakeRTCPeerConnection } = mockGlobals(t);
  class DeferredLocalDescriptionPC extends FakeRTCPeerConnection {
    async setLocalDescription(desc) {
      this.localDescription = desc;
      notifyLocalDescriptionStarted();
      await new Promise(resolve => { resolveLocalDescription = resolve; });
    }
  }
  globalThis.RTCPeerConnection = DeferredLocalDescriptionPC;

  // Caller destroyed while createOffer's setLocalDescription is in flight
  resetDeferred();
  const callerSent = [];
  const caller = new Peer({
    signaling: { send: msg => callerSent.push(msg) },
    peerId: 'remote',
    sessionId: 'stale-offer-session',
    requestConsent: async () => false,
    onFileReceived: () => {},
  });
  caller.isCaller = true;
  caller.createPeerConnection();
  await localDescriptionStarted;
  caller.destroy();
  resolveLocalDescription();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(callerSent, []);

  // Callee destroyed while HandlerOffer's setLocalDescription is in flight
  resetDeferred();
  const calleeSent = [];
  const callee = new Peer({
    signaling: { send: msg => calleeSent.push(msg) },
    peerId: 'remote',
    sessionId: 'stale-answer-session',
    requestConsent: async () => false,
    onFileReceived: () => {},
  });
  const handleOfferPromise = callee.HandlerOffer({ type: 'offer', sdp: 'remote-offer' });
  await localDescriptionStarted;
  callee.destroy();
  resolveLocalDescription();
  await handleOfferPromise;
  assert.deepEqual(calleeSent, []);
});

test('callee ignores unexpected ANSWER with matching sessionId', t => {
  mockGlobals(t);
  const controller = new WebRTCController('local', 'browser');
  t.after(() => controller.destroy());
  const calls = [];
  const peer = { id: 'remote' };
  const dispatch = message => controller.signaling.socket.onmessage({ data: JSON.stringify({ peer, ...message }) });
  controller.peerConnections.set(peer.id, {
    sessionId: 'callee-session',
    isCaller: false,
    HandleAnswer: answer => calls.push(answer),
    HandleCandidate: candidate => calls.push(candidate),
    destroy: () => calls.push('destroy'),
  });

  dispatch({ type: 'ANSWER', sessionId: 'callee-session', sdp: 'unexpected-answer' });
  assert.deepEqual(calls, []);

  const candidate = { candidate: 'valid-cand' };
  dispatch({ type: 'CANDIDATE', sessionId: 'callee-session', candidate });
  assert.deepEqual(calls, [candidate]);
});

test('connectToPeer preserves active in-progress connections on duplicate HELLO and JOIN', t => {
  mockGlobals(t);
  const controller = new WebRTCController('local', 'browser');
  t.after(() => controller.destroy());
  const dispatch = message => controller.signaling.socket.onmessage({ data: JSON.stringify(message) });

  dispatch({
    type: 'HELLO',
    client: { id: 'a-local', alias: 'local' },
    peers: [{ id: 'b-remote', alias: 'remote' }],
  });

  const firstPeer = controller.peerConnections.get('b-remote');
  assert.ok(firstPeer);
  const firstPc = firstPeer.pc;
  assert.equal(firstPc.connectionState, 'new');

  for (const state of ['new', 'connecting', 'connected']) {
    firstPc.connectionState = state;
    dispatch({ type: 'JOIN', peer: { id: 'b-remote', alias: 'remote' } });
    assert.equal(controller.peerConnections.get('b-remote'), firstPeer);
    assert.equal(firstPc.closed, false);
  }

  firstPc.connectionState = 'failed';
  dispatch({ type: 'JOIN', peer: { id: 'b-remote', alias: 'remote' } });
  const secondPeer = controller.peerConnections.get('b-remote');
  assert.equal(firstPc.closed, true);
  assert.equal(firstPeer.pc, null);
  assert.ok(secondPeer);
  assert.notEqual(secondPeer, firstPeer);

  const secondPc = secondPeer.pc;
  secondPc.connectionState = 'closed';
  dispatch({ type: 'JOIN', peer: { id: 'b-remote', alias: 'remote' } });
  const thirdPeer = controller.peerConnections.get('b-remote');
  assert.equal(secondPc.closed, true);
  assert.equal(secondPeer.pc, null);
  assert.ok(thirdPeer);
  assert.notEqual(thirdPeer, secondPeer);
});

test('TURN credentials reach the peer connection but never the console', async t => {
  const configs = [];
  const { FakeRTCPeerConnection } = mockGlobals(t);
  globalThis.RTCPeerConnection = class extends FakeRTCPeerConnection {
    constructor(config) { super(); configs.push(config); }
  };
  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    t.mock.method(console, method, (...args) => logged.push(inspect(args, { depth: null })));
  }
  const iceServers = [{ urls: ['turn:turn.example.com:3478'], username: 'turn-user', credential: 'turn-secret' }];
  const controller = new WebRTCController('a', 'browser');
  t.after(() => controller.destroy());
  const receive = message => controller.signaling.socket.onmessage({ data: JSON.stringify(message) });

  // One connection is started by this side and one by the other.
  receive({ type: 'HELLO', client: { id: 'b' }, peers: [{ id: 'c' }], iceServers });
  receive({ type: 'OFFER', peer: { id: 'a' }, sessionId: 'session', sdp: 'offer-sdp' });
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(configs, [{ iceServers }, { iceServers }]);
  const output = logged.join('\n');
  assert.match(output, /turn:turn\.example\.com/);
  assert.doesNotMatch(output, /turn-user|turn-secret/);
});
