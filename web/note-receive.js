// The Receive page for light, sound and vibration.
import { WrongDevice, myKey } from './connect.js';
import { WrongPhrase } from './container.js';
import { isLocked, isSealed, open, unlock, unwrap } from './note.js';
import { hideCode, showCode } from './pattern.js';
import { BANDS } from './tone.js';
import { $, copyFrom, download, size, stayAwake, time } from './ui.js';

const links = {
  vibration: {
    title: 'Receive by vibration',
    files: 'buzz',
    action: 'Start listening',
    uses: 'Uses the microphone. The sound stays on this device.',
    device: 'microphone',
    waiting: 'Listening',
    patience: 20,
    lead: 'Press the sending phone flat against this device. On a laptop, rest it beside the keyboard.',
    first: 'Press the buzzing phone flat against this device. The first part takes up to 15 seconds.',
    going: 'Keep the devices pressed together.',
    lost: 'No part for a while. Press the devices together again.',
    weak: 'A buzz is coming through but is not clear enough. Choose Slow on the sender, or move somewhere quieter.',
    none: 'No buzz felt yet. Take off any cases, press the devices together, and check that the sender is not in silent mode.',
  },
  light: {
    title: 'Receive by light',
    lead: 'Point the camera at the glowing screen or flashlight. It does not need to be sharp or fill the view.',
    action: 'Start looking',
    uses: 'Uses the camera. The picture stays on this device.',
    device: 'camera',
    waiting: 'Looking',
    patience: 60,
    first: 'Keep the light in view. The first part takes about 20 seconds from a screen, 45 from a flashlight.',
    caught: 'Light found, reading the first part. Hold still.',
    going: 'Keep the light in view.',
    lost: 'No part for a while. Bring the light back into view and hold still.',
    weak: 'A signal is there but not clear enough. Move closer, or choose Screen on the sender.',
    none: 'No signal found yet. Move closer, turn the sender’s brightness up, and keep other moving things out of view.',
  },
  sound: {
    title: 'Receive by sound',
    files: 'tone',
    action: 'Start listening',
    uses: 'Uses the microphone. The sound stays on this device.',
    device: 'microphone',
    waiting: 'Listening',
    patience: 30,
    lead: 'Start listening, then start the sender. Point its speaker this way. Distance depends on the devices and the room.',
    first: 'Waiting for a sender, music or silent. The first part takes about 15 seconds.',
    caught: 'Someone is sending. Reading the first part.',
    going: 'Keep the sender’s speaker pointing this way.',
    lost: 'No part for a while. Move closer, or clear the way between the devices.',
    weak: 'A sender is in range but not clear enough. Move closer, or choose Music and Far on the sender.',
    none: 'No sender heard yet. Move closer, turn its media volume up, and disconnect any headphones.',
  },
};

let link = links.sound;
let run = null;
let got = null;
let sealed = null;
let facing = 'environment';

export function initNoteReceive() {
  $('in-start').onclick = $('in-again').onclick = start;
  $('in-stop').onclick = ready;
  $('in-flip').onclick = () => { facing = facing === 'user' ? 'environment' : 'user'; start(); };
  $('in-take').onclick = () => {
    if (typeof got === 'string') copyFrom($('in-take'), got);
    else download(got);
  };
  $('in-unlock').onsubmit = (e) => { e.preventDefault(); tryPhrase(); };
}

export function enterNoteReceive(name) {
  link = links[name];
  $('in-title').textContent = link.title;
  $('in-lead').textContent = link.lead;
  $('in-start').textContent = link.action;
  $('in-uses').textContent = link.uses;
  $('in-fault').hidden = true;
  ready();
}

/** Back to the start, with this device's connect code on show. */
function ready() {
  leaveNoteReceive();
  showCode($('in-code'));
}

function show(part) {
  for (const id of ['ready', 'live', 'unlock', 'done']) $(`in-${id}`).hidden = id !== part;
}

