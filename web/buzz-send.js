import { MAX_BYTES, PAUSE, RATES, frame, frameTime, split } from './buzz.js';
import { wrap } from './buzz-message.js';
import { $, segments, size, stayAwake, time } from './ui.js';

const NOTES = [
  'For older phones, cases, or when Normal does not get through.',
  'For most phones.',
  'For recent phones with a crisp buzz.',
];

let rate = 1;
let file = null;
let packed = null;
let run = null;
let edits = 0;

// Desktop browsers accept vibrate() and do nothing, so ask for a phone as well.
const able = () => 'vibrate' in navigator && /Android/.test(navigator.userAgent);

export function initBuzzSend() {
  if (!able()) {
    $('buzz-form').hidden = true;
    $('buzz-unable').hidden = false;
    $('buzz-unable').textContent = /iPhone|iPad|Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1
      ? 'iPhones and iPads do not let web pages vibrate, so this one can only receive. Send from an Android phone in Chrome, or use the camera.'
      : 'This device cannot vibrate from a web page. Send from an Android phone in Chrome, or use the camera.';
    return;
  }
  segments($('buzz-rates'), 'rate', RATES.map((r) => r.name), rate, (i) => { rate = i; describe(); });
  $('buzz-text').oninput = () => { file = null; measure(); };
  $('buzz-file').onclick = () => $('buzz-pick').click();
  $('buzz-pick').onchange = () => {
    file = $('buzz-pick').files[0] ?? null;
    $('buzz-pick').value = '';
    $('buzz-text').value = '';
    measure();
  };
  $('buzz-start').onclick = start;
  $('buzz-stop').onclick = leaveBuzzSend;
  document.addEventListener('visibilitychange', () => { if (run) run.wake?.(); });
  measure();
}

/** Packs what was entered, to know its real size before sending. */
async function measure() {
  const edit = ++edits;
  const what = file ?? $('buzz-text').value;
  let next = null;
  // Far too big to fit even when packed: do not bother reading it.
  if (file ? file.size < 100_000 : what.length > 0) {
    next = await wrap(what).catch(() => null);
  }
  if (edit !== edits) return;
  packed = next;
  describe();
}

const fits = () => packed !== null && packed.length <= MAX_BYTES;

function describe() {
  const name = file ? `${file.name}, ` : '';
  $('buzz-size').textContent = !file && !$('buzz-text').value ? 'Up to 1,000 bytes after packing.'
    : packed === null ? `${name}${size(file?.size ?? 0)}. Too big for vibration. Use the camera.`
    : `${name}${packed.length.toLocaleString('en')} of 1,000 bytes.${fits() ? '' : ' Too long. Shorten it, or use the camera.'}`;
  const once = fits() ? split(packed).length * frameTime(RATES[rate]) / 1000 : 0;
  $('buzz-note').textContent = `${NOTES[rate]}${once ? ` About ${time(once)} for this.` : ''}`;
  $('buzz-start').disabled = !fits();
}

function start() {
  $('buzz-fault').hidden = true;
  const me = run = { chunks: split(packed), rate: RATES[rate] };
  // The first call must come straight from the tap, or the browser refuses.
  if (!navigator.vibrate(me.rate.on)) {
    run = null;
    $('buzz-fault').textContent = 'The browser refused to vibrate. Check that vibration is on in the phone’s settings.';
    $('buzz-fault').hidden = false;
    return;
  }
  $('buzz-form').hidden = true;
  $('buzz-live').hidden = false;
  $('buzz-stop').focus();
  stayAwake(true);
  play(me);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Timers fire a few ms late, which would blur the message, so wake early and
    wait out the rest. */
async function until(t) {
  const wait = t - performance.now();
  if (wait > 8) await sleep(wait - 8);
  while (performance.now() < t);
}

async function play(me) {
  const { chunks, rate: r } = me;
  await sleep(700);
  for (let seq = 0; run === me; seq = (seq + 1) % 256) {
    if (document.hidden) {
      await new Promise((wake) => { me.wake = wake; });
      seq--;
      continue;
    }
    status(me, seq);
    let t = performance.now() + 20;
    for (const gap of [0, ...frame(chunks, seq, r)]) {
      t += gap;
      await until(t);
      if (run !== me || document.hidden) break;
      navigator.vibrate(r.on);
    }
    await sleep(r.on + PAUSE);
  }
}

function status(me, seq) {
  const n = me.chunks.length;
  me.sent = Math.max(me.sent ?? 0, seq);
  $('buzz-bar').style.width = `${Math.min(1, me.sent / n) * 100}%`;
  $('buzz-state').textContent = me.sent < n ? `Part ${seq + 1} of ${n}` : 'Everything sent once';
  $('buzz-hint').textContent = me.sent < n
    ? `Keep the devices pressed together. ${time((n - seq) * frameTime(me.rate) / 1000)} left.`
    : 'Sending spare parts to fill gaps. Stop when the other device is done.';
}

export function leaveBuzzSend() {
  if (!run) return;
  run.wake?.();
  run = null;
  navigator.vibrate(0);
  stayAwake(false);
  $('buzz-form').hidden = false;
  $('buzz-live').hidden = true;
}
