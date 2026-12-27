import { WrongDevice, myKey, readCode } from './connect.js';
import { digestHex, matchesDigest, readMeta, unpack, WrongPhrase, zip } from './container.js';
import { hideCode, showCode } from './pattern.js';
import { $, button, download, fileRows, plural, size, stayAwake, time } from './ui.js';

const SYMBOL = 172;
let run = null;
let got = null;
let camera = null; // chosen device id
let scan = null; // who wants a connect code, when that is what the camera is for

export function initReceive() {
  $('join-start').onclick = $('again').onclick = () => { $('done').hidden = true; look(); };
  $('cancel').onclick = cancel;
  $('retry').onclick = () => { close(); look(); };
  $('redo').onclick = enterReceive;
  $('flip').onclick = switchCamera;
  $('unlock').onsubmit = (e) => { e.preventDefault(); unlock(); };
  $('save-all').onclick = async () => {
    if (got.files.length === 1) return save(got.files[0]);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    save(new File([await zip(got.files)], `lightdrop-${stamp}.zip`));
    got.saved = true;
  };
  $('share').onclick = () => navigator.share({ files: got.files }).then(() => { got.saved = true; }, () => {});
  addEventListener('beforeunload', (e) => { if ((run?.have && !scan) || (got && !got.saved)) e.preventDefault(); });
  addEventListener('keydown', (e) => { if (run && e.key === 'Escape') cancel(); });
}

/** Shows this device's connect code, for the sender to scan. */
export function enterReceive() {
  got = null;
  $('done').hidden = true;
  $('join').hidden = false;
  showCode($('join-code'));
}

/** Uses the camera to read another device's connect code. Hands over its key. */
export function scanCode(onfound) {
  leaveReceive();
  scan = onfound;
  look();
}

function cancel() {
  const back = !scan;
  leaveReceive();
  if (back) enterReceive();
}

export function leaveReceive() {
  scan = null;
  hideCode();
  close();
}

// ---- Camera --------------------------------------------------------------------

async function look() {
  got = null;
  hideCode();
  const me = run = { idle: [], workers: [], rates: [], seenAt: performance.now(), clear: null, reads: 0 };
  $('look').hidden = false;
  $('look').classList.remove('failed');
  $('look').classList.toggle('scan', !!scan);
  $('retry').hidden = $('flip').hidden = true;
  $('quad').classList.remove('on');
  $('fig-have').textContent = '0%';
  $('fig-rate').textContent = $('fig-left').textContent = '–';
  $('map').getContext('2d').clearRect(0, 0, 512, 1);
  say('Starting the camera', 'The picture stays on this device.');
  $('cancel').focus();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'NotFoundError');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...(camera ? { deviceId: { exact: camera } } : { facingMode: { ideal: 'environment' } }),
        width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 },
      },
    });
    if (run !== me) return stream.getTracks().forEach((t) => t.stop());
    me.stream = stream;
    const [track] = stream.getVideoTracks();
    track.onended = () => { if (run === me) broken('The camera stopped', 'Another app may be using it.'); };
    if (track.getCapabilities?.().focusMode?.includes('continuous')) {
      track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
    const video = $('view');
    video.srcObject = stream;
    // A camera facing the person is easier to aim at when it acts as a mirror.
    // Only the preview flips; the reader still gets the true picture.
    const facing = track.getSettings().facingMode ?? (matchMedia('(pointer: coarse)').matches ? 'environment' : 'user');
    video.parentElement.classList.toggle('mirror', facing === 'user');
    await video.play();
    if (run !== me) return;
    startWorkers(me);
    stayAwake(true);
    pump(me);
    me.tick = setInterval(() => advise(me), 250);
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    me.cams = cams.map((d) => d.deviceId);
    me.cam = track.getSettings().deviceId;
    $('flip').hidden = cams.length < 2;
  } catch (e) {
    if (run !== me) return;
    if (e.name === 'NotAllowedError') broken('The camera is blocked', 'Allow the camera for this site in your browser’s settings, then try again.');
    else if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') { camera = null; broken('No camera found', scan ? 'Connect one, or choose Passphrase instead.' : 'Connect one, or open this page on a phone.'); }
    else if (e.name === 'NotReadableError') broken('The camera is busy', 'Close other apps that use it, then try again.');
    else broken('The camera did not start', e.message);
  }
}