async function start() {
  leaveNoteReceive();
  const me = run = { since: performance.now(), have: 0, chunks: 0, level: 0 };
  $('in-fault').hidden = true;
  $('in-bar').style.width = '0';
  $('in-parts').textContent = '–';
  show('live');
  $('in-camera').hidden = $('in-flip').hidden = link !== links.light;
  meter(0);
  say(`Starting the ${link.device}`, '');
  try {
    if (link === links.light) await watch(me);
    else await listen(me);
    if (run !== me) return close(me);
    me.stream.getTracks()[0].onended = () => { if (run === me) fail(`The ${link.device} stopped. Another app may be using it.`); };
    me.since = performance.now();
    stayAwake(true);
    me.tick = setInterval(() => advise(me), 500);
    advise(me);
  } catch (e) {
    if (run !== me) return close(me);
    const it = link.device;
    fail({
      NotAllowedError: `The ${it} is blocked. Allow it for this site in your browser’s settings, then try again.`,
      NotFoundError: `No ${it} found on this device.`,
      NotReadableError: `The ${it} is busy. Close other apps that use it, then try again.`,
      Deaf: 'This microphone’s sound is too poor to read. Disconnect any Bluetooth headset, then try again.',
    }[e.name] ?? `The ${it} did not start. ${e.message}`);
  }
}

function getMedia(what) {
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'NotFoundError');
  return navigator.mediaDevices.getUserMedia(what);
}

function reader(me, file) {
  me.worker = new Worker(new URL(file, import.meta.url), { type: 'module' });
  me.worker.onmessage = ({ data }) => { if (run === me) heard(me, data); };
  me.worker.onerror = () => { if (run === me) fail('The reader stopped. Reload the page and try again.'); };
}

async function listen(me) {
  // Made here, inside the tap, because phones keep it silent otherwise.
  me.audio = new AudioContext();
  // Call clean-up would treat the signal as noise and remove it.
  me.stream = await getMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  if (run !== me) return;
  const range = Math.min(me.audio.sampleRate, me.stream.getAudioTracks()[0].getSettings().sampleRate ?? Infinity);
  if (link === links.sound && range < BANDS.heard.least) throw new DOMException('', 'Deaf');
  await me.audio.audioWorklet.addModule(new URL(`./${link.files}-worklet.js`, import.meta.url));
  await me.audio.resume();
  if (run !== me) return;
  const node = new AudioWorkletNode(me.audio, 'listen', { channelCount: 1, channelCountMode: 'explicit' });
  const pipe = new MessageChannel();
  reader(me, `./${link.files}-worker.js`);
  node.port.postMessage(pipe.port1, [pipe.port1]);
  me.worker.postMessage(pipe.port2, [pipe.port2]);
  me.audio.createMediaStreamSource(me.stream).connect(node);
  // Some browsers only run a node that leads to the output. This one is silent.
  node.connect(me.audio.destination);
}

async function watch(me) {
  me.stream = await getMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
  });
  if (run !== me) return;
  const video = $('in-view');
  const front = me.stream.getVideoTracks()[0].getSettings().facingMode === 'user';
  $('in-camera').classList.toggle('mirror', front);
  $('in-spot').hidden = true;
  video.srcObject = me.stream;
  await video.play();
  if (run !== me) return;
  reader(me, './glow-worker.js');
  me.ahead = 0; // pictures the reader has not answered yet
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let clock = null;
  const next = (now, info) => {
    if (run !== me) return;
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(next);
    else requestAnimationFrame(next);
    if (!video.videoWidth || me.ahead > 3) return;
    // The camera's own clock is steadier than the time the page gets the picture.
    // Pick one at the start and stay with it, because they differ.
    clock ??= info?.captureTime !== undefined ? 'captureTime' : info?.mediaTime ? 'mediaTime' : 'now';
    const t = clock === 'captureTime' ? info.captureTime / 1000 : clock === 'mediaTime' ? info.mediaTime : (now ?? performance.now()) / 1000;
    if (!Number.isFinite(t) || t === me.last) return;
    me.last = t;
    const k = 320 / Math.max(video.videoWidth, video.videoHeight);
    const w = Math.round(video.videoWidth * k);
    const h = Math.round(video.videoHeight * k);
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    ctx.drawImage(video, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data.buffer;
    me.ahead++;
    me.worker.postMessage({ t, px, w, h }, [px]);
  };
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(next);
  else next();
}

function close(me) {
  clearInterval(me.tick);
  me.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  me.worker?.terminate();
  $('in-view').srcObject = null;
  if (me.audio && me.audio.state !== 'closed') me.audio.close();
}

function fail(text) {
  ready();
  $('in-fault').textContent = text;
  $('in-fault').hidden = false;
}

