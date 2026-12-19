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

for (const [connectionStatus, label, title] of [
  ['connecting', 'Connecting to server…', 'Devices will appear here'],
  ['connected', 'Connected to server', 'No other devices found'],
  ['disconnected', 'Disconnected from server', 'Device discovery unavailable'],
]) {
  test(`mobile and desktop show the correct discovery state when ${connectionStatus}`, () => {
    const html = renderToStaticMarkup(createElement(Layout, {
      alias: 'Moon Walker', browserPeer: 'Linux | Firefox', connectionStatus,
      peers: [], peerConnectionState: {}, onSendFiles() {},
    }));
    assert.equal(html.match(/role="status"/g)?.length, 2);
    assert.ok(html.includes(label));
    assert.equal(html.split(title).length - 1, 2);
    assert.doesNotMatch(html, /Bluetooth|Quick Share|same network/i);
    if (connectionStatus !== 'connected') {
      assert.doesNotMatch(html, /No other devices found|0 total/);
    }
  });
}
