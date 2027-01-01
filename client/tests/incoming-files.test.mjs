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
const { default: IncomingFiles } = await vite.ssrLoadModule('/src/components/IncomingFiles.tsx');
const { offerDownload, requestConsent } = await vite.ssrLoadModule('/src/services/incomingFiles.ts');
const { formatAmount, formatSize } = await vite.ssrLoadModule('/src/lib/fileSize.ts');

test('formats sizes with decimal units', () => {
  assert.deepEqual([0, 999, 1000, 1540, 2_000_000, 3_250_000_000].map(formatSize),
    ['0 B', '999 B', '1 KB', '1.5 KB', '2 MB', '3.3 GB']);
  assert.equal(formatAmount(2_000_000, 0.25), '0.5 / 2 MB');
});

test('lists consent requests and received files with readable sizes', () => {
  const render = () => renderToStaticMarkup(createElement(IncomingFiles));
  assert.equal(render(), '');

  const request = new AbortController();
  void requestConsent('Moon Walker', { name: 'notes.txt', size: 1540, mime: 'text/plain' }, request.signal);
  offerDownload('Star Gazer', { name: 'photo.jpg', size: 2_000_000, mime: 'image/jpeg', blob: new Blob([]) });

  const html = render();
  for (const text of ['Moon Walker', 'notes.txt', '1.5 KB', '>Accept<', '>Decline<',
    'Star Gazer', 'photo.jpg', '2 MB', '>Dismiss<']) {
    assert.ok(html.includes(text), text);
  }
  assert.doesNotMatch(html, /bytes/);

  request.abort();
  assert.doesNotMatch(render(), /Accept|Decline/);
});