function broken(title, note) {
  say(title, note);
  $('retry').hidden = false;
  $('look').classList.add('failed');
  clearInterval(run?.tick);
}

function switchCamera() {
  const { cams, cam } = run;
  camera = cams[(cams.indexOf(cam) + 1) % cams.length];
  // Keep what has arrived: only the picture changes.
  const kept = run.builder;
  const { have, startedAt, session, meta } = run;
  run.builder = null;
  close();
  look();
  if (kept) {
    run.builder = kept;
    kept.onmessage = onBuilt(run);
    Object.assign(run, { have, startedAt, session, meta });
  }
}

function close() {
  if (!run) return;
  clearInterval(run.tick);
  run.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  run.workers.forEach((w) => w.terminate());
  run.builder?.terminate();
  run = null;
  $('view').srcObject = null;
  $('look').hidden = true;
  stayAwake(false);
}

// ---- Reading ----------------------------------------------------------------------

const spawn = (f) => new Worker(new URL(f, import.meta.url), { type: 'module' });

function startBuilder(me) {
  me.builder = spawn('./build-worker.js');
  me.builder.onmessage = onBuilt(me);
  me.builder.onerror = () => { if (run) broken('Rebuilding failed', 'Try again to start over.'); };
}

/** A code where a transfer was wanted, or the reverse. Forget it and look on. */
function startOver(me) {
  me.builder.terminate();
  Object.assign(me, { session: undefined, meta: null, have: 0, need: 0, rates: [], wrongAt: performance.now() });
  startBuilder(me);
}

function startWorkers(me) {
  if (!me.builder) startBuilder(me);
  const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 2));
  for (let i = 0; i < n; i++) {
    const w = spawn('./rx-worker.js');
    w.onmessage = ({ data }) => {
      if (run !== me) return;
      me.idle.push(w);
      if (data.unsupported) return nextGrabber(data.by);
      onRead(me, data);
    };
    w.onerror = () => { if (run === me) broken('The reader did not start', 'Reload the page and try again.'); };
    me.workers.push(w);
    me.idle.push(w);
  }
}

/** Hands every new camera picture to a free worker, and drops it if none is. */
function pump(me) {
  const video = $('view');
  const next = () => {
    if (run !== me) return;
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(next);
    else requestAnimationFrame(next);
    if (!me.idle.length || !video.videoWidth) return;
    grab(me, video);
  };
  next();
}

/** Three ways to get at the pixels, fastest first. A browser that refuses one
    is moved to the next for the rest of the session. */
const grabbers = [
  (video) => new VideoFrame(video),
  (video) => createImageBitmap(video),
  (video) => {
    const c = Object.assign(document.createElement('canvas'), { width: video.videoWidth, height: video.videoHeight });
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0);
    return ctx.getImageData(0, 0, c.width, c.height);
  },
];
let grabber = 0;

async function grab(me, video) {
  const w = me.idle.pop();
  const by = grabber;
  let frame;
  try {
    frame = await grabbers[by](video);
    if (run !== me) return frame.close?.();
    w.postMessage({ frame, by }, [frame.data?.buffer ?? frame]);
  } catch (e) {
    frame?.close?.();
    me.idle.push(w);
    nextGrabber(by, e);
  }
}

function nextGrabber(from, why) {
  if (from !== grabber || grabber === grabbers.length - 1) return;
  console.info(`Camera read method ${grabber} is not usable here`, why ?? '');
  grabber++;
}

function onRead(me, { packets, info, size: dims }) {
  const now = performance.now();
  const found = info[0] === 1;
  const good = info[13] + info[14] + info[15];
  const tried = info[16] + info[17] + info[18];
  if (packets.length) me.builder?.postMessage(packets, [packets.buffer]);
  if (found) {
    me.seenAt = now;
    me.cell = info[12];
    me.wide = info[1] > info[2];
    const share = tried ? good / tried : 0;
    me.reads++;
    me.clear = me.clear === null ? share : me.clear + (share - me.clear) * 0.1;
    outline(info, dims);
  }
  $('quad').classList.toggle('on', now - me.seenAt < 200);
}

