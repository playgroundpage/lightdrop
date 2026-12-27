// Light, sound and vibration through the real pages. The sender first scans the
// receiver's connect code, or uses a passphrase with --lock. Then records what it does,
// plays it through a simulated camera, room or motor into a second browser, and
// checks what arrives.
//
// node tests/note-e2e.mjs [--link light|sound|vibration] [--scene desk] [--room room] [--motor modern]
//                         [--rate 0|1|2] [--text "..."] [--file] [--lock] [--silent]
//                         [--spare seconds] [--site url] [--offline] [--shots dir]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { MOTORS, hear } from './motor.mjs';
import { H, SCENES, W, film } from './camera.mjs';
import { LOUD, ROOMS, play } from './room.mjs';
import { filmCode, media, publish, ready, record, serve } from './scan.mjs';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lightdrop-'));
const shots = arg('shots', '');
const link = arg('link', 'sound');
const locked = process.argv.includes('--lock');
const silent = process.argv.includes('--silent');
const spare = +arg('spare', 14);
const offline = process.argv.includes('--offline');
if (offline && !arg('site', '')) publish(`${dir}/web`);
const host = serve(offline ? `${dir}/web` : path.resolve(import.meta.dirname, '../web'));
const site = arg('site', host.url);
const watch = (page, who) => {
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(`${who} ${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => console.log(`${who} threw: ${e.message}`));
};
const text = arg('text', 'k7mq-4xtd-9wpr');
const asFile = process.argv.includes('--file');

const wavFile = `${dir}/buzz.wav`;
const lightFile = `${dir}/light.y4m`;
fs.writeFileSync(wavFile, '');
fs.writeFileSync(lightFile, '');
const theirs = await chromium.launch({ args: media(link === 'light' ? lightFile : '', wavFile) });
const receiver = await theirs.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
watch(receiver, 'receiver');
await receiver.addInitScript(record);
fs.writeFileSync(`${dir}/code.y4m`, '');
const browser = await chromium.launch({ args: media(locked ? '' : `${dir}/code.y4m`) });
let page = await browser.newPage({ ...devices['Pixel 7'] });
watch(page, 'sender');
if (offline) {
  // Both have opened the page once. From here on there is no connection.
  for (const p of [receiver, page]) { await p.goto(site); await ready(p); }
  host.dead = true;
  if (arg('site', '')) for (const p of [receiver, page]) await p.context().setOffline(true);
  for (const p of [receiver, page]) await p.goto('about:blank');
}
await receiver.goto(`${site}#${link}-receive`);
if (!locked) await filmCode(receiver, `${dir}/code.y4m`);
if (shots) await receiver.screenshot({ path: `${shots}/${link}-join.png`, fullPage: true });

await page.addInitScript(() => {
  window.calls = [];
  navigator.vibrate = (ms) => { window.calls.push([performance.now(), ms]); return true; };
  // A flashlight for a browser without one, and a record of the colours shown.
  window.lights = [];
  const track = { getCapabilities: () => ({ torch: true }), getSettings: () => ({}), stop() { window.lights.push([performance.now(), 0, 0, 0]); },
    applyConstraints: (c) => new Promise((r) => { setTimeout(() => { const v = c.advanced[0].torch ? 255 : 0; window.lights.push([performance.now(), v, v, v]); r(); }, 20 + 25 * Math.random()); }) };
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (what) => (!window.torch ? real(what) : { getTracks: () => [track], getVideoTracks: () => [track] });
  addEventListener('DOMContentLoaded', () => {
    const face = document.getElementById('glow-face');
    new MutationObserver(() => window.lights.push([performance.now(), ...face.style.backgroundColor.match(/\d+/g).map(Number)])).observe(face, { attributes: true });
  });
  window.sounds = [];
  const begin = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (at) {
    window.sounds.push({ at, loop: this.loop, rate: this.buffer.sampleRate, data: this.buffer.getChannelData(0).slice() });
    window.now = () => this.context.currentTime;
    begin.call(this, at);
  };
});
await page.goto(`${site}#${link}`);
if (shots) await page.screenshot({ path: `${shots}/${link}-home.png` });
await page.tap('#go-send');
if (asFile) await page.setInputFiles('#out-pick', { name: 'key.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
else await page.fill('#out-text', text);
if (silent) await page.locator('#out-kinds input').nth(1).check({ force: true });
await page.locator('#out-rates input').nth(+arg('rate', 2)).check({ force: true });
let phrase = '';
if (locked) {
  await page.locator('#out-guard input').nth(1).check({ force: true });
  phrase = await page.inputValue('#out-phrase');
}
await page.waitForSelector('#out-start:not([disabled])');
if (!locked) {
  await page.tap('#out-start');
  if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: `${shots}/${link}-scan.png` }); }
  await page.waitForFunction(() => /Connected/.test(document.querySelector('#out-guard-note').textContent), null, { timeout: 20000 });
}
await page.evaluate(() => { window.torch = true; });
if (shots) await page.screenshot({ path: `${shots}/${link}-send.png` });
await page.tap('#out-start');
await page.waitForTimeout(3000);
if (shots) await page.screenshot({ path: `${shots}/${link}-sending.png` });
await page.waitForFunction(() => /once/.test(document.querySelector('#out-state').textContent), null, { timeout: 90000 });
// Spare parts, as when the sender is left running.
await page.waitForTimeout(spare * 1000);
const shown = await page.textContent('#out-check');
const calls = await page.evaluate(() => window.calls);
// The page keeps a few seconds of sound ready. Keep what had started by now.
const sounds = await page.evaluate(() => window.sounds.filter((s) => s.at < window.now())
  .map((s) => ({ at: s.at, rate: s.rate, loop: s.loop, data: btoa(Array.from(new Uint8Array(s.data.buffer), (b) => String.fromCharCode(b)).join('')) })));
const lights = await page.evaluate(() => window.lights);
await page.tap(await page.isVisible('#glow-stop') ? '#glow-stop' : '#out-stop');
const after = await page.evaluate(() => new Promise((r) => {
  const n = () => window.calls.length + window.sounds.length + window.lights.length;
  const was = n();
  setTimeout(() => r(n() - was), 600);
}));
if (after) console.log('FAILED: kept going after Stop');
await browser.close();

let sr = 48000;
let pcm = new Float32Array(sr);
if (link === 'light') {
  const linear = (c) => c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  const seen = lights.map(([t, ...c]) => [(t - lights[0][0]) / 1000 + 1, linear(c)]);
  let at = 0;
  const light = (t) => {
    while (at < seen.length - 1 && seen[at + 1][0] <= t) at++;
    while (at > 0 && seen[at][0] > t) at--;
    return seen[at][1];
  };
  const m = SCENES[arg('scene', 'desk')];
  const out = fs.openSync(lightFile, 'w');
  fs.writeSync(out, `YUV4MPEG2 W${W} H${H} F${m.fps}:1 Ip A1:1 C420jpeg\n`);
  film(light, seen.at(-1)[0] + 0.5, m, 4, (t, px) => {
    const y = Buffer.alloc(W * H);
    const cb = Buffer.alloc(W * H / 4);
    const cr = Buffer.alloc(W * H / 4);
    for (let i = 0; i < W * H; i++) y[i] = 0.299 * px[4 * i] + 0.587 * px[4 * i + 1] + 0.114 * px[4 * i + 2];
    for (let r = 0; r < H / 2; r++) for (let c = 0; c < W / 2; c++) {
      const s = [0, 1, 2].map((k) => (px[4 * (2 * r * W + 2 * c) + k] + px[4 * (2 * r * W + 2 * c + 1) + k] + px[4 * ((2 * r + 1) * W + 2 * c) + k] + px[4 * ((2 * r + 1) * W + 2 * c + 1) + k]) / 4);
      cb[r * W / 2 + c] = 128 - 0.169 * s[0] - 0.331 * s[1] + 0.5 * s[2];
      cr[r * W / 2 + c] = 128 + 0.5 * s[0] - 0.419 * s[1] - 0.081 * s[2];
    }
    fs.writeSync(out, Buffer.concat([Buffer.from('FRAME\n'), y, cb, cr]));
  }, 0);
  fs.closeSync(out);
} else if (link === 'sound') {
  sr = sounds[0].rate;
  const parts = sounds.map((s) => { const b = Buffer.from(s.data, 'base64'); return [Math.round((s.at - sounds[0].at) * sr), new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))]; });
  const x = new Float32Array(Math.max(...parts.map(([at, d]) => at + d.length)));
  // Sounds ring over each other, and the tune repeats until Stop.
  parts.forEach(([at, d], n) => {
    const s = sounds[n];
    const end = s.loop ? x.length - at : d.length;
    for (let i = 0; i < end; i++) x[at + i] += d[i % d.length];
  });
  pcm = play(x, (silent ? ROOMS : LOUD)[arg('room', 'room')], sr, 2);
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
fs.writeFileSync(wavFile, wav);
console.log(`${link}: ${{ light: lights, sound: sounds, vibration: calls }[link].length} changes, pulses or parts`);

