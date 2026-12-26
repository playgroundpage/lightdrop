// The Send page for light, sound and vibration.
import * as buzz from './buzz.js';
import * as glow from './glow.js';
import * as tone from './tone.js';
import { Buzzer } from './buzz-out.js';
import { Lamp, Torch } from './glow-out.js';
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
    bigger: () => 'Use the camera.',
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
    kinds: [
      { name: 'Music', bands: ['music', 'heard'], note: 'A gentle tune people can hear, so they know a message is coming. Works on more devices.' },
      { name: 'Silent', bands: ['silent'], note: 'Too high for most adults to hear. Children and pets may notice it.' },
    ],
    kind: 0,
    get rates() { return tone.RATES.filter((r) => this.kinds[this.kind].bands.includes(r.band)); },
    picked: 0,
    notes: [
      'Longest reach, and the best at coping with echo and noise.',
      'For a few steps apart in a quiet room. Keep both still.',
      'For devices side by side. The one to use for files.',
    ],
    most: (r) => tone.MAX_CHUNKS * r.chunk - 5,
    seconds: (n, r) => tone.chunksFor(n, r) * r.time,
    action: 'Start sending',
    tip: 'Turn the media volume up, to full for Silent, and take headphones off.',
    going: 'Keep the speaker uncovered.',
    bigger: (i) => (i < 2 ? 'Choose Near, or use the camera.' : 'Use the camera.'),
    open: (r) => new Speaker(r),
    unable: () => '',
  },
  light: {
    title: 'Send by light',
    lockable: true,
    legend: 'Light',
    rates: glow.RATES,
    picked: 1,
    notes: [
      'Longest reach. It blinks several times a second, so keep it away from anyone sensitive to flashing lights.',
      'The whole screen changes colour at a steady brightness. Works off a wall too.',
      'Twice the colours, half as long each. For a clear view of the screen.',
    ],
    most: (r) => glow.MAX_CHUNKS * r.chunk - 5,
    seconds: (n, r) => tone.chunksFor(n, r) * r.time,
    action: 'Start sending',
    tip: 'Turn the screen brightness up. The other camera needs to see the light, not focus on it.',
    going: 'Keep the light in the other camera’s view.',
    bigger: () => 'Use the camera.',
    open: (r) => (r.torch ? new Torch(r) : new Lamp(r)),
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
  $('out-stop').onclick = $('glow-stop').onclick = leaveNoteSend;
  addEventListener('keydown', (e) => { if (run && e.key === 'Escape') leaveNoteSend(); });
}

export function enterNoteSend(name) {
  link = links[name];
  const unable = link.unable();
  $('out-title').textContent = link.title;
  $('out-form').hidden = !!unable;
  $('out-unable').hidden = !unable;
  $('out-unable').textContent = unable;
  $('out-legend').textContent = link.legend ?? 'Speed';
  $('out-start').textContent = link.action;
  $('out-tip').textContent = link.tip;
  $('out-lockable').hidden = !link.lockable;
  $('out-fault').hidden = true;
  $('out-kind').hidden = !link.kinds;
  $('out-kinds').replaceChildren();
  if (link.kinds) segments($('out-kinds'), 'kind', link.kinds.map((k) => k.name), link.kind, (i) => { link.kind = i; describe(); });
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
  $('out-size').textContent = !file && !$('out-text').value ? `Up to ${size(most)} after packing.`
    : packed === null ? `${name}${size(file?.size ?? 0)}. Too big. Use the camera.`
    : `${name}${size(n)} to send.${fits ? '' : ` The most is ${size(most)}. ${link.bigger(link.picked)}`}`;
  const once = fits ? ` About ${time(link.seconds(n, rate))} for this.` : '';
  $('out-kind-note').textContent = link.kinds?.[link.kind].note ?? '';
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
    tell(phrase ? 'Locking' : 'Starting', link.going, 0);
    $($('glow').hidden ? 'out-stop' : 'glow-stop').focus();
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

/** The glowing screen covers the page, so it has its own copy of the status. */
function tell(state, hint, share) {
  for (const at of ['out', 'glow']) {
    $(`${at}-state`).textContent = state;
    $(`${at}-hint`).textContent = hint;
    $(`${at}-bar`).style.width = `${Math.min(1, share) * 100}%`;
  }
}

function status(at, of, left) {
  if (at < of) tell(`Part ${at + 1} of ${of}`, `${link.going} ${time(left)} left.`, at / of);
  else tell('Everything sent once', 'Sending spare parts to fill gaps. Stop when the other device is done.', 1);
}

export function leaveNoteSend() {
  if (!run) return;
  run.stop();
  run = null;
  stayAwake(false);
  $('out-form').hidden = false;
  $('out-live').hidden = true;
}