function outline(info, [fw, fh]) {
  const video = $('view');
  const { videoWidth: vw, videoHeight: vh, clientWidth: cw, clientHeight: ch } = video;
  // Some phones deliver the picture on its side; the shape would be misplaced.
  if ((fw > fh) !== (vw > vh)) return $('quad').setAttribute('points', '');
  const k = Math.min(cw / vw, ch / vh);
  const [ox, oy] = [(cw - vw * k) / 2, (ch - vh * k) / 2];
  const pts = [];
  for (let i = 0; i < 4; i++) {
    pts.push(`${(ox + info[4 + 2 * i] * k * vw / fw).toFixed(1)},${(oy + info[5 + 2 * i] * k * vh / fh).toFixed(1)}`);
  }
  $('quad').setAttribute('points', pts.join(' '));
}

const onBuilt = (me) => ({ data: s }) => {
  if (run !== me) return;
  const now = performance.now();
  me.startedAt ??= now;
  if (me.session !== s.session) {
    Object.assign(me, { session: s.session, meta: null, rates: [], startedAt: now });
  }
  if (s.meta && !me.meta) me.meta = readMeta(s.meta);
  if (me.meta && me.meta.code !== !!scan) return startOver(me);
  me.have = s.have;
  me.rates.push([now, s.have]);
  while (me.rates.length > 2 && now - me.rates[0][0] > 2500) me.rates.shift();
  me.need = s.need;
  me.bytes = s.bytes;
  if (s.map) paintMap(s.map);
  figures(me);
  if (s.data) finish(me, s.data);
};

function paintMap(map) {
  const ctx = $('map').getContext('2d');
  const img = ctx.createImageData(map.length, 1);
  for (let i = 0; i < map.length; i++) img.data.set([233, 239, 255, map[i]], i * 4);
  ctx.putImageData(img, 0, 0);
}

function figures(me) {
  const part = me.need ? me.have / me.need : 0;
  const [t0, h0] = me.rates[0];
  const [t1, h1] = me.rates.at(-1);
  const rate = t1 - t0 > 400 ? (h1 - h0) * SYMBOL / ((t1 - t0) / 1000) : 0;
  $('fig-have').textContent = me.need ? `${Math.floor(part * 100)}%` : size(me.have * SYMBOL);
  $('fig-rate').textContent = rate ? `${size(Math.round(rate))}/s` : '–';
  $('fig-left').textContent = rate && me.need ? time((me.need - me.have) * SYMBOL / rate) : '–';
  $('map').setAttribute('aria-valuenow', Math.floor(part * 100));
}

function say(title, note) {
  if ($('look-state').textContent !== title) $('look-state').textContent = title;
  if ($('look-note').textContent !== note) $('look-note').textContent = note;
}

/** One line on what is arriving, one on what would help most right now. */
function advise(me) {
  const now = performance.now();
  const m = me.meta;
  if (now - me.wrongAt < 3000) {
    return scan ? say('That is a transfer, not a code', 'On the other device, choose Receive. Then scan the code it shows.')
      : say('That is a connect code', 'The other device is waiting to receive too. Choose Send on one of them.');
  }
  const what = !m || scan ? '' : `Encrypted transfer, ${size(me.bytes)}`;
  const lost = now - me.seenAt;
  if (lost > 700) {
    if (me.need && me.have / me.need > 0.02) return say(what, 'Pattern lost. Point at it again to carry on.');
    return scan ? say('Looking for the connect code', 'On the other device, choose Receive. Point this camera at the code it shows.')
      : say(what || 'Looking for the pattern', 'Fill the view with it and keep all four corners in sight.');
  }
  const video = $('view');
  let note = 'Reading clearly.';
  if (me.reads < 12) {
    note = 'Pattern found.';
  } else if (me.clear < 0.6) {
    if (me.cell < 3.6 && me.wide !== video.videoWidth > video.videoHeight) note = 'Turn this device sideways to fill the view.';
    else if (me.cell < 3.6) note = 'Move closer.';
    else note = scan ? 'Hold steady.' : 'Hold steady, or ask the sender to slow down.';
  } else if (me.clear > 0.97 && me.cell > 4.4 && me.need && (me.need - me.have) * SYMBOL > 2e6) {
    note = 'Reading clearly. The sender can go faster.';
  }
  say(what || 'Reading', note);
}

