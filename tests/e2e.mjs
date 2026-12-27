// End to end through the real pages. The receiver shows its connect code, the
// sender scans it through a simulated camera and shows the pattern, and the
// receiver films that and saves the files. --lock uses a passphrase instead.
//
// node tests/e2e.mjs [--camera phone|poor|webcam] [--speed 0..4] [--bytes n]
//                    [--secs n] [--fps n] [--lock] [--shots dir]
//                    [--site url] [--offline] [--jpeg quality] [--grab bitmap|canvas] [--view phone] [--stranger]
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { film, filmCode, media, publish, ready, record, serve } from './scan.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const has = (n) => process.argv.includes(`--${n}`);
const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lightdrop-'));
const shots = arg('shots', '');
const offline = process.argv.includes('--offline');
if (offline && !arg('site', '')) publish(`${dir}/web`);
const host = serve(offline ? `${dir}/web` : path.resolve(import.meta.dirname, '../web'));
const site = arg('site', host.url);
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

const movie = `${dir}/film.${has('jpeg') ? 'mjpeg' : 'y4m'}`;
fs.writeFileSync(movie, '');
const theirs = await chromium.launch({ args: media(movie) });
const receiver = await theirs.newPage({ viewport: arg('view') === 'phone' ? { width: 390, height: 844 } : { width: 1280, height: 720 }, acceptDownloads: true });
watch(receiver, 'receiver');
await receiver.addInitScript(record);
// Stand-ins for browsers that lack the faster ways to read a camera.
const grab = arg('grab', '');
if (grab) await receiver.addInitScript((g) => {
  delete window.VideoFrame;
  if (g === 'canvas') window.createImageBitmap = () => Promise.reject(new Error('not here'));
}, grab);
fs.writeFileSync(`${dir}/code.y4m`, '');
const browser = await chromium.launch({ args: media(phrase ? '' : `${dir}/code.y4m`) });
let page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
watch(page, 'sender');
if (offline) {
  // Both have opened the page once. From here on there is no connection.
  for (const p of [receiver, page]) { await p.goto(site); await ready(p); }
  host.dead = true;
  if (arg('site', '')) for (const p of [receiver, page]) await p.context().setOffline(true);
  for (const p of [receiver, page]) await p.goto('about:blank');
}
await receiver.goto(`${site}#receive`);
if (!phrase) await filmCode(receiver, `${dir}/code.y4m`, arg('camera', 'phone'));
if (shots) await receiver.screenshot({ path: `${shots}/join.png`, fullPage: true });
// A stranger has the same page and films the same pattern, with its own key.
if (has('stranger')) { await receiver.reload(); await receiver.waitForFunction(() => window.rec.length); }

await page.addInitScript(record);
await page.goto(`${site}#send`);
await page.setInputFiles('#pick', files.map((f) => ({ ...f, mimeType: '' })));
await page.locator('#speeds input').nth(+arg('speed', 2)).check({ force: true });
if (phrase) {
  await page.locator('#send-guard input').nth(1).check({ force: true });
  await page.fill('#send-phrase', phrase);
} else {
  if (shots) await page.screenshot({ path: `${shots}/send-new.png`, fullPage: true });
  const t = Date.now();
  await page.click('#send-start');
  await page.waitForFunction(() => /Connected/.test(document.querySelector('#send-guard-note').textContent), null, { timeout: 20000 });
  console.log(`connected in ${((Date.now() - t) / 1000).toFixed(1)} s`);
}
if (shots) await page.screenshot({ path: `${shots}/send.png`, fullPage: true });
await page.evaluate(() => { window.rec.length = 0; });
await page.click('#send-start');
await page.waitForFunction(() => window.rec.length > 1);
await page.waitForTimeout(+arg('secs', 4) * 1000);
if (shots) await page.screenshot({ path: `${shots}/show.png` });
const shown = await page.textContent('#show-check');
process.stdout.write(await film(page, `${dir}/film.y4m`, arg('camera', 'phone'), arg('fps', '30')));
await browser.close();

if (has('jpeg')) {
  // Most USB and laptop webcams send JPEG pictures.
  execFileSync('ffmpeg', ['-v', 'error', '-i', `${dir}/film.y4m`, '-q:v', arg('jpeg'), '-pix_fmt', 'yuvj420p', '-f', 'mjpeg', movie]);
}
page = receiver;
let code = 0;
try {
  const t = Date.now();
  await page.click('#join-start');
  if (shots) { await page.waitForFunction(() => +document.querySelector('#map').getAttribute('aria-valuenow') > 25, null, { timeout: 40000 }); await page.screenshot({ path: `${shots}/look.png` }); }
  await page.waitForSelector('#done:not([hidden])', { timeout: 50000 });
  if (has('stranger')) {
    await page.waitForSelector('#redo:not([hidden])');
    console.log(await page.textContent('#done-title'), '|', await page.isVisible('#result') ? 'OPENED IT' : 'cannot open it');
    if (shots) await page.screenshot({ path: `${shots}/stranger.png` });
    throw Object.assign(new Error('stranger'), { fine: !await page.isVisible('#result') });
  }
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
  const secure = await page.textContent('#secure');
  console.log(secure);
  if (!phrase && !secure.includes(shown.replace('Check number ', ''))) { console.log(`DIFFERENT check number, sender shows ${shown}`); code = 1; }
  const rows = page.locator('#got .btn');
  for (let i = 0; i < files.length; i++) {
    const [d] = await Promise.all([page.waitForEvent('download'), rows.nth(i).click()]);
    const same = sha(fs.readFileSync(await d.path())) === sha(files[i].buffer) && d.suggestedFilename() === files[i].name;
    console.log(same ? 'same ' : 'DIFFERENT', d.suggestedFilename());
    if (!same) code = 1;
  }
} catch (e) {
  code = e.fine ? 0 : 1;
  if (code) console.log('FAILED', e.message.split('\n')[0]);
  if (code) console.log(await page.evaluate(() => document.querySelector('#look').innerText));
  if (code && shots) await page.screenshot({ path: `${shots}/fail.png` });
}
await theirs.close();
host.stop();
fs.rmSync(dir, { recursive: true });
if (offline) console.log('asked of the network:', host.asked.filter((f) => f !== '/sw.js').join(' ') || 'nothing');
process.exit(code);
