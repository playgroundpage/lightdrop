import { makePhrase, pack } from './container.js';
import { $, button, fileRows, plural, size, stayAwake, time } from './ui.js';

const SYMBOL = 172; // file bytes per codeword
const QUIET = 3; // light border around the pattern, in cells

// `short` is tiles along the shorter side. More tiles means finer detail.
const SPEEDS = [
  { name: 'Sturdy', short: 2, planes: 2, fps: 12, note: 'Large cells, for a poor camera or a long distance.' },
  { name: 'Steady', short: 3, planes: 2, fps: 15, note: 'For laptop webcams and older phones.' },
  { name: 'Fast', short: 4, planes: 3, fps: 20, note: 'For most phones, held steady.' },
  { name: 'Faster', short: 5, planes: 3, fps: 20, note: 'Needs a sharp camera close to the screen.' },
  { name: 'Limit', short: 6, planes: 3, fps: 30, note: 'Needs a 60 fps camera, filling its view with the pattern.' },
];

let files = [];
let speed = 2;
let run = null;

// ---- Set-up ------------------------------------------------------------------

/** Tiles across and down for a space of this shape. */
function grid(short, w, h) {
  const wide = w >= h;
  // Phones are often read by a webcam, whose view is wide, so upright patterns
  // stay closer to square.
  const ratio = Math.min(Math.max(w, h) / Math.min(w, h), wide ? 1.78 : 1.35);
  const cells = short * 45 + 5 + 2 * QUIET;
  const long = Math.max(short, Math.min(14, Math.floor((cells * ratio - 5 - 2 * QUIET) / 45 + 0.15)));
  return wide ? { nx: long, ny: short } : { nx: short, ny: long };
}

const shownPerSecond = (s, g) => g.nx * g.ny * s.planes * SYMBOL * s.fps;
const total = () => files.reduce((n, f) => n + f.size, 0);

function refresh() {
  $('drop').hidden = files.length > 0;
  $('chosen').hidden = files.length === 0;
  fileRows($('list'), files, (f, i) => button('Remove', `Remove ${f.name}`, () => {
    files.splice(i, 1);
    refresh();
  }));
  $('total-count').textContent = plural(files.length, 'file');
  $('total-size').textContent = size(total());
  estimate();
}

function estimate() {
  const s = SPEEDS[speed];
  const rate = shownPerSecond(s, grid(s.short, innerWidth, innerHeight));
  $('speed-note').textContent = `${s.note} About ${time(total() / rate / 0.92)} for these files, before compression.`;
}

function add(list) {
  files.push(...list);
  $('send-fault').hidden = true;
  refresh();
}

export function initSend() {
  $('speeds').append(...SPEEDS.map((s, i) => {
    const l = document.createElement('label');
    const r = document.createElement('input');
    r.type = 'radio';
    r.name = 'speed';
    r.checked = i === speed;
    r.onchange = () => { speed = i; estimate(); };
    l.append(r, s.name);
    return l;
  }));
  const pick = $('pick');
  $('choose').onclick = $('more').onclick = () => pick.click();
  pick.onchange = () => { add([...pick.files]); pick.value = ''; };

  const accepts = (e) => !$('send').hidden && !run && e.dataTransfer?.types.includes('Files');
  addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    document.body.classList.toggle('over', accepts(e));
  });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('over'); });
  addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('over');
    if (accepts(e)) add(droppedFiles(e.dataTransfer));
  });

  $('lock').onchange = () => {
    $('lock-body').hidden = !$('lock').checked;
    if ($('lock').checked && !$('phrase').value) $('phrase').value = makePhrase();
  };
  $('copy').onclick = async () => {
    await navigator.clipboard.writeText($('phrase').value);
    $('copy').textContent = 'Copied';
    setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500);
  };
  $('start').onclick = start;
  $('stop').onclick = stop;
  $('slower').onclick = () => step(-1);
  $('faster').onclick = () => step(1);
  addEventListener('keydown', (e) => {
    if (!run) return;
    if (e.key === 'Escape') stop();
    if (e.key === 'ArrowLeft') step(-1);
    if (e.key === 'ArrowRight') step(1);
  });
  addEventListener('resize', () => { if (run) fit(); else estimate(); });

  const other = $('other');
  const url = new URL('.', location.href);
  if (url.href === QR_URL) {
    other.hidden = false;
    $('other-url').textContent = url.host + url.pathname.replace(/\/$/, '');
  }
}

/** The address drawn in qr.svg. Set by tools/qr.py. */
const QR_URL = 'https://playgroundpage.github.io/lightdrop/';

/** Leaves out folders, which browsers list as unreadable files. */
function droppedFiles(dt) {
  const items = [...dt.items].filter((i) => i.kind === 'file');
  const isFolder = (i) => i.webkitGetAsEntry?.()?.isDirectory;
  if (items.some(isFolder)) fault('Folders cannot be sent. Zip the folder and add the zip.');
  return items.filter((i) => !isFolder(i)).map((i) => i.getAsFile()).filter(Boolean);
}

function fault(text) {
  $('send-fault').textContent = text;
  $('send-fault').hidden = false;
}

// ---- Showing ------------------------------------------------------------------

