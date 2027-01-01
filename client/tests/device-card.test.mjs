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
const { default: DeviceCard } = await vite.ssrLoadModule('/src/components/DeviceCard.tsx');

const render = transfer => renderToStaticMarkup(createElement(DeviceCard, {
  peer: { id: 'peer', alias: 'Star Gazer' }, ready: true, transfer, onSendFiles() {}, onCancel() {},
}));
const live = { name: 'photo.jpg', size: 2_000_000, progress: 0, canCancel: true };
const texts = {
  waiting: 'Waiting for the recipient to accept',
  sending: '0.5 / 2 MB',
  declined: 'Declined by recipient',
  expired: 'No response, request expired',
  canceled: 'Canceled',
  failed: 'Send failed',
};

for (const [status, transfer, button] of [
  ['waiting', live, 'Cancel'],
  ['sending', { ...live, progress: 0.25 }, 'Cancel'],
  ['declined', { name: 'photo.jpg' }, 'Send'],
  ['expired', { name: 'photo.jpg' }, 'Send'],
  ['canceled', { name: 'photo.jpg' }, 'Send'],
  ['failed', { name: 'photo.jpg' }, 'Send'],
]) {
  test(`shows its own text and a ${button} button when ${status}`, () => {
    const html = render({ status, ...transfer });
    for (const [other, text] of Object.entries(texts)) {
      assert.equal(html.includes(text), other === status, text);
    }
    assert.ok(html.includes('photo.jpg'));
    assert.ok(html.includes(`>${button}</button>`));
    assert.doesNotMatch(html, /disabled=""/);
    assert.equal(html.includes('role="progressbar"'), status === 'sending');
  });
}

test('disables Cancel once only the final confirmation is pending', () => {
  const html = render({ status: 'sending', ...live, progress: 1, canCancel: false });
  assert.match(html, /<button[^>]*disabled=""[^>]*>Cancel<\/button>/);
});

test('shows no transfer status when nothing was sent', () => {
  const html = render(undefined);
  assert.doesNotMatch(html, /role="status"/);
  assert.ok(html.includes('>Send</button>'));
});
