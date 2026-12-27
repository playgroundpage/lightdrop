// The saved copy of the app: opens on a dead network, updates as a whole, and
// never changes under a page in use.
// node tests/offline.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { publish, ready, serve } from './scan.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lightdrop-'));
const one = publish(`${dir}/one`);
const two = `${dir}/two`;
publish(two);
fs.appendFileSync(`${two}/ui.js`, '\n// newer\n');
const host = serve(`${dir}/one`);
const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', (e) => { console.log('threw', e.message); process.exitCode = 1; });
const version = () => page.evaluate(() => document.querySelector('.offline').textContent.match(/version (\w+)/)[1]);
const wait = (ms) => page.waitForTimeout(ms);
const check = () => page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update().catch(() => {}); });
const held = () => page.evaluate(async () => (await caches.keys()).length);

await page.goto(host.url);
await ready(page);
assert.equal(await version(), one);

// A network that never answers does not slow it down.
host.dead = true;
for (const at of ['', '#sound-receive', '?from=home#send', 'index.html']) {
  await page.goto('about:blank');
  const t = Date.now();
  await page.goto(host.url + at);
  await page.waitForFunction(() => [...document.querySelectorAll('main h1')].some((h) => h.offsetParent && h.textContent));
  assert.ok(Date.now() - t < 2000, `${at} took ${Date.now() - t} ms`);
}
assert.deepEqual(host.asked.filter((f) => f !== '/sw.js'), []);
console.log('dead network: opens every page, asks for nothing');

// Half a publish: new sw.js, old and new files mixed. It must not be kept.
host.dead = false;
host.server.closeAllConnections();
fs.cpSync(two, `${dir}/half`, { recursive: true });
host.root = `${dir}/half`; // its stamp does not match the changed ui.js
fs.writeFileSync(`${dir}/half/sw.js`, fs.readFileSync(`${dir}/half/sw.js`, 'utf8').replace(/VERSION = '\w+'/, "VERSION = '00000000'"));
await page.goto(host.url);
await check(); await wait(1500);
assert.equal(await held(), 1);
await page.reload(); await ready(page);
assert.equal(await version(), one);
console.log('half a publish: ignored');

// A page in use keeps its version, and so does the next one until it is opened.
const { execFileSync } = await import('node:child_process');
const next = execFileSync('node', [path.resolve(import.meta.dirname, '../tools/stamp.mjs'), two]).toString().trim();
assert.notEqual(next, one);
await page.goto('about:blank');
await page.goto(`${host.url}#receive`);
await wait(500);
await page.evaluate(() => { window.mine = true; });
host.root = two;
await check(); await wait(1500);
assert.equal(await page.evaluate(() => window.mine), true);
assert.equal(await held(), 2);
await page.goto(`${host.url}#`); await wait(800);
assert.equal(await page.evaluate(() => window.mine), true);
assert.ok(!(await page.evaluate(() => fetch('ui.js').then((r) => r.text()))).includes('// newer'));
console.log('page in use: untouched');

// Opened afresh, it moves to the new version, all of it.
await page.goto('about:blank');
await page.goto(host.url);
for (let i = 0; i < 20 && await held() > 1; i++) await wait(200);
await wait(500); await ready(page);
assert.equal(await version(), next);
assert.ok((await page.evaluate(() => fetch('ui.js').then((r) => r.text()))).includes('// newer'));
console.log('opened again: new version');

await browser.close();
host.stop();
fs.rmSync(dir, { recursive: true });
