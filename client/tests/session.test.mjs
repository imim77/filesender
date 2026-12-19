import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { WebRTCController } = await vite.ssrLoadModule('/src/services/webrtccontroller.ts');

test('only the current session can deliver answers and ICE candidates', t => {
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class { close() {} };
  t.after(() => { globalThis.WebSocket = original; });
  const controller = new WebRTCController('local', 'browser');
  t.after(() => controller.destroy());
  const calls = [];
  const peer = { id: 'remote' };
  const dispatch = message => controller.signaling.socket.onmessage({ data: JSON.stringify({ peer, ...message }) });
  controller.peerConnections.set(peer.id, {
    sessionId: 'current',
    HandleAnswer: answer => calls.push(answer),
    HandleCandidate: candidate => calls.push(candidate),
    destroy: () => calls.push('destroy'),
  });
  const candidate = { candidate: 'candidate' };
  for (const sessionId of ['old', undefined, null, '', '  ']) {
    dispatch({ type: 'ANSWER', sessionId, sdp: 'old answer' });
    dispatch({ type: 'CANDIDATE', sessionId, candidate });
    if (sessionId !== 'old') dispatch({ type: 'OFFER', sessionId, sdp: 'invalid' });
  }
  assert.deepEqual(calls, []);
  dispatch({ type: 'ANSWER', sessionId: 'current', sdp: 'valid' });
  dispatch({ type: 'CANDIDATE', sessionId: 'current', candidate });
  assert.deepEqual(calls, [{ type: 'answer', sdp: 'valid' }, candidate]);
});
