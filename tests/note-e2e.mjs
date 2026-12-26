// Vibration and sound through the real pages: records what the sender does, plays
// it through a simulated motor or room into a second browser's microphone, and
// checks what arrives.
//
// node tests/note-e2e.mjs [--link sound|vibration] [--room room] [--motor modern]
//                         [--rate 0|1|2] [--text "..."] [--file] [--lock]
//                         [--spare seconds] [--site url] [--shots dir]
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { MOTORS, hear } from './motor.mjs';
import { ROOMS, play } from './room.mjs';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const root = path.resolve(import.meta.dirname, '../web');
const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lightdrop-'));
const shots = arg('shots', '');
const link = arg('link', 'sound');
const locked = process.argv.includes('--lock');
const spare = +arg('spare', 14);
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
  window.sounds = [];
  const real = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (at) {
    window.sounds.push({ at, rate: this.buffer.sampleRate, data: this.buffer.getChannelData(0).slice() });
    window.now = () => this.context.currentTime;
    real.call(this, at);
  };
});
await page.goto(`${site}#${link}`);
if (shots) await page.screenshot({ path: `${shots}/${link}-home.png` });
await page.tap('#go-send');
if (asFile) await page.setInputFiles('#out-pick', { name: 'key.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
else await page.fill('#out-text', text);
await page.locator('#out-rates input').nth(+arg('rate', 2)).check({ force: true });
let phrase = '';
if (locked) { await page.check('#out-lock'); phrase = await page.inputValue('#out-phrase'); }
await page.waitForSelector('#out-start:not([disabled])');
if (shots) await page.screenshot({ path: `${shots}/${link}-send.png` });
await page.tap('#out-start');
await page.waitForTimeout(3000);
if (shots) await page.screenshot({ path: `${shots}/${link}-sending.png` });
await page.waitForFunction(() => /once/.test(document.querySelector('#out-state').textContent), null, { timeout: 70000 });
// Spare parts, as when the sender is left running.
await page.waitForTimeout(spare * 1000);
const calls = await page.evaluate(() => window.calls);
// The page keeps a few seconds of sound ready. Keep what had started by now.
const sounds = await page.evaluate(() => window.sounds.filter((s) => s.at < window.now())
  .map((s) => ({ at: s.at, rate: s.rate, data: btoa(Array.from(new Uint8Array(s.data.buffer), (b) => String.fromCharCode(b)).join('')) })));
await page.tap('#out-stop');
const after = await page.evaluate(() => new Promise((r) => {
  const n = window.calls.length + window.sounds.length;
  setTimeout(() => r(window.calls.length + window.sounds.length - n), 600);
}));
if (after) console.log('FAILED: kept going after Stop');
await browser.close();

let sr = 48000;
let pcm;
if (link === 'sound') {
  sr = sounds[0].rate;
  const parts = sounds.map((s) => { const b = Buffer.from(s.data, 'base64'); return [Math.round((s.at - sounds[0].at) * sr), new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))]; });
  const x = new Float32Array(Math.max(...parts.map(([at, d]) => at + d.length)));
  for (const [at, d] of parts) x.set(d, at);
  pcm = play(x, ROOMS[arg('room', 'room')], sr, 2);
  const top = pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  pcm = pcm.map((v) => v * 0.8 / top);
} else {
  pcm = hear(calls.map(([t, ms]) => [t - calls[0][0] + 500, ms]), MOTORS[arg('motor', 'modern')], sr, 2);
}
const wav = Buffer.alloc(44 + pcm.length * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + pcm.length * 2, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(sr, 24);
wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(pcm.length * 2, 40);
pcm.forEach((v, i) => wav.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2));
fs.writeFileSync(`${dir}/buzz.wav`, wav);
console.log(`${link}: ${calls.length || sounds.length} pulses or parts, ${(pcm.length / sr).toFixed(1)} s of sound`);

browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${dir}/buzz.wav`] });
page = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
watch(page, 'receiver');
let ok = after === 0;
try {
  await page.goto(`${site}#${link}-receive`);
  const t = Date.now();
  await page.click('#in-start');
  if (shots) { await page.waitForFunction(() => /of/.test(document.querySelector('#in-parts').textContent), null, { timeout: 40000 }); await page.screenshot({ path: `${shots}/${link}-listen.png` }); }
  if (locked) {
    await page.waitForSelector('#in-unlock:not([hidden])', { timeout: 60000 });
    await page.fill('#in-key', 'not the passphrase');
    await page.click('#in-open');
    await page.waitForSelector('#in-key-fault:not([hidden])');
    if (shots) await page.screenshot({ path: `${shots}/${link}-unlock.png` });
    await page.fill('#in-key', phrase);
    await page.click('#in-open');
  }
  await page.waitForSelector('#in-done:not([hidden])', { timeout: 60000 });
  if (shots) await page.screenshot({ path: `${shots}/${link}-done.png` });
  let got;
  if (asFile) {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('#in-take')]);
    got = d.suggestedFilename() === 'key.txt' && fs.readFileSync(await d.path(), 'utf8');
  } else got = await page.inputValue('#in-text');
  ok &&= got === text;
  console.log(`${got === text ? 'same' : 'DIFFERENT'} after ${((Date.now() - t) / 1000).toFixed(0)} s:`, JSON.stringify(got));
} catch (e) {
  ok = false;
  console.log('FAILED', e.message.split('\n')[0], await page.evaluate(() => document.querySelector('#in').innerText + document.querySelector('#in-level').ariaValueNow));
  if (shots) await page.screenshot({ path: `${shots}/${link}-fail.png` });
}
await browser.close();
server.close();
fs.rmSync(dir, { recursive: true });
process.exit(ok ? 0 : 1);
