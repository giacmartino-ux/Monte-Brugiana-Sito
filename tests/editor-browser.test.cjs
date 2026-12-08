'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const runtimePaths = [path.join(root, '.test-runtime', 'node_modules'), process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES].filter(Boolean);
const { chromium } = require(require.resolve('playwright', { paths: runtimePaths }));
const tempDir = fs.mkdtempSync(path.join(root, '.editor-test-'));
const outputDir = path.join(root, 'test-results');
fs.mkdirSync(outputDir, { recursive: true });
process.env.TMPDIR = tempDir;
const origin = 'http://127.0.0.1:3129';
const baseHead = '714a3ba04d674062396f3e5b124055e706fb9bda';
const newHead = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const mockToken = 'LOCAL-MOCK-NOT-A-CREDENTIAL';
const pages = ['index.html', 'la-fatica.html', 'la-comunita.html', 'don-marco.html', 'il-percorso.html'];
const originalPhotos = fs.readdirSync(path.join(root, 'assets')).filter(name => /^[a-z0-9-]+\.(jpg|png|webp)$/.test(name));
const requests = [];
const results = [];
const errors = [];
const mockHeaders = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Accept, Authorization, Content-Type' };
let deployed = false;
let publishedPages = {};
let publishedPhotos = [];
let remoteHeadOverride = null;
let appLog = '';
const app = cp.spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, PORT: '3129' }, stdio: 'pipe' });
app.stdout.on('data', data => { appLog += data.toString(); });
app.stderr.on('data', data => { appLog += data.toString(); });

async function routeNetwork(route) {
  const req = route.request();
  const u = new URL(req.url());
  if (u.origin === origin) {
    // Keep serving old public HTML even after the mock commit: the editor must read its pinned Git revision.
    if (deployed && publishedPhotos.includes(u.pathname)) return route.fulfill({ contentType: 'image/jpeg', body: fs.readFileSync(path.join(root, 'assets/hero-amici.jpg')) });
    return route.continue();
  }
  if (u.hostname !== 'api.github.com') return route.abort();
  const prefix = '/repos/giacmartino-ux/Monte-Brugiana-Sito';
  if (!u.pathname.startsWith(prefix)) {
    errors.push('Unexpected repository request: ' + u.pathname);
    return route.fulfill({ status: 500, body: 'Unexpected repository' });
  }
  const p = u.pathname.slice(prefix.length);
  const method = req.method();
  if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: mockHeaders });
  const body = req.postDataJSON();
  requests.push({ method, path: p, query: u.search, body });
  let answer;
  const deployedHead = deployed ? newHead : baseHead;
  if (p === '/git/ref/heads/main' && method === 'GET') answer = { object: { sha: remoteHeadOverride || deployedHead } };
  else if (p === '/contents' && method === 'GET' && u.searchParams.get('ref') === deployedHead) answer = pages.map(name => ({ name, type: 'file', path: name }));
  else if (p === '/contents/assets' && method === 'GET' && u.searchParams.get('ref') === deployedHead) answer = [...originalPhotos, ...(deployed ? publishedPhotos.map(p => p.slice('/assets/'.length)) : [])].map(name => ({ name, type: 'file', path: 'assets/' + name }));
  else if (p.startsWith('/contents/') && method === 'GET' && pages.includes(p.slice('/contents/'.length)) && u.searchParams.get('ref') === deployedHead) {
    const name = p.slice('/contents/'.length);
    const content = deployed ? publishedPages[name] : fs.readFileSync(path.join(root, name), 'utf8');
    answer = { type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64') };
  }
  else if (p === '/git/commits/' + baseHead && method === 'GET') answer = { tree: { sha: 'cccccccccccccccccccccccccccccccccccccccc' } };
  else if (p === '/git/blobs' && method === 'POST') answer = { sha: String(requests.length).padStart(40, '0') };
  else if (p === '/git/trees' && method === 'POST') answer = { sha: 'dddddddddddddddddddddddddddddddddddddddd' };
  else if (p === '/git/commits' && method === 'POST') answer = { sha: newHead };
  else if (p === '/git/refs/heads/main' && method === 'PATCH') answer = { object: { sha: newHead } };
  else {
    errors.push('Unexpected mocked API request: ' + method + ' ' + p + u.search);
    return route.fulfill({ status: 500, body: 'Unexpected mock request' });
  }
  return route.fulfill({ contentType: 'application/json', headers: mockHeaders, body: JSON.stringify(answer) });
}

