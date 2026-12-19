import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { WebRTCController } = await vite.ssrLoadModule('/src/services/webrtccontroller.ts');
const { getItems, remove } = await vite.ssrLoadModule('/src/services/incomingFiles.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class { close() {} };
  const controllers = ['a', 'b'].map(id => new WebRTCController(id, 'browser'));
  t.after(() => {
    controllers.forEach(controller => controller.destroy());
    getItems().forEach(remove);
    globalThis.WebSocket = original;
  });
  const peers = controllers.map((controller, i) => {
    const id = i === 0 ? 'b' : 'a';
    controller.peers = [{ id, alias: 'Device ' + id }];
    const peer = controller.constructPeer(id, 'original');
    controller.peerConnections.set(id, peer);
    peer.pc = { connectionState: 'connected', close() {} };
    return peer;
  });
  const channels = peers.map((peer, i) => ({
    readyState: 'open',
    close() { this.readyState = 'closed'; },
    send(data) {
      queueMicrotask(() => peers[1-i].dc?.onmessage({ data: data.buffer ?? data }));
    },
  }));
  peers.forEach((peer, i) => peer.setupDataChannel(channels[i]));
  function disconnect() {
    controllers[0].signaling.socket.onclose({});
    controllers[1].signaling.socket.onmessage({ data: JSON.stringify({ type: 'LEFT', peerId: 'a' }) });
  }
  return { controllers, channels, disconnect };
}

test('WebSocket close and LEFT preserve a multi-part transfer through a new HELLO', async t => {
  const { controllers, channels, disconnect } = setup(t);
  const bytes = Buffer.alloc(1_100_000, 42);
  controllers[0].sendFiles('b', [new File([bytes], 'transfer')]);
  await tick();
  const send = channels[0].send;
  let interrupted = false;
  channels[0].send = data => {
    if (!interrupted && typeof data !== 'string') {
      interrupted = true;
      disconnect();
      t.mock.timers.tick(5000);
      const hello = { type: 'HELLO', client: { id: 'z' }, peers: [{ id: 'b' }] };
      controllers[0].signaling.socket.onmessage({ data: JSON.stringify(hello) });
    }
    send(data);
  };
  getItems()[0].decide(true);
  for (let i = 0; i < 100 && !getItems()[0]?.received; i++) await tick();
  assert.ok(interrupted);
  assert.equal(controllers[0].getSnapshot().myId, 'z');
  assert.equal(getItems()[0].sender, 'Device a');
  assert.deepEqual(Buffer.from(await getItems()[0].received.blob.arrayBuffer()), bytes);
  t.mock.timers.tick(120_000);
  assert.ok(channels.every(channel => channel.readyState === 'closed'));
  assert.ok(controllers.every(controller => controller.detachedPeers.size === 0));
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
