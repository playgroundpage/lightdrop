import { unwrap } from './buzz-message.js';
import { $, copyFrom, download, size, stayAwake, time } from './ui.js';

let run = null;
let got = null;

export function initBuzzReceive() {
  $('feel-start').onclick = $('feel-again').onclick = start;
  $('feel-stop').onclick = leaveBuzzReceive;
  $('feel-take').onclick = () => {
    if (typeof got === 'string') copyFrom($('feel-take'), got);
    else download(got);
  };
}

function show(part) {
  for (const id of ['ready', 'live', 'done']) $(`feel-${id}`).hidden = id !== part;
}

async function start() {
  leaveBuzzReceive();
  const me = run = { since: performance.now(), have: 0, chunks: 0, level: 0 };
  $('feel-fault').hidden = true;
  $('feel-bar').style.width = '0';
  $('feel-parts').textContent = '–';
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
    await me.audio.audioWorklet.addModule(new URL('./buzz-worklet.js', import.meta.url));
    await me.audio.resume();
    if (run !== me) return close(me);
    const node = new AudioWorkletNode(me.audio, 'bands', { channelCount: 1, channelCountMode: 'explicit' });
    const pipe = new MessageChannel();
    me.worker = new Worker(new URL('./buzz-worker.js', import.meta.url), { type: 'module' });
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
  leaveBuzzReceive();
  $('feel-fault').textContent = text;
  $('feel-fault').hidden = false;
}

export function leaveBuzzReceive() {
  got = null;
  if (run) {
    close(run);
    run = null;
    stayAwake(false);
  }
  $('feel-text').value = '';
  show('ready');
}

function say(title, note) {
  if ($('feel-state').textContent !== title) $('feel-state').textContent = title;
  if ($('feel-hint').textContent !== note) $('feel-hint').textContent = note;
}

function heard(me, m) {
  if (m.level !== undefined) {
    me.level = m.level;
    const n = Math.round(m.level * 100);
    $('feel-level').setAttribute('aria-valuenow', n);
    $('feel-level').firstElementChild.style.width = `${n}%`;
    return;
  }
  const now = performance.now();
  me.first ??= now;
  me.since = now;
  Object.assign(me, { have: m.have, chunks: m.chunks });
  $('feel-bar').style.width = `${Math.min(1, m.have / m.chunks) * 100}%`;
  $('feel-parts').textContent = `${m.have} of ${m.chunks}`;
  if (m.bytes) finish(me, m.bytes);
  else advise(me);
}

function advise(me) {
  const quiet = (performance.now() - me.since) / 1000;
  if (me.have) {
    say('Reading', quiet > 25 ? 'No part for a while. Press the devices together again.' : 'Keep the devices pressed together.');
  } else if (quiet > 20) {
    say('Listening', me.level > 0.25
      ? 'A buzz is coming through but is not clear enough. Choose Slow on the sender, or move somewhere quieter.'
      : 'No buzz felt yet. Take off any cases, press the devices together, and check that the sender is not in silent mode.');
  } else {
    say('Listening', 'Press the buzzing phone flat against this device. The first part takes up to 15 seconds.');
  }
}

async function finish(me, bytes) {
  const took = (performance.now() - me.first) / 1000;
  let what;
  try {
    what = await unwrap(bytes);
  } catch {
    if (run === me) fail('The message arrived but could not be opened. Receive it again.');
    return;
  }
  if (run !== me) return;
  leaveBuzzReceive();
  got = what;
  const text = typeof what === 'string';
  $('feel-text').hidden = !text;
  $('feel-file').hidden = text;
  if (text) $('feel-text').value = what;
  else $('feel-file').textContent = `${what.name}, ${size(what.size)}`;
  $('feel-take').textContent = text ? 'Copy' : 'Save';
  $('feel-took').textContent = me.chunks > 1 ? `${time(took)} after the first part.` : 'One part.';
  show('done');
  navigator.vibrate?.(60);
}
