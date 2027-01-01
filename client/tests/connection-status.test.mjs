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

for (const [connectionStatus, title, description] of [
  ['connecting', 'Looking for peers', 'Connecting to the sharing service…'],
  ['connected', 'No peers found', 'Open Filesender in another browser'],
  ['disconnected', 'Connection lost', 'Filesender will try again automatically.'],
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
    assert.equal(html.match(/role="status"/g)?.length, 1);
    assert.equal(html.split(title).length - 1, 1);
    assert.ok(html.includes(description));
    assert.doesNotMatch(html, /Bluetooth|Quick Share/i);
    if (connectionStatus !== 'connected') {
      assert.doesNotMatch(html, /No peers found|Discoverable/);
    }
  });
}
