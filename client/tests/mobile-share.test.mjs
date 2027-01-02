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
const { default: MobileShare } = await vite.ssrLoadModule('/src/components/MobileShare.tsx');
const { getItems, offerDownload, remove, requestConsent } = await vite.ssrLoadModule('/src/services/incomingFiles.ts');

const star = { id: 'star', alias: 'Star Gazer', deviceModel: 'macOS | Firefox' };
const neo = { id: 'neo', alias: 'Neo Fang', deviceModel: 'Android | Chrome' };
const files = [new File(['abc'], 'notes.txt'), new File(['defgh'], 'photo.jpg', { type: 'image/jpeg' })];

const render = ({ draft = null, ...state } = {}) => renderToStaticMarkup(createElement(MobileShare, {
  state: {
    connectionStatus: 'connected', myId: 'me', myName: 'Moon Walker', peers: [star, neo],
    peerConnectionState: { star: 'connected', neo: 'connected' }, transfers: {}, ...state,
  },
  device: 'iOS | Safari', draft, onDraftChange() {}, onSendFiles() {}, onCancel() {},
}));
const button = (html, label) => html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0];

test('shows the own name and preselects the first device', () => {
  const html = render();
  for (const text of ['Moon Walker', 'Star Gazer', 'macOS, Firefox', 'Neo Fang']) assert.ok(html.includes(text), text);
  assert.equal(html.match(/checked=""/g)?.length, 1);
  assert.doesNotMatch(button(html, 'Choose files for Star Gazer'), /disabled=""/);
  assert.doesNotMatch(html, /Connected/);
});

test('waits for the connection before files can be chosen', () => {
  assert.match(button(render({ peerConnectionState: {} }), 'Connecting to Star Gazer…'), /disabled=""/);
});

for (const [connectionStatus, title] of [
  ['connecting', 'Looking for peers'], ['connected', 'No peers found'], ['disconnected', 'Connection lost'],
]) {
  test(`shows "${title}" without devices and keeps the file input when ${connectionStatus}`, () => {
    const html = render({ connectionStatus, peers: [] });
    assert.ok(html.includes(title));
    assert.match(html, /<input[^>]*type="file"/);
  });
}

test('lists the chosen files with their total size before sending', () => {
  const html = render({ draft: { peer: neo, files } });
  for (const text of ['Neo Fang', 'notes.txt', '3 B', 'photo.jpg', '5 B', 'Add more']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(button(html, 'Send 2 files, 8 B'), /disabled=""/);
  assert.doesNotMatch(html, /Star Gazer/);
});

test('does not send to a device that is still connecting', () => {
  const html = render({ draft: { peer: neo, files }, peerConnectionState: {} });
  assert.match(button(html, 'Connecting to Neo Fang…'), /disabled=""/);
});

test('keeps the files when the chosen device leaves', () => {
  const left = render({ peers: [star], draft: { peer: neo, files } });
  assert.ok(left.includes('Not connected') && left.includes('notes.txt'));
  assert.ok(button(left, 'Choose another device'));
  assert.ok(button(render({ peers: [star], draft: { files } }), 'Continue with 2 files'));
});

test('shows the progress and allows canceling', () => {
  const sending = { status: 'sending', name: 'photo.jpg', size: 2_000_000, progress: 0.25, canCancel: true };
  const html = render({ transfers: { star: sending } });
  assert.ok(html.includes('0.5 / 2 MB') && html.includes('role="progressbar"'));
  assert.doesNotMatch(button(html, 'Cancel'), /disabled=""/);
  assert.match(button(render({ transfers: { star: { ...sending, canCancel: false } } }), 'Cancel'), /disabled=""/);
});

test('shows how the last transfer ended', () => {
  const html = render({ transfers: { star: { status: 'declined', name: 'photo.jpg' } } });
  assert.ok(html.includes('Declined by recipient · photo.jpg'));
  assert.ok(button(html, 'Choose files for Star Gazer'));
});

test('puts a request first and keeps received files next to the devices', () => {
  offerDownload('Star Gazer', { name: 'old.pdf', size: 10, mime: '', blob: new Blob([]) });
  const idle = render();
  assert.ok(idle.includes('old.pdf') && idle.includes('Choose files for Star Gazer'));

  const request = new AbortController();
  void requestConsent('Neo Fang', { name: 'new.pdf', size: 20, mime: '' }, request.signal);
  const asked = render({ draft: { peer: neo, files } });
  assert.ok(asked.indexOf('new.pdf') < asked.indexOf('old.pdf'));
  assert.ok(button(asked, 'Accept') && button(asked, 'Decline'));
  assert.doesNotMatch(asked, /Choose files|notes\.txt/);

  request.abort();
  getItems().forEach(remove);
});