async function ready(page) {
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('Editor pronto'));
}

async function waitForTitle(page, title) {
  await page.waitForFunction(expected => document.getElementById('canvas').contentDocument?.title === expected, title);
}

async function waitForHeading(page, heading) {
  await page.waitForFunction(expected => document.getElementById('canvas').contentDocument?.querySelector('h1')?.firstChild?.nodeValue === expected, heading);
}

async function validationReport(page) {
  await page.locator('#check').click();
  const text = await page.locator('#report').textContent();
  await page.locator('#close').click();
  return text;
}

async function main() {
  let browser, page;
  let result = 'failed';
  let failure;
  try {
    let healthy = false;
    for (let n = 0; n < 50; n++) {
      if (app.exitCode !== null) throw Error('Local server exited: ' + appLog);
      try { const r = await fetch(origin + '/health'); if (r.ok) { healthy = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(healthy, 'Local server did not become healthy: ' + appLog);
    const launchOptions = { headless: true };
    if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;
    browser = await chromium.launch(launchOptions);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    await ctx.route('**/*', routeNetwork);
    page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/editor');
    await ready(page);
    assert.equal(await page.locator('#page option').count(), 5);
    for (const name of pages) {
      const title = fs.readFileSync(path.join(root, name), 'utf8').match(/<title>([^<]*)<\/title>/)[1];
      await page.locator('#page').selectOption(name);
      await waitForTitle(page, title);
      const photos = page.frameLocator('#canvas').locator('img');
      for (let i = 0; i < await photos.count(); i++) await photos.nth(i).scrollIntoViewIfNeeded();
      await page.waitForFunction(() => [...document.getElementById('canvas').contentDocument.images].every(img => img.complete && img.naturalWidth > 0));
    }
    await page.locator('#page').selectOption('index.html');
    await waitForTitle(page, fs.readFileSync(path.join(root, 'index.html'), 'utf8').match(/<title>([^<]*)<\/title>/)[1]);
    results.push('All five pages and their actual local photographs loaded');

    let frame = page.frameLocator('#canvas');
    await frame.locator('h1').first().click();
    const field = page.locator('#selection textarea').first();
    await field.fill('COLLAUDO LOCALE EDITOR');
    await field.press('Tab');
    assert((await page.evaluate(() => JSON.parse(localStorage.getItem('brugiana-editor-v2')).pages['index.html'])).includes('COLLAUDO LOCALE EDITOR'));
    await page.reload();
    await ready(page);
    await waitForHeading(page, 'COLLAUDO LOCALE EDITOR');
    results.push('Text edit persisted across reload');

    frame = page.frameLocator('#canvas');
    await frame.locator('h1').first().click();
    await page.locator('#selection textarea').first().fill('SECOND EDIT');
    await page.locator('#selection textarea').first().press('Tab');
    await page.locator('#undo').click();
    await waitForHeading(page, 'COLLAUDO LOCALE EDITOR');
    assert.equal(await frame.locator('h1 em').textContent(), 'E tu, a chi racconti come stai?');
    await page.locator('#redo').click();
    await waitForHeading(page, 'SECOND EDIT');
    await page.locator('#undo').click();
    await waitForHeading(page, 'COLLAUDO LOCALE EDITOR');
    results.push('Undo and redo restore the correct text');

    await frame.locator('img').first().click();
    await page.locator('#selection input[type=file]').setInputFiles(path.join(root, 'assets/hero-amici.jpg'));
    await page.waitForFunction(() => Object.keys(JSON.parse(localStorage.getItem('brugiana-editor-v2')).assets).length === 1);
    results.push('Uploaded photograph is retained in the draft');
    const initialReport = await validationReport(page);
    assert(initialReport.includes('Nessun errore interno rilevato.'), initialReport);
    results.push('Draft link and photo validation passed');

    const dlPromise = page.waitForEvent('download');
    await page.locator('#export').click();
    const dl = await dlPromise;
    const draft = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    assert(draft.pages['index.html'].includes('COLLAUDO LOCALE EDITOR'));
    assert.equal(Object.keys(draft.assets).length, 1);
    results.push('Export contains every edited page and the uploaded photograph');

    const importCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await importCtx.route('**/*', routeNetwork);
    const imported = await importCtx.newPage();
    imported.on('pageerror', error => errors.push(error.message));
    await imported.goto(origin + '/editor');
    await ready(imported);
    await imported.locator('#importFile').setInputFiles({ name: 'brugiana-bozza.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(draft)) });
    await waitForHeading(imported, 'COLLAUDO LOCALE EDITOR');
    const importedState = await imported.evaluate(() => JSON.parse(localStorage.getItem('brugiana-editor-v2')));
    assert.deepEqual(importedState, draft);
    assert((await validationReport(imported)).includes('Nessun errore interno rilevato.'));
    await imported.reload();
    await ready(imported);
    await waitForHeading(imported, 'COLLAUDO LOCALE EDITOR');
    await imported.screenshot({ path: path.join(outputDir, 'mobile-imported-draft.png'), fullPage: true });
    await importCtx.close();
    results.push('Import on a clean mobile-sized browser restores the draft and survives reload');

    page.on('dialog', async dialog => { if (dialog.type() === 'prompt') await dialog.accept(mockToken); else await dialog.accept(); });
    await page.locator('#publish').click();
    await page.waitForFunction(() => document.getElementById('report').textContent.includes('Modifiche salvate.'));
    assert(!(await page.locator('#report').textContent()).includes('Railway'));
    assert(requests.some(r => r.method === 'PATCH' && r.path === '/git/refs/heads/main' && r.body.sha === newHead && r.body.force === false));
    const commit = requests.find(r => r.method === 'POST' && r.path === '/git/commits');
    assert.deepEqual(commit.body.parents, [baseHead]);
    const tree = requests.find(r => r.method === 'POST' && r.path === '/git/trees').body.tree;
    assert(pages.every(p => tree.some(entry => entry.path === p)));
    assert(tree.some(entry => entry.path === Object.keys(draft.assets)[0].slice(1)));
    assert(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(mockToken));
    await page.locator('#close').click();
    results.push('Mocked publication includes pages and photo, preserves the expected parent, uses force:false and saves no token');

    publishedPages = draft.pages;
    publishedPhotos = Object.keys(draft.assets);
    deployed = true;
    const clean = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await clean.route('**/*', routeNetwork);
    const fresh = await clean.newPage();
    fresh.on('pageerror', error => errors.push(error.message));
    await fresh.goto(origin + '/editor');
    await ready(fresh);
    await waitForHeading(fresh, 'COLLAUDO LOCALE EDITOR');
    assert(!(await fresh.evaluate(async () => (await fetch('/index.html', { cache: 'no-store' })).text())).includes('COLLAUDO LOCALE EDITOR'));
    assert.equal(await fresh.evaluate(() => localStorage.getItem('brugiana-editor-v2')), null);
    const freshReport = await validationReport(fresh);
    assert(freshReport.includes('Nessun errore interno rilevato.'), freshReport);
    await fresh.frameLocator('#canvas').locator('img').first().click();
    assert.equal(await fresh.locator('.archive img').count(), originalPhotos.length + 1);
    assert.equal(await fresh.locator('.archive img').evaluateAll((images, photo) => images.filter(img => img.getAttribute('alt') === photo).length, publishedPhotos[0]), 1);
    await fresh.screenshot({ path: path.join(outputDir, 'fresh-device-published-photo.png'), fullPage: true });
    await clean.close();
    results.push('A clean mobile-sized browser recognizes the published photograph in validation and the archive');
    results.push('A delayed public deployment cannot overwrite the newer page contents from the pinned Git commit');

    const writesBefore = requests.filter(r => r.method !== 'GET').length;
    remoteHeadOverride = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    await page.locator('#publish').click();
    await page.waitForFunction(() => document.getElementById('report').textContent.includes('Il repository è cambiato'));
    assert.equal(requests.filter(r => r.method !== 'GET').length, writesBefore);
    results.push('A concurrent repository change stops publication before any write');
    assert.equal(errors.length, 0, 'Unexpected browser or mock errors: ' + errors.join(';'));
    result = 'passed';
  } catch (error) {
    failure = error.stack || String(error);
    if (page) await page.screenshot({ path: path.join(outputDir, 'failure.png'), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    const report = { result, results, failure, browserErrors: errors, requestCount: requests.length, networkMode: 'loopback only; GitHub fully mocked; all other browser requests blocked', remoteWrites: 0 };
    fs.writeFileSync(path.join(outputDir, 'editor-browser-report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
    if (browser) await browser.close();
    app.kill();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });

