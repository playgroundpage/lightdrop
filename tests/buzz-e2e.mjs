// The vibration mode through the real pages: records the sender's vibrate()
// calls, plays them through a simulated motor into a second browser's
// microphone, and checks the text that arrives.
//
// node tests/buzz-e2e.mjs [--motor modern] [--rate 0|1|2] [--text "..."] [--file]
//                         [--site url] [--shots dir]
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { MOTORS, hear } from './motor.mjs';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const root = path.resolve(import.meta.dirname, '../web');
const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lightdrop-'));
const shots = arg('shots', '');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = createServer((q, r) => {
  const f = path.join(root, q.url.split('?')[0].replace(/\/$/, '/index.html'));
  if (!fs.existsSync(f)) return r.writeHead(404).end();
  r.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' }).end(fs.readFileSync(f));
}).listen(0);
const site = arg('site', `http://localhost:${server.address().port}/`);
const watch = (page, who) => {
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(`${who} ${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => console.log(`${who} threw: ${e.message}`));
};
const text = arg('text', 'k7mq-4xtd-9wpr');
const asFile = process.argv.includes('--file');

let browser = await chromium.launch();
let page = await browser.newPage({ ...devices['Pixel 7'] });
watch(page, 'sender');
await page.addInitScript(() => {
  window.calls = [];
  navigator.vibrate = (ms) => { window.calls.push([performance.now(), ms]); return true; };
});
await page.goto(`${site}#vibration`);
if (shots) await page.screenshot({ path: `${shots}/v-home.png` });
await page.tap('#go-send');
if (asFile) await page.setInputFiles('#buzz-pick', { name: 'key.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
else await page.fill('#buzz-text', text);
await page.locator('#buzz-rates input').nth(+arg('rate', 2)).check({ force: true });
await page.waitForSelector('#buzz-start:not([disabled])');
if (shots) await page.screenshot({ path: `${shots}/v-send.png` });
await page.tap('#buzz-start');
await page.waitForTimeout(3000);
if (shots) await page.screenshot({ path: `${shots}/v-sending.png` });
await page.waitForFunction(() => /once/.test(document.querySelector('#buzz-state').textContent), null, { timeout: 70000 });
// Spare parts, as when the sender is left running.
await page.waitForTimeout(14000);
const calls = await page.evaluate(() => window.calls);
await page.tap('#buzz-stop');
const after = await page.evaluate(() => new Promise((r) => { const n = window.calls.length; setTimeout(() => r(window.calls.length - n), 600); }));
if (after) console.log('FAILED: kept vibrating after Stop');
await browser.close();

const sr = 48000;
const pcm = hear(calls.map(([t, ms]) => [t - calls[0][0] + 500, ms]), MOTORS[arg('motor', 'modern')], sr, 2);
const wav = Buffer.alloc(44 + pcm.length * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + pcm.length * 2, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(sr, 24);
wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(pcm.length * 2, 40);
pcm.forEach((v, i) => wav.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2));
fs.writeFileSync(`${dir}/buzz.wav`, wav);
console.log(`${calls.length} pulses, ${(pcm.length / sr).toFixed(1)} s of sound`);

browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${dir}/buzz.wav`] });
page = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
watch(page, 'receiver');
let ok = after === 0;
try {
  await page.goto(`${site}#vibration-receive`);
  const t = Date.now();
  await page.click('#feel-start');
  if (shots) { await page.waitForFunction(() => /of/.test(document.querySelector('#feel-parts').textContent), null, { timeout: 40000 }); await page.screenshot({ path: `${shots}/v-listen.png` }); }
  await page.waitForSelector('#feel-done:not([hidden])', { timeout: 60000 });
  if (shots) await page.screenshot({ path: `${shots}/v-done.png` });
  let got;
  if (asFile) {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('#feel-take')]);
    got = d.suggestedFilename() === 'key.txt' && fs.readFileSync(await d.path(), 'utf8');
  } else got = await page.inputValue('#feel-text');
  ok &&= got === text;
  console.log(`${got === text ? 'same' : 'DIFFERENT'} after ${((Date.now() - t) / 1000).toFixed(0)} s:`, JSON.stringify(got));
} catch (e) {
  ok = false;
  console.log('FAILED', e.message.split('\n')[0], await page.evaluate(() => document.querySelector('#feel').innerText + document.querySelector('#feel-level').ariaValueNow));
  if (shots) await page.screenshot({ path: `${shots}/v-fail.png` });
}
await browser.close();
server.close();
fs.rmSync(dir, { recursive: true });
process.exit(ok ? 0 : 1);
