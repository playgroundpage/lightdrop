// End to end through the real pages: records the patterns the sender draws,
// films them with the simulated camera, feeds the film to a second browser as
// its webcam, and compares the files it saves.
//
// node tests/e2e.mjs [--camera phone|poor|webcam] [--speed 0..4] [--bytes n]
//                    [--secs n] [--fps n] [--lock] [--shots dir]
//                    [--site url] [--jpeg quality] [--grab bitmap|canvas] [--view phone]
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const has = (n) => process.argv.includes(`--${n}`);
const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lightdrop-'));
const shots = arg('shots', '');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = createServer((q, r) => {
  const f = path.join(root, 'web', q.url.split('?')[0].replace(/\/$/, '/index.html'));
  if (!fs.existsSync(f)) return r.writeHead(404).end();
  r.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' }).end(fs.readFileSync(f));
}).listen(0);
const site = arg('site', `http://localhost:${server.address().port}/`);
const watch = (page, who) => {
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(`${who} ${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => console.log(`${who} threw: ${e.message}`));
};

const files = [
  { name: 'photo.bin', buffer: randomBytes(+arg('bytes', 600_000)) },
  { name: 'Quarterly report, final version (3) with a very long name indeed.txt', buffer: Buffer.from('A line of text that compresses well.\n'.repeat(4000)) },
];
const sha = (b) => createHash('sha256').update(b).digest('hex');
const phrase = has('lock') ? 'correct horse battery' : '';

let browser = await chromium.launch();
let page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
watch(page, 'sender');
await page.addInitScript(() => {
  window.rec = [];
  const put = CanvasRenderingContext2D.prototype.putImageData;
  CanvasRenderingContext2D.prototype.putImageData = function (img, ...r) {
    const n = img.width * img.height;
    const c = new Uint8Array(n);
    for (let i = 0; i < n; i++) c[i] = (img.data[i * 4] >> 7) | (img.data[i * 4 + 1] >> 7 << 1) | (img.data[i * 4 + 2] >> 7 << 2);
    window.rec.push([performance.now(), img.width, img.height, c]);
    return put.call(this, img, ...r);
  };
});
await page.goto(`${site}#send`);
await page.setInputFiles('#pick', files.map((f) => ({ ...f, mimeType: '' })));
await page.locator('#speeds input').nth(+arg('speed', 2)).check({ force: true });
if (phrase) { await page.check('#lock'); await page.fill('#phrase', phrase); }
if (shots) await page.screenshot({ path: `${shots}/send.png`, fullPage: true });
await page.click('#start');
await page.waitForFunction(() => window.rec.length > 1);
await page.waitForTimeout(+arg('secs', 4) * 1000);
if (shots) await page.screenshot({ path: `${shots}/show.png` });
const b64 = await page.evaluate(() => {
  const n = window.rec.reduce((a, f) => a + 16 + f[3].length, 0);
  const out = new Uint8Array(n);
  const v = new DataView(out.buffer);
  let at = 0;
  for (const [t, w, h, c] of window.rec) {
    v.setFloat64(at, t, true); v.setUint32(at + 8, w, true); v.setUint32(at + 12, h, true);
    out.set(c, at + 16);
    at += 16 + c.length;
  }
  let s = '';
  for (let i = 0; i < n; i += 32768) s += String.fromCharCode(...out.subarray(i, i + 32768));
  return btoa(s);
});
await browser.close();
fs.writeFileSync(`${dir}/rec.bin`, Buffer.from(b64, 'base64'));

let film = `${dir}/film.y4m`;
process.stdout.write(execFileSync(`${root}/target/release/lightdrop-sim`, ['film', arg('camera', 'phone'), arg('fps', '30'), '10', '25', `${dir}/rec.bin`, film]));

if (has('jpeg')) {
  // Most USB and laptop webcams send JPEG pictures.
  execFileSync('ffmpeg', ['-v', 'error', '-i', film, '-q:v', arg('jpeg'), '-pix_fmt', 'yuvj420p', '-f', 'mjpeg', `${dir}/film.mjpeg`]);
  film = `${dir}/film.mjpeg`;
}
browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`] });
page = await browser.newPage({ viewport: arg('view') === 'phone' ? { width: 390, height: 844 } : { width: 1280, height: 720 }, acceptDownloads: true });
watch(page, 'receiver');
// Stand-ins for browsers that lack the faster ways to read a camera.
const grab = arg('grab', '');
if (grab) await page.addInitScript((g) => {
  delete window.VideoFrame;
  if (g === 'canvas') window.createImageBitmap = () => Promise.reject(new Error('not here'));
}, grab);
let code = 0;
try {
  const t = Date.now();
  await page.goto(`${site}#receive`);
  if (shots) { await page.waitForFunction(() => +document.querySelector('#map').getAttribute('aria-valuenow') > 25, null, { timeout: 40000 }); await page.screenshot({ path: `${shots}/look.png` }); }
  await page.waitForSelector('#done:not([hidden])', { timeout: 50000 });
  if (phrase) {
    if (shots) await page.screenshot({ path: `${shots}/locked.png` });
    await page.fill('#key', 'not the phrase');
    await page.click('#open');
    await page.waitForSelector('#key-fault:not([hidden])');
    await page.fill('#key', phrase);
    await page.click('#open');
  }
  await page.waitForSelector('#result:not([hidden])', { timeout: 10000 });
  if (shots) await page.screenshot({ path: `${shots}/done.png` });
  console.log(`done in ${((Date.now() - t) / 1000).toFixed(1)} s.`, await page.textContent('#took'));
  const rows = page.locator('#got .btn');
  for (let i = 0; i < files.length; i++) {
    const [d] = await Promise.all([page.waitForEvent('download'), rows.nth(i).click()]);
    const same = sha(fs.readFileSync(await d.path())) === sha(files[i].buffer) && d.suggestedFilename() === files[i].name;
    console.log(same ? 'same ' : 'DIFFERENT', d.suggestedFilename());
    if (!same) code = 1;
  }
} catch (e) {
  code = 1;
  console.log('FAILED', e.message.split('\n')[0]);
  console.log(await page.evaluate(() => document.querySelector('#look').innerText));
  if (shots) await page.screenshot({ path: `${shots}/fail.png` });
}
await browser.close();
server.close();
fs.rmSync(dir, { recursive: true });
process.exit(code);
