import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { Peer } = await vite.ssrLoadModule('/src/services/webrtc.ts');

function setup() {
  const states = [];
  const sent = [];
  const peer = new Peer({
    signaling: {}, peerId: 'remote', sessionId: 'session',
    onConnectionStateChange: state => states.push(state),
  });
  peer.pc = { connectionState: 'connected' };
  const channel = { readyState: 'connecting', send: data => sent.push(data) };
  peer.setupDataChannel(channel);
  return { peer, channel, states, sent };
}

test('waits for open, drains files in order and clears readiness on close', async () => {
  const { peer, channel, states, sent } = setup();
  peer.sendFiles([new File([], 'first'), new File([], 'second')]);
  assert.equal(sent.length, 0);
  channel.readyState = 'open';
  channel.onopen();
  assert.equal(states.at(-1), 'connected');
  assert.equal(JSON.parse(sent[0]).name, 'first');
  channel.onmessage({ data: JSON.stringify({ type: 'transfer-complete' }) });
  assert.equal(JSON.parse(sent[1]).name, 'second');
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
});
