'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'editor.js'), 'utf8');
const sha = '714a3ba04d674062396f3e5b124055e706fb9bda';
const publishedPhoto = '/assets/editor-1796774400000.png';

function editorHarness(files, status = 200) {
  const requests = [];
  const elements = new Map();
  const context = vm.createContext({
    console,
    atob,
    TextDecoder,
    document: { getElementById(id) { if (!elements.has(id)) elements.set(id, {}); return elements.get(id); } },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: status >= 200 && status < 300, status, json: async () => files };
    },
    // This unit fixture supplies DOM image nodes; the browser suite tests real HTML parsing.
    DOMParser: class {
      parseFromString(src) {
        return { querySelectorAll: selector => selector === 'img' ? [{ getAttribute: () => src }] : [] };
      }
    }
  });
  // Load the shipped editor and its event handlers, without starting page/network initialization.
  assert(source.trimEnd().endsWith('init();'), 'Unexpected editor bootstrap');
  vm.runInContext(source.trimEnd().slice(0, -'init();'.length), context);
  return {
    requests,
    run: expression => vm.runInContext(expression, context),
    archive: () => JSON.parse(vm.runInContext('JSON.stringify(archive)', context))
  };
}

test('a photo published on another device is recognized after the archive loads', async () => {
  const harness = editorHarness([{ type: 'file', name: path.basename(publishedPhoto), path: publishedPhoto.slice(1) }]);
  harness.run(`pages = { 'index.html': ${JSON.stringify(publishedPhoto)} }; assets = {};`);
  assert.match(harness.run('verify().errors.join("\\n")'), /foto non riconosciuta/);
  await harness.run(`loadArchive(${JSON.stringify(sha)})`);
  assert.equal(harness.run('verify().errors.length'), 0);
  assert(harness.archive().includes(publishedPhoto));
});

test('the archive comes from the same immutable revision as the page inventory', async () => {
  const harness = editorHarness([]);
  await harness.run(`loadArchive(${JSON.stringify(sha)})`);
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.requests[0].url, 'https://api.github.com/repos/giacmartino-ux/Monte-Brugiana-Sito/contents/assets?ref=' + sha);
  assert.equal(harness.requests[0].options.method, 'GET');
  assert.equal(harness.requests[0].options.headers.Authorization, undefined);
});

test('only actual supported files in the assets directory enter the archive', async () => {
  const harness = editorHarness([
    { type: 'file', name: 'editor-photo.jpg', path: 'assets/editor-photo.jpg' },
    { type: 'file', name: 'editor-photo.png', path: 'assets/editor-photo.png' },
    { type: 'file', name: 'editor-photo.webp', path: 'assets/editor-photo.webp' },
    { type: 'dir', name: 'folder.jpg', path: 'assets/folder.jpg' },
    { type: 'symlink', name: 'link.jpg', path: 'assets/link.jpg' },
    { type: 'file', name: 'active.svg', path: 'assets/active.svg' },
    { type: 'file', name: '../outside.jpg', path: 'assets/../outside.jpg' },
    { type: 'file', name: 'wrong.jpg', path: 'other/wrong.jpg' },
    { type: 'file', name: 'remote.jpg', path: 'https://example.invalid/remote.jpg' }
  ]);
  await harness.run(`loadArchive(${JSON.stringify(sha)})`);
  const archive = harness.archive();
  for (const ext of ['jpg', 'png', 'webp']) assert(archive.includes('/assets/editor-photo.' + ext));
  assert.equal(archive.length, 16, '13 original photographs plus three supported files');
});

test('reloading the inventory does not duplicate original or published photographs', async () => {
  const harness = editorHarness([
    { type: 'file', name: 'hero-amici.jpg', path: 'assets/hero-amici.jpg' },
    { type: 'file', name: path.basename(publishedPhoto), path: publishedPhoto.slice(1) }
  ]);
  await harness.run(`loadArchive(${JSON.stringify(sha)})`);
  await harness.run(`loadArchive(${JSON.stringify(sha)})`);
  const archive = harness.archive();
  assert.equal(archive.length, 14);
  assert.equal(new Set(archive).size, archive.length);
});

test('a missing photo remains invalid rather than bypassing publication validation', async () => {
  const harness = editorHarness([]);
  await harness.run(`loadArchive(${JSON.stringify(sha)})`);
  harness.run(`pages = { 'index.html': ${JSON.stringify(publishedPhoto)} }; assets = {};`);
  assert.match(harness.run('verify().errors.join("\\n")'), /foto non riconosciuta/);
});

test('an unavailable or malformed archive reports a precise loading error', async () => {
  await assert.rejects(editorHarness({ message: 'Not Found' }, 404).run(`loadArchive(${JSON.stringify(sha)})`), /GitHub: 404/);
  await assert.rejects(editorHarness({ unexpected: true }).run(`loadArchive(${JSON.stringify(sha)})`), /Archivio fotografie non disponibile/);
});

test('page bytes use the pinned commit, preserve accented text and never read stale public HTML', async () => {
  const html = '<!doctype html><html lang="it"><body>Comunità: novità già pubblicate, più ascolto.</body></html>';
  const harness = editorHarness({ type: 'file', encoding: 'base64', content: Buffer.from(html).toString('base64') + '\n' });
  assert.equal(await harness.run(`loadPage('index.html', ${JSON.stringify(sha)})`), html);
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.requests[0].url, 'https://api.github.com/repos/giacmartino-ux/Monte-Brugiana-Sito/contents/index.html?ref=' + sha);
});

test('an unexpected page response cannot become editable content', async () => {
  const harness = editorHarness({ type: 'dir', encoding: 'base64', content: 'aGVsbG8=' });
  await assert.rejects(harness.run(`loadPage('index.html', ${JSON.stringify(sha)})`), /Pagina non disponibile: index.html/);
});