export function leaveNoteReceive() {
  hideCode();
  got = sealed = null;
  if (run) {
    close(run);
    run = null;
    stayAwake(false);
  }
  $('in-text').value = $('in-key').value = '';
  $('in-key-fault').hidden = true;
  show('ready');
}

function say(title, note) {
  if ($('in-state').textContent !== title) $('in-state').textContent = title;
  if ($('in-hint').textContent !== note) $('in-hint').textContent = note;
}

function meter(level) {
  const n = Math.round(level * 100);
  $('in-level').setAttribute('aria-valuenow', n);
  $('in-level').firstElementChild.style.width = `${n}%`;
}

function heard(me, m) {
  if (m.level !== undefined) {
    me.level = m.level;
    meter(m.level);
    if (m.spot !== undefined) {
      me.ahead--;
      $('in-spot').hidden = !m.spot;
      if (m.spot) Object.assign($('in-spot').style, { left: `${m.spot[0] * 100}%`, top: `${m.spot[1] * 100}%` });
    }
    return;
  }
  const now = performance.now();
  me.first ??= now;
  me.since = now;
  Object.assign(me, { have: m.have, chunks: m.chunks, left: m.left });
  $('in-bar').style.width = `${Math.min(1, m.have / m.chunks) * 100}%`;
  $('in-parts').textContent = `${m.have} of ${m.chunks}`;
  if (m.bytes) finish(me, m.bytes);
  else advise(me);
}

function advise(me) {
  const quiet = (performance.now() - me.since) / 1000;
  if (me.have) {
    say('Reading', quiet > link.patience + 5 ? link.lost : `${link.going} About ${time(me.left)} left.`);
  } else {
    say(link.waiting, quiet < link.patience ? (link.caught && me.level > 0.25 ? link.caught : link.first) : me.level > 0.25 ? link.weak : link.none);
  }
}

function finish(me, bytes) {
  const took = (performance.now() - me.first) / 1000;
  leaveNoteReceive();
  $('in-took').textContent = me.chunks > 1 ? `${time(took)} after the first part.` : 'One part.';
  navigator.vibrate?.(60);
  sealed = bytes;
  show('live');
  say('Opening', '');
  if (isSealed(bytes)) return openMine();
  if (!isLocked(bytes)) return fail('This was not encrypted. The sender is running an old version. Reload the page there, then send again.');
  show('unlock');
  $('in-key').focus();
}

async function openMine() {
  const mine = sealed;
  try {
    const { bytes, check } = await open(mine, await myKey());
    if (sealed === mine) await reveal(bytes, `Encrypted to this device. Check number ${check}. The sender’s screen should show the same.`);
  } catch (e) {
    if (sealed !== mine) return;
    fail(e instanceof WrongDevice
      ? 'This was meant for another device, or for this page before it was reloaded. Let the sender scan this code, then send again.'
      : `The note could not be opened. ${e.message}`);
  }
}

async function tryPhrase() {
  const mine = sealed;
  $('in-open').disabled = true;
  $('in-open').textContent = 'Unlocking';
  $('in-key-fault').hidden = true;
  try {
    const bytes = await unlock(mine, $('in-key').value);
    if (sealed === mine) await reveal(bytes, 'Unlocked with your passphrase. Nothing was altered on the way.');
  } catch (e) {
    if (sealed === mine) {
      $('in-key-fault').textContent = e instanceof WrongPhrase
        ? 'That passphrase does not open this note. Check it with the sender.' : `The note could not be opened. ${e.message}`;
      $('in-key-fault').hidden = false;
      $('in-key').select();
    }
  }
  $('in-open').disabled = false;
  $('in-open').textContent = 'Unlock';
}

async function reveal(bytes, proof) {
  const from = sealed;
  let what;
  try {
    what = await unwrap(bytes);
  } catch {
    if (sealed === from) fail('The note arrived but could not be opened. Receive it again.');
    return;
  }
  if (sealed !== from || run) return;
  got = what;
  sealed = null;
  const text = typeof what === 'string';
  $('in-text').hidden = !text;
  $('in-file').hidden = text;
  if (text) $('in-text').value = what;
  else $('in-file').textContent = `${what.name}, ${size(what.size)}`;
  $('in-take').textContent = text ? 'Copy' : 'Save';
  $('in-proof').textContent = proof;
  show('done');
}