// ---- Finished ----------------------------------------------------------------------

async function finish(me, data) {
  const meta = me.meta;
  const took = (performance.now() - me.startedAt) / 1000;
  say('Checking', '');
  const ok = await matchesDigest(data, meta);
  if (run !== me) return;
  if (scan) {
    const x = ok ? await readCode(data) : null;
    if (run !== me) return;
    if (!x) return startOver(me);
    const found = scan;
    leaveReceive();
    navigator.vibrate?.(60);
    return found(x);
  }
  leaveReceive();
  $('join').hidden = true;
  navigator.vibrate?.(60);
  $('done').hidden = false;
  $('done-fault').hidden = $('redo').hidden = ok;
  $('unlock').hidden = $('result').hidden = true;
  if (!ok) {
    $('done-title').textContent = 'The check failed';
    $('done-fault').textContent = 'The data does not match its SHA-256, so nothing was kept.';
    return;
  }
  got = { data, meta, took, files: [], saved: false };
  $('took').textContent = `${took < 10 ? `${took.toFixed(1)} s` : time(took)} for ${size(data.length)}, ${size(Math.round(data.length / Math.max(took, 0.001)))} a second.`;
  if (meta.sealed) {
    $('done-title').textContent = 'Opening';
    await open({ key: await myKey() });
  } else if (meta.locked) {
    $('done-title').textContent = 'Locked transfer';
    $('unlock').hidden = false;
    $('key').value = '';
    $('key-fault').hidden = true;
    $('key').focus();
  } else {
    refuse('This was not encrypted', 'The sender is running an old version. Reload the page there, then send again.');
  }
}

function refuse(title, why) {
  got = null;
  $('done-title').textContent = title;
  $('done-fault').textContent = why;
  $('done-fault').hidden = $('redo').hidden = false;
  $('unlock').hidden = true;
}

async function unlock() {
  $('open').disabled = true;
  $('open').textContent = 'Unlocking';
  $('key-fault').hidden = true;
  await open({ phrase: $('key').value });
  $('open').disabled = false;
  $('open').textContent = 'Unlock';
}

async function open(how) {
  const me = got;
  try {
    const { files, check } = await unpack(me.data, me.meta, how);
    if (got !== me) return;
    me.files = files;
    me.check = check;
    me.data = null;
  } catch (e) {
    if (got !== me) return;
    if (e instanceof WrongPhrase) {
      $('key-fault').textContent = 'That passphrase does not open this transfer. Check it with the sender.';
      $('key-fault').hidden = false;
      $('key').select();
    } else if (e instanceof WrongDevice) {
      refuse('Meant for another device', 'It was encrypted to a different device, or to this page before it was reloaded. Let the sender scan the code on this device, then send again.');
    } else {
      refuse('The files could not be opened', e.message);
    }
    return;
  }
  $('unlock').hidden = true;
  $('result').hidden = false;
  $('done-title').textContent = 'Received';
  fileRows($('got'), me.files, (f) => button('Save', `Save ${f.name}`, () => save(f)));
  $('got-count').textContent = plural(me.files.length, 'file');
  $('got-size').textContent = size(me.files.reduce((n, f) => n + f.size, 0));
  $('save-all').textContent = me.files.length > 1 ? 'Save all as zip' : 'Save';
  $('secure').textContent = me.check ? `Encrypted to this device. Check number ${me.check}. The sender’s screen should show the same.` : 'Unlocked with your passphrase.';
  $('proof').textContent = `Matches the sender’s SHA-256, ${digestHex(me.meta).slice(0, 16)}…`;
  $('share').hidden = !(navigator.canShare?.({ files: me.files }));
}

function save(file) {
  download(file);
  if (got.files.length === 1) got.saved = true;
}
