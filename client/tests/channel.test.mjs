import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { Peer } = await vite.ssrLoadModule('/src/services/webrtc.ts');

function setup() {
  const states = [];
  const sent = [];
  const peer = new Peer({
    signaling: {}, peerId: 'remote', sessionId: 'session',
    requestConsent: async () => false, onFileReceived: () => {},
    onConnectionStateChange: state => states.push(state),
  });
  peer.pc = { connectionState: 'connected' };
  const channel = { readyState: 'connecting', send: data => sent.push(data) };
  peer.setupDataChannel(channel);
  return { peer, channel, states, sent };
}

test('waits for open, sends the deferred file and clears readiness on close', async () => {
  const { peer, channel, states, sent } = setup();
  peer.sendFiles([new File([], 'first')]);
  assert.equal(sent.length, 0);
  channel.readyState = 'open';
  channel.onopen();
  assert.equal(states.at(-1), 'connected');
  assert.equal(JSON.parse(sent[0]).name, 'first');
  assert.equal(sent.length, 1);
  channel.readyState = 'closed';
  channel.onclose();
  assert.notEqual(states.at(-1), 'connected');
});

test('a failed send releases the queue', async () => {
  const { peer, channel, sent } = setup();
  channel.readyState = 'open';
  channel.onopen();
  const send = channel.send;
  channel.send = () => { throw new Error('test send error'); };
  peer.sendFiles([new File([], 'failed')]);
  await new Promise(resolve => setImmediate(resolve));
  channel.send = send;
  peer.sendFiles([new File([], 'retry')]);
  assert.equal(JSON.parse(sent[0]).name, 'retry');
  channel.readyState = 'closed';
  channel.onclose();
});

test('already-open incoming data channel updates readiness, flushes deferred files, and reports closed', async () => {
  const states = [];
  const sent = [];
  const peer = new Peer({
    signaling: {}, peerId: 'remote', sessionId: 'session',
    requestConsent: async () => false, onFileReceived: () => {},
    onConnectionStateChange: state => states.push(state),
  });
  peer.pc = { connectionState: 'connected' };
  peer.sendFiles([new File([], 'deferred')]);
  const channel = { readyState: 'open', send: data => sent.push(data) };
  peer.setupDataChannel(channel);
  assert.equal(peer.isConnected, true);
  assert.equal(states.at(-1), 'connected');
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0]).name, 'deferred');
  channel.readyState = 'closed';
  channel.onclose();
  assert.equal(peer.isConnected, false);
  assert.equal(states.at(-1), 'closed');
});

test('does not buffer files when peer is closed or destroyed', () => {
  const sent = [];
  const peer = new Peer({
    signaling: {}, peerId: 'remote', sessionId: 'session',
    requestConsent: async () => false, onFileReceived: () => {},
  });
  peer.pc = { connectionState: 'closed', close() {} };
  peer.sendFiles([new File([], 'closed')]);
  peer.destroy();
  peer.sendFiles([new File([], 'destroyed')]);
  peer.pc = { connectionState: 'connected' };
  peer.setupDataChannel({ readyState: 'open', send: data => sent.push(data) });
  assert.equal(sent.length, 0);
});