async function start() {
  const phrase = $('lock').checked ? $('phrase').value.trim() : '';
  $('send-fault').hidden = true;
  if ($('lock').checked && phrase.length < 8) return fault('Use at least 8 characters. A short passphrase can be guessed from a recording.');
  const me = run = { gen: 0, queue: [], sent: 0, total: 0, bytes: 0, tile: document.createElement('canvas') };
  $('show').hidden = false;
  $('show-state').textContent = phrase ? 'Locking' : 'Preparing';
  $('show-note').textContent = '';
  $('show-bar').style.width = '0';
  document.documentElement.requestFullscreen?.().catch(() => {});
  stayAwake(true);
  $('stop').focus();
  try {
    const { data, meta } = await pack(files, phrase);
    if (run !== me) return;
    if (data.length > 255 * 8192 * SYMBOL) throw new Error('That is more than one transfer can hold. Send up to 350 MB at a time.');
    me.bytes = data.length;
    me.worker = new Worker(new URL('./tx-worker.js', import.meta.url), { type: 'module' });
    me.worker.onmessage = ({ data: m }) => {
      if (m.type === 'total') me.total = m.total;
      else if (m.gen === me.gen) me.queue.push(m);
    };
    me.worker.onerror = () => { if (run === me) { stop(); fault('The pattern could not be made. Reload the page and try again.'); } };
    fit(true);
    me.worker.postMessage({ type: 'start', data, meta, mode: me.mode }, [data.buffer]);
    requestAnimationFrame((t) => draw(me, t));
  } catch (e) {
    if (run !== me) return;
    stop();
    fault(e.name === 'NotReadableError' ? 'A file could not be read. It may have moved or changed since you chose it.' : e.message);
  }
}

/** Sizes the pattern to the screen and picks the grid that fills it best. */
function fit(first) {
  const box = $('screen').getBoundingClientRect();
  const dpr = devicePixelRatio || 1;
  const [w, h] = [box.width - 16, box.height - 16];
  const s = SPEEDS[speed];
  const g = grid(s.short, w, h);
  const old = run.mode;
  run.mode = { ...g, planes: s.planes, gen: run.gen };
  if (first || !old || old.nx !== g.nx || old.ny !== g.ny || old.planes !== s.planes) {
    run.mode.gen = ++run.gen;
    run.queue = [];
    if (!first) run.worker?.postMessage({ type: 'mode', mode: run.mode });
  }
  const [cw, ch] = [g.nx * 45 + 5 + 2 * QUIET, g.ny * 45 + 5 + 2 * QUIET];
  let cell = Math.min(w / cw, h / ch) * dpr;
  // Whole pixels per cell look cleanest, unless that would waste much of the
  // screen; then cells differ by one pixel, which the reader does not notice.
  if (Math.floor(cell) / cell > 0.93) cell = Math.floor(cell);
  const code = $('code');
  code.width = Math.round(cw * cell);
  code.height = Math.round(ch * cell);
  code.style.width = `${code.width / dpr}px`;
  code.style.height = `${code.height / dpr}px`;
  run.redraw = true;
  $('speed-now').textContent = s.name;
  $('slower').disabled = speed === 0;
  $('faster').disabled = speed === SPEEDS.length - 1;
  // Snap to device pixels.
  code.style.transform = '';
  const r = code.getBoundingClientRect();
  code.style.transform = `translate(${Math.round(r.left * dpr) / dpr - r.left}px, ${Math.round(r.top * dpr) / dpr - r.top}px)`;
}

function step(d) {
  const to = Math.max(0, Math.min(SPEEDS.length - 1, speed + d));
  if (to === speed || !run) return;
  speed = to;
  $('speeds').querySelectorAll('input')[speed].checked = true;
  fit();
}

function draw(me, now) {
  if (run !== me) return;
  requestAnimationFrame((t) => draw(me, t));
  // Track the display's refresh interval so holds are whole refreshes.
  if (me.last) {
    const d = now - me.last;
    if (d > 3 && d < 40) me.refresh = me.refresh ? me.refresh + (d - me.refresh) * 0.05 : d;
  }
  me.last = now;
  const hold = 1000 / SPEEDS[speed].fps;
  const due = !me.shownAt || now - me.shownAt >= hold - (me.refresh || 16.7) * 0.5;
  const fresh = due && me.queue.length > 0;
  if (!fresh && !(me.redraw && me.current)) return;
  if (fresh) {
    me.current = me.queue.shift();
    me.worker.postMessage({ type: 'used', gen: me.gen });
    me.shownAt = now;
    const { px, w, h } = me.current;
    if (me.tile.width !== w || me.tile.height !== h) { me.tile.width = w; me.tile.height = h; }
    me.tile.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
  }
  me.redraw = false;
  const code = $('code');
  const ctx = code.getContext('2d', { alpha: false });
  const { w, h } = me.current;
  const cx = code.width / (w + 2 * QUIET);
  const cy = code.height / (h + 2 * QUIET);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, code.width, code.height);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(me.tile, QUIET * cx, QUIET * cy, w * cx, h * cy);
  if (fresh) status(me);
}

function status(me) {
  const part = Math.min(1, me.current.sent / Math.max(1, me.total));
  $('show-bar').style.width = `${part * 100}%`;
  const s = SPEEDS[speed];
  const rate = shownPerSecond(s, me.mode);
  if (part < 1) {
    $('show-state').textContent = `Showing ${size(me.bytes)}`;
    $('show-note').textContent = `First pass ${Math.floor(part * 100)}%, ${time((1 - part) * me.bytes / rate)} left`;
  } else {
    $('show-state').textContent = 'Everything shown once';
    $('show-note').textContent = 'Filling gaps. Stop when the other device is done.';
  }
}

function stop() {
  if (!run) return;
  run.worker?.terminate();
  run = null;
  $('show').hidden = true;
  stayAwake(false);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

export const leaveSend = stop;
