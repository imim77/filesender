import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { WebRTCController } = await vite.ssrLoadModule('/src/services/webrtccontroller.ts');

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const originals = { WebSocket: globalThis.WebSocket, RTCPeerConnection: globalThis.RTCPeerConnection, window: globalThis.window };
  const sockets = [];
  globalThis.window = new EventTarget();
  globalThis.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = 0;
    log = [];
    constructor() { sockets.push(this); }
    send(data) {
      assert.equal(this.readyState, 1);
      this.log.push(JSON.parse(data).type);
    }
    close() { this.readyState = 2; this.log.push('closed'); }
    open() { this.readyState = 1; this.onopen(); }
    receive(message) { this.onmessage({ data: JSON.stringify(message) }); }
  };
  globalThis.RTCPeerConnection = class {
    connectionState = 'connected';
    createDataChannel() { return { readyState: 'connecting', close() {}, send() {} }; }
    async createOffer() { return { type: 'offer', sdp: 'offer' }; }
    async setLocalDescription() {}
    async getStats() { return new Map(); }
    close() { this.connectionState = 'closed'; }
  };
  const controller = new WebRTCController('local', 'browser');
  t.after(() => {
    controller.destroy();
    Object.assign(globalThis, originals);
  });
  return {
    controller, sockets,
    page: (type, persisted) => window.dispatchEvent(Object.assign(new Event(type), { persisted })),
  };
}

test('closing the page sends LEAVE, closes the connection and does not reconnect', t => {
  const { controller, sockets, page } = setup(t);
  sockets[0].open();
  page('pagehide', false);
  assert.deepEqual(sockets[0].log, ['UPDATE', 'LEAVE', 'closed']);
  t.mock.timers.tick(60_000);
  assert.equal(sockets.length, 1);

  controller.destroy();
  assert.deepEqual(sockets[0].log, ['UPDATE', 'LEAVE', 'closed']);
});

test('destroy sends LEAVE and ignores later page events', t => {
  const { controller, sockets, page } = setup(t);
  sockets[0].open();
  controller.destroy();
  page('pagehide', true);
  page('pageshow', true);
  t.mock.timers.tick(60_000);
  assert.deepEqual(sockets[0].log, ['UPDATE', 'LEAVE', 'closed']);
  assert.equal(sockets.length, 1);
});

test('a page restored from the browser cache connects again', t => {
  const { controller, sockets, page } = setup(t);
  page('pageshow', false); // the first load must not open a second connection
  assert.equal(sockets.length, 1);
  sockets[0].open();
  sockets[0].receive({ type: 'HELLO', client: { id: 'a' }, peers: [{ id: 'b' }] });
  page('pagehide', true);
  assert.equal(controller.getSnapshot().connectionStatus, 'disconnected');
  assert.deepEqual(controller.getSnapshot().peers, []);

  page('pageshow', true);
  assert.equal(sockets.length, 2);
  // The old connection ends only after the page is back, and must not replace the new one.
  assert.equal(sockets[0].onclose, null);
  sockets[1].open();
  sockets[1].receive({ type: 'HELLO', client: { id: 'a2' }, peers: [{ id: 'b' }] });
  assert.deepEqual(sockets[1].log, ['UPDATE']);
  assert.equal(controller.getSnapshot().connectionStatus, 'connected');
  assert.equal(controller.getSnapshot().myId, 'a2');
  assert.deepEqual(controller.getSnapshot().peers.map(({ id }) => id), ['b']);
  t.mock.timers.tick(60_000);
  assert.equal(sockets.length, 2);
});

test('a page that is left before it connects, or while it waits to reconnect, stays disconnected', t => {
  const { sockets, page } = setup(t);
  page('pagehide', true); // still connecting, so LEAVE cannot be sent
  assert.deepEqual(sockets[0].log, ['closed']);

  page('pageshow', true);
  sockets[1].open();
  sockets[1].onclose();
  page('pagehide', true);
  t.mock.timers.tick(60_000);
  assert.equal(sockets.length, 2);

  page('pageshow', true);
  assert.equal(sockets.length, 3);
});

test('another device leaving does not interrupt a transfer', async t => {
  const { controller, sockets } = setup(t);
  const [socket] = sockets;
  socket.open();
  socket.receive({ type: 'HELLO', client: { id: 'a' }, peers: [{ id: 'b' }, { id: 'c' }] });
  const sent = [];
  const channel = { readyState: 'open', bufferedAmount: 0, close() { this.readyState = 'closed'; }, send: data => sent.push(data) };
  controller.peerConnections.get('b').setupDataChannel(channel);
  controller.sendFiles('b', [new File(['hello'], 'file')]);

  socket.receive({ type: 'LEFT', peerId: 'c' });
  socket.receive({ type: 'LEFT', peerId: 'c' }); // a repeated message changes nothing
  assert.deepEqual(controller.getSnapshot().peers.map(({ id }) => id), ['b']);
  channel.onmessage({ data: JSON.stringify({ type: 'accept', id: 1 }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(new TextDecoder().decode(sent.at(-1)), 'hello');
  channel.onmessage({ data: JSON.stringify({ type: 'file-received', id: 1 }) });
  assert.deepEqual(controller.getSnapshot().transfers, {});
  assert.equal(channel.readyState, 'open');
});
