// The Receive page for vibration and sound.
import { WrongPhrase } from './container.js';
import { isLocked, unlock, unwrap } from './note.js';
import { MIN_RATE } from './tone.js';
import { $, copyFrom, download, size, stayAwake, time } from './ui.js';

const links = {
  vibration: {
    title: 'Receive by vibration',
    files: 'buzz',
    lead: 'Press the sending phone flat against this device. On a laptop, rest it beside the keyboard.',
    first: 'Press the buzzing phone flat against this device. The first part takes up to 15 seconds.',
    going: 'Keep the devices pressed together.',
    lost: 'No part for a while. Press the devices together again.',
    weak: 'A buzz is coming through but is not clear enough. Choose Slow on the sender, or move somewhere quieter.',
    none: 'No buzz felt yet. Take off any cases, press the devices together, and check that the sender is not in silent mode.',
  },
  sound: {
    title: 'Receive by sound',
    files: 'tone',
    lead: 'Start listening, then start the sender. Point its speaker this way. Distance depends on the devices and the room.',
    first: 'Waiting for a sender. The first part takes up to 15 seconds.',
    going: 'Keep the sender’s speaker pointing this way.',
    lost: 'No part for a while. Move closer, or clear the way between the devices.',
    weak: 'A sender is in range but not clear enough. Move closer, or choose Far on the sender.',
    none: 'No sender heard yet. Move closer, turn its media volume to full, and disconnect any headphones.',
  },
};

let link = links.sound;
let run = null;
let got = null;
let sealed = null;

export function initNoteReceive() {
  $('in-start').onclick = $('in-again').onclick = start;
  $('in-stop').onclick = leaveNoteReceive;
  $('in-take').onclick = () => {
    if (typeof got === 'string') copyFrom($('in-take'), got);
    else download(got);
  };
  $('in-unlock').onsubmit = (e) => { e.preventDefault(); open(); };
}

export function enterNoteReceive(name) {
  link = links[name];
  $('in-title').textContent = link.title;
  $('in-lead').textContent = link.lead;
  $('in-fault').hidden = true;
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
  say('Starting the microphone', '');
  try {
    // Made here, inside the tap, because phones keep it silent otherwise.
    me.audio = new AudioContext();
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'NotFoundError');
    // Call clean-up would treat the buzz as noise and remove it.
    me.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    if (run !== me) return close(me);
    const range = Math.min(me.audio.sampleRate, me.stream.getAudioTracks()[0].getSettings().sampleRate ?? Infinity);
    if (link === links.sound && range < MIN_RATE) {
      return fail('This microphone cannot hear tones this high. Disconnect any Bluetooth headset, then try again.');
    }
    await me.audio.audioWorklet.addModule(new URL(`./${link.files}-worklet.js`, import.meta.url));
    await me.audio.resume();
    if (run !== me) return close(me);
    const node = new AudioWorkletNode(me.audio, 'listen', { channelCount: 1, channelCountMode: 'explicit' });
    const pipe = new MessageChannel();
    me.worker = new Worker(new URL(`./${link.files}-worker.js`, import.meta.url), { type: 'module' });
    me.worker.onmessage = ({ data }) => { if (run === me) heard(me, data); };
    me.worker.onerror = () => { if (run === me) fail('The listener stopped. Reload the page and try again.'); };
    node.port.postMessage(pipe.port1, [pipe.port1]);
    me.worker.postMessage(pipe.port2, [pipe.port2]);
    me.audio.createMediaStreamSource(me.stream).connect(node);
    // Some browsers only run a node that leads to the output. This one is silent.
    node.connect(me.audio.destination);
    me.stream.getAudioTracks()[0].onended = () => { if (run === me) fail('The microphone stopped. Another app may be using it.'); };
    me.since = performance.now();
    stayAwake(true);
    me.tick = setInterval(() => advise(me), 500);
    advise(me);
  } catch (e) {
    if (run !== me) return;
    fail({
      NotAllowedError: 'The microphone is blocked. Allow it for this site in your browser’s settings, then try again.',
      NotFoundError: 'No microphone found on this device.',
      NotReadableError: 'The microphone is busy. Close other apps that use it, then try again.',
    }[e.name] ?? `The microphone did not start. ${e.message}`);
  }
}

function close(me) {
  clearInterval(me.tick);
  me.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  me.worker?.terminate();
  if (me.audio && me.audio.state !== 'closed') me.audio.close();
}

function fail(text) {
  leaveNoteReceive();
  $('in-fault').textContent = text;
  $('in-fault').hidden = false;
}

export function leaveNoteReceive() {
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

function heard(me, m) {
  if (m.level !== undefined) {
    me.level = m.level;
    const n = Math.round(m.level * 100);
    $('in-level').setAttribute('aria-valuenow', n);
    $('in-level').firstElementChild.style.width = `${n}%`;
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
    say('Reading', quiet > 25 ? link.lost : `${link.going} About ${time(me.left)} left.`);
  } else {
    say('Listening', quiet < 20 ? link.first : me.level > 0.25 ? link.weak : link.none);
  }
}

function finish(me, bytes) {
  const took = (performance.now() - me.first) / 1000;
  leaveNoteReceive();
  $('in-took').textContent = me.chunks > 1 ? `${time(took)} after the first part.` : 'One part.';
  navigator.vibrate?.(60);
  if (!isLocked(bytes)) return reveal(bytes, 'Matches the sender’s checksum.');
  sealed = bytes;
  show('unlock');
  $('in-key').focus();
}

async function open() {
  const mine = sealed;
  $('in-open').disabled = true;
  $('in-open').textContent = 'Unlocking';
  $('in-key-fault').hidden = true;
  try {
    const bytes = await unlock(mine, $('in-key').value);
    if (sealed === mine) await reveal(bytes, 'Unlocked with your passphrase, so nothing was altered on the way.');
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
