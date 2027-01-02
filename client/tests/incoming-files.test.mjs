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
const { default: RequestDialog } = await vite.ssrLoadModule('/src/components/RequestDialog.tsx');
const { getItems, offerDownload, requestConsent } = await vite.ssrLoadModule('/src/services/incomingFiles.ts');
const { formatAmount, formatSize } = await vite.ssrLoadModule('/src/lib/fileSize.ts');

test('formats sizes with decimal units', () => {
  assert.deepEqual([0, 999, 1000, 1540, 2_000_000, 3_250_000_000].map(formatSize),
    ['0 B', '999 B', '1 KB', '1.5 KB', '2 MB', '3.3 GB']);
  assert.equal(formatAmount(2_000_000, 0.25), '0.5 / 2 MB');
});

test('asks about one request at a time and lists received files separately', async () => {
  const dialog = () => renderToStaticMarkup(createElement(RequestDialog));
  const list = () => renderToStaticMarkup(createElement(IncomingFiles));
  assert.equal(list(), '');
  assert.doesNotMatch(dialog(), /Accept|Decline/);

  const request = new AbortController();
  const ask = (sender, name) => requestConsent(sender, { name, size: 1540, mime: 'text/plain' }, request.signal);
  const first = ask('Moon Walker', 'notes.txt');
  void ask('Neo Fang', 'later.txt');
  offerDownload('Star Gazer', { name: 'photo.jpg', size: 2_000_000, mime: 'image/jpeg', blob: new Blob([]) });

  const html = dialog();
  for (const text of ['Moon Walker', 'wants to send you a file', 'notes.txt', '1.5 KB', '>Accept<', '>Decline<', '1 more waiting']) {
    assert.ok(html.includes(text), text);
  }
  assert.doesNotMatch(html, /later\.txt|photo\.jpg|bytes|<svg/);

  const received = list();
  for (const text of ['Star Gazer', 'photo.jpg', '2 MB', '>Dismiss<']) assert.ok(received.includes(text), text);
  assert.doesNotMatch(received, /notes\.txt|Accept/);

  getItems()[0].decide(true);
  assert.equal(await first, true);
  assert.ok(dialog().includes('later.txt'));
  assert.doesNotMatch(dialog(), /more waiting/);

  // The sender canceled.
  request.abort();
  assert.doesNotMatch(dialog(), /Accept|Decline/);
});
