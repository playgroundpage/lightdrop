// Drawing the pattern, and the small one that carries a connect code.
import { packCode } from './container.js';
import { myKey } from './connect.js';

export const QUIET = 3; // light border around the pattern, in cells

/** Draws a frame of one pixel per cell to fill `canvas`. */
export function paint(canvas, tile, { w, h }) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const cx = canvas.width / (w + 2 * QUIET);
  const cy = canvas.height / (h + 2 * QUIET);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tile, QUIET * cx, QUIET * cy, w * cx, h * cy);
}

/** Puts a frame from the worker into `tile`. */
export function load(tile, { px, w, h }) {
  if (tile.width !== w || tile.height !== h) { tile.width = w; tile.height = h; }
  tile.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
}

const HOLD = 300; // milliseconds each frame of the code stays
// The corners take up too much of a single tile to leave it readable.
const MODE = { nx: 2, ny: 2, planes: 2, gen: 1 };
let showing = null;

/** Shows this device's connect code until hideCode. */
export async function showCode(canvas) {
  hideCode();
  const me = showing = { queue: [] };
  const { data, meta } = await packCode(await myKey());
  if (showing !== me) return;
  const cells = MODE.nx * 45 + 5 + 2 * QUIET;
  canvas.width = canvas.height = cells * Math.max(3, Math.round(320 * (devicePixelRatio || 1) / cells));
  const tile = document.createElement('canvas');
  me.worker = new Worker(new URL('./tx-worker.js', import.meta.url), { type: 'module' });
  const next = () => {
    const f = me.queue.shift();
    if (!f) return;
    load(tile, f);
    paint(canvas, tile, f);
    me.worker.postMessage({ type: 'used', gen: MODE.gen });
  };
  me.worker.onmessage = ({ data: m }) => {
    if (m.type !== 'frame') return;
    me.queue.push(m);
    if (!me.tick) { me.tick = setInterval(next, HOLD); next(); }
  };
  me.worker.postMessage({ type: 'start', data, meta, mode: MODE }, [data.buffer]);
}

export function hideCode() {
  clearInterval(showing?.tick);
  showing?.worker?.terminate();
  showing = null;
}
