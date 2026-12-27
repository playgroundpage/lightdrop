// Shared by the page tests: records the patterns a page draws and films them with
// the simulated camera, for another browser to use as its webcam.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const sim = path.resolve(import.meta.dirname, '../target/release/lightdrop-sim');

/** For addInitScript: keeps every pattern the page draws in window.rec. */
export function record() {
  window.rec = [];
  const put = CanvasRenderingContext2D.prototype.putImageData;
  CanvasRenderingContext2D.prototype.putImageData = function (img, ...r) {
    const n = img.width * img.height;
    if (img.height > 1) { // not the bar of received parts
      const c = new Uint8Array(n);
      for (let i = 0; i < n; i++) c[i] = (img.data[i * 4] >> 7) | (img.data[i * 4 + 1] >> 7 << 1) | (img.data[i * 4 + 2] >> 7 << 2);
      window.rec.push([performance.now(), img.width, img.height, c]);
    }
    return put.call(this, img, ...r);
  };
}

/** Films what the page has drawn so far. */
export async function film(page, file, camera = 'phone', fps = '30') {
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
  fs.writeFileSync(`${file}.rec`, Buffer.from(b64, 'base64'));
  const said = execFileSync(sim, ['film', camera, fps, '10', '25', `${file}.rec`, file]).toString();
  fs.rmSync(`${file}.rec`);
  return said;
}

/** Browser switches that make a film the camera and a recording the microphone. */
export const media = (video, audio) => ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  ...(video ? [`--use-file-for-fake-video-capture=${video}`] : []), ...(audio ? [`--use-file-for-fake-audio-capture=${audio}`] : [])];

/** Films the receiving page's connect code. */
export async function filmCode(page, file, camera) {
  await page.waitForFunction(() => window.rec.length > 8, null, { timeout: 20000 });
  await film(page, file, camera);
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

/** Copies the site and stamps it, as publishing does. */
export function publish(to) {
  const root = path.resolve(import.meta.dirname, '..');
  fs.cpSync(path.join(root, 'web'), to, { recursive: true });
  return execFileSync('node', [path.join(root, 'tools/stamp.mjs'), to]).toString().trim();
}

/** Serves a folder. Set `dead` and it takes requests but never answers, the worst
    sort of bad connection; `asked` lists what it was asked for meanwhile. */
export function serve(root) {
  const me = { root, dead: false, asked: [] };
  me.server = createServer((q, r) => {
    const name = q.url.split('?')[0];
    if (me.dead) return me.asked.push(name);
    const f = path.join(me.root, name.replace(/\/$/, '/index.html'));
    if (!fs.existsSync(f)) return r.writeHead(404).end();
    r.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' }).end(fs.readFileSync(f));
  }).listen(0);
  me.url = `http://localhost:${me.server.address().port}/`;
  me.stop = () => { me.server.closeAllConnections(); me.server.close(); };
  return me;
}

export const ready = (page) => page.waitForFunction(() => document.querySelector('#saved').textContent === 'Ready offline', null, { timeout: 30000 });