page = receiver;
let ok = after === 0;
try {
  const t = Date.now();
  await page.click('#in-start');
  if (shots && link === 'light') { await page.waitForTimeout(9000); await page.screenshot({ path: `${shots}/light-looking.png` }); }
  if (shots) { await page.waitForFunction(() => /of/.test(document.querySelector('#in-parts').textContent), null, { timeout: 150_000 }); await page.screenshot({ path: `${shots}/${link}-listen.png` }); }
  if (locked) {
    await page.waitForSelector('#in-unlock:not([hidden])', { timeout: 150_000 });
    await page.fill('#in-key', 'not the passphrase');
    await page.click('#in-open');
    await page.waitForSelector('#in-key-fault:not([hidden])');
    if (shots) await page.screenshot({ path: `${shots}/${link}-unlock.png` });
    await page.fill('#in-key', phrase);
    await page.click('#in-open');
  }
  await page.waitForSelector('#in-done:not([hidden])', { timeout: 150_000 });
  if (shots) await page.screenshot({ path: `${shots}/${link}-done.png` });
  let got;
  if (asFile) {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('#in-take')]);
    got = d.suggestedFilename() === 'key.txt' && fs.readFileSync(await d.path(), 'utf8');
  } else got = await page.inputValue('#in-text');
  const proof = await page.textContent('#in-proof');
  if (!locked && !proof.includes(shown.replace('Check number ', ''))) { ok = false; console.log(`DIFFERENT check number: ${shown}, ${proof}`); }
  ok &&= got === text;
  console.log(`${got === text ? 'same' : 'DIFFERENT'} after ${((Date.now() - t) / 1000).toFixed(0)} s:`, JSON.stringify(got));
} catch (e) {
  ok = false;
  console.log('FAILED', e.message.split('\n')[0], await page.evaluate(() => document.querySelector('#in').innerText + document.querySelector('#in-level').ariaValueNow));
  if (shots) await page.screenshot({ path: `${shots}/${link}-fail.png` });
}
await theirs.close();
host.stop();
fs.rmSync(dir, { recursive: true });
if (offline) console.log('asked of the network:', host.asked.filter((f) => f !== '/sw.js').join(' ') || 'nothing');
process.exit(ok ? 0 : 1);
