import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { default: Layout } = await vite.ssrLoadModule('/src/components/QuickShareLayout.tsx');

for (const [connectionStatus, title, description, serverStatus] of [
  ['connecting', 'Looking for peers', 'Connecting to the sharing service…', 'Connecting to server…'],
  ['connected', 'No peers found', 'Open Filesender on another device and keep both tabs open.', 'Connected to server'],
  ['disconnected', 'Connection lost', 'Filesender will try again automatically.', 'Disconnected from server'],
]) {
  test(`shows the device and the correct discovery state when ${connectionStatus}`, () => {
    const html = renderToStaticMarkup(createElement(Layout, {
      state: {
        connectionStatus, myId: 'me', myName: 'Moon Walker',
        peers: [], peerConnectionState: {}, transfers: {},
      },
      device: 'Linux | Firefox', onSendFiles() {}, onCancel() {},
    }));
    assert.ok(html.includes('Moon Walker'));
    assert.equal(html.match(/role="status"/g)?.length, 2);
    for (const label of ['Connecting to server…', 'Connected to server', 'Disconnected from server']) {
      assert.equal(html.includes(label), label === serverStatus);
    }
    assert.ok(html.includes('The recipient can accept or decline each file.'));
    assert.equal(html.split(title).length - 1, 1);
    assert.ok(html.includes(description));
    assert.doesNotMatch(html, /Bluetooth|Quick Share|same network|nearby/i);
    if (connectionStatus !== 'connected') {
      assert.doesNotMatch(html, /No peers found|Discoverable/);
    }
  });
}

test('does not claim that listed peers share a network', () => {
  const html = renderToStaticMarkup(createElement(Layout, {
    state: {
      connectionStatus: 'connected', myId: 'me', myName: 'Moon Walker',
      peers: [{ id: 'peer', alias: 'Star Gazer' }], peerConnectionState: {}, transfers: {},
    },
    device: 'Linux | Firefox', onSendFiles() {}, onCancel() {},
  }));
  assert.ok(html.includes('Star Gazer'));
  assert.ok(html.includes('Browser sessions connected to this server.'));
  assert.doesNotMatch(html, /same network|nearby/i);
});
