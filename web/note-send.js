// The Send page for vibration and sound.
import * as buzz from './buzz.js';
import * as tone from './tone.js';
import { Buzzer } from './buzz-out.js';
import { Speaker } from './tone-out.js';
import { makePhrase } from './container.js';
import { LOCK_SIZE, lock, wrap } from './note.js';
import { $, copyFrom, segments, size, stayAwake, time } from './ui.js';

const links = {
  vibration: {
    title: 'Send by vibration',
    rates: buzz.RATES,
    picked: 1,
    notes: [
      'For older phones, cases, or when Normal does not get through.',
      'For most phones.',
      'For recent phones with a crisp buzz.',
    ],
    most: () => buzz.MAX_BYTES,
    seconds: (n, r) => buzz.split(new Uint8Array(n)).length * buzz.frameTime(r) / 1000,
    action: 'Start vibrating',
    tip: 'Silent mode blocks vibration. Turn it off first.',
    going: 'Keep the devices pressed together.',
    open: (r) => new Buzzer(r),
    // Desktop browsers accept vibrate() and do nothing, so ask for a phone as well.
    unable: () => ('vibrate' in navigator && /Android/.test(navigator.userAgent) ? ''
      : /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
        ? 'iPhones and iPads do not let web pages vibrate, so this one can only receive. Send from an Android phone in Chrome, or use sound.'
        : 'This device cannot vibrate from a web page. Send from an Android phone in Chrome, or use sound.'),
  },
  sound: {
    title: 'Send by sound',
    lockable: true,
    rates: tone.RATES,
    picked: 0,
    notes: [
      'Longest reach, and the best at coping with echo and noise.',
      'For a few steps apart in a quiet room.',
      'For devices side by side. The one to use for files.',
    ],
    most: (r) => tone.MAX_CHUNKS * r.chunk - 5,
    seconds: (n, r) => tone.chunksFor(n, r) * r.time,
    action: 'Start sending',
    tip: 'Turn the media volume to full and use this device’s own speaker, not headphones.',
    going: 'Keep the volume at full and the speaker uncovered.',
    open: (r) => new Speaker(r),
    unable: () => '',
  },
};

let link = links.sound;
let file = null;
let packed = null;
let run = null;
let edits = 0;

export function initNoteSend() {
  $('out-text').oninput = () => { file = null; measure(); };
  $('out-file').onclick = () => $('out-pick').click();
  $('out-pick').onchange = () => {
    file = $('out-pick').files[0] ?? null;
    $('out-pick').value = '';
    $('out-text').value = '';
    measure();
  };
  $('out-lock').onchange = () => {
    $('out-lock-body').hidden = !$('out-lock').checked;
    if ($('out-lock').checked && !$('out-phrase').value) $('out-phrase').value = makePhrase();
    describe();
  };
  $('out-copy').onclick = () => copyFrom($('out-copy'), $('out-phrase').value);
  $('out-start').onclick = start;
  $('out-stop').onclick = leaveNoteSend;
}

export function enterNoteSend(name) {
  link = links[name];
  const unable = link.unable();
  $('out-title').textContent = link.title;
  $('out-form').hidden = !!unable;
  $('out-unable').hidden = !unable;
  $('out-unable').textContent = unable;
  $('out-start').textContent = link.action;
  $('out-tip').textContent = link.tip;
  $('out-lockable').hidden = !link.lockable;
  $('out-fault').hidden = true;
  $('out-rates').replaceChildren();
  segments($('out-rates'), 'rate', link.rates.map((r) => r.name), link.picked, (i) => { link.picked = i; describe(); });
  describe();
}

/** Packs what was entered, to know its real size before sending. */
async function measure() {
  const edit = ++edits;
  const what = file ?? $('out-text').value;
  let next = null;
  // Far too big to fit even when packed: do not bother reading it.
  if (file ? file.size < 900_000 : what.length > 0) {
    next = await wrap(what).catch(() => null);
  }
  if (edit !== edits) return;
  packed = next;
  describe();
}

const locking = () => link.lockable && $('out-lock').checked;

function describe() {
  const rate = link.rates[link.picked];
  const most = link.most(rate);
  const n = packed ? packed.length + (locking() ? LOCK_SIZE : 0) : 0;
  const fits = packed !== null && n <= most;
  const name = file ? `${file.name}, ` : '';
  const other = link.lockable && link.picked < 2 ? 'Choose Near, or use the camera.' : 'Use the camera.';
  $('out-size').textContent = !file && !$('out-text').value ? `Up to ${size(most)} after packing.`
    : packed === null ? `${name}${size(file?.size ?? 0)}. Too big. Use the camera.`
    : `${name}${size(n)} to send.${fits ? '' : ` The most is ${size(most)}. ${other}`}`;
  const once = fits ? ` About ${time(link.seconds(n, rate))} for this.` : '';
  $('out-note').textContent = link.notes[link.picked] + once;
  $('out-start').disabled = !fits;
}

function fault(text) {
  leaveNoteSend();
  $('out-fault').textContent = text;
  $('out-fault').hidden = false;
}

async function start() {
  $('out-fault').hidden = true;
  const phrase = locking() ? $('out-phrase').value.trim() : '';
  if (locking() && phrase.length < 8) return fault('Use at least 8 characters. A short passphrase can be guessed from a recording.');
  const rate = link.rates[link.picked];
  let me;
  try {
    me = run = link.open(rate);
    $('out-form').hidden = true;
    $('out-live').hidden = false;
    $('out-bar').style.width = '0';
    $('out-state').textContent = phrase ? 'Locking' : 'Starting';
    $('out-hint').textContent = link.going;
    $('out-stop').focus();
    stayAwake(true);
    const bytes = phrase ? await lock(packed, phrase) : packed;
    if (run !== me) return;
    let most = 0;
    await me.play(bytes, (seq, chunks) => {
      if (run !== me) return;
      most = Math.max(most, seq);
      status(most, chunks, link.seconds(bytes.length, rate) * (1 - most / chunks));
    });
  } catch (e) {
    if (run === me || !me) fault(e.message);
  }
}

function status(at, of, left) {
  $('out-bar').style.width = `${Math.min(1, at / of) * 100}%`;
  $('out-state').textContent = at < of ? `Part ${at + 1} of ${of}` : 'Everything sent once';
  $('out-hint').textContent = at < of ? `${link.going} ${time(left)} left.`
    : 'Sending spare parts to fill gaps. Stop when the other device is done.';
}

export function leaveNoteSend() {
  if (!run) return;
  run.stop();
  run = null;
  stayAwake(false);
  $('out-form').hidden = false;
  $('out-live').hidden = true;
}
