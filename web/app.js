import { initSend, leaveSend } from './send.js';
import { initReceive, enterReceive, leaveReceive } from './receive.js';
import { initBuzzSend, leaveBuzzSend } from './buzz-send.js';
import { initBuzzReceive, leaveBuzzReceive } from './buzz-receive.js';
import { $ } from './ui.js';

const pages = ['home', 'send', 'done', 'buzz', 'feel'];
const routes = {
  '': { page: 'home' },
  vibration: { page: 'home' },
  send: { page: 'send', crumb: 'Send' },
  receive: { crumb: 'Receive' },
  'vibration-send': { page: 'buzz', crumb: 'Send by vibration' },
  'vibration-receive': { page: 'feel', crumb: 'Receive by vibration' },
};
const modes = {
  camera: {
    title: 'Send files by light',
    lead: 'One screen shows a moving pattern. The other device’s camera reads it and rebuilds the files.',
    send: ['#send', 'Choose files and show the pattern on this screen'],
    receive: ['#receive', 'Point this device’s camera at the pattern'],
  },
  vibration: {
    title: 'Send a note by touch',
    lead: 'One phone buzzes the text out. A device pressed against it feels the buzz through its microphone.',
    send: ['#vibration-send', 'Type a short text and buzz it out from this phone'],
    receive: ['#vibration-receive', 'Press this device against the phone that is buzzing'],
  },
};

function route() {
  const at = location.hash.slice(1);
  const name = Object.hasOwn(routes, at) ? at : '';
  const { page, crumb } = routes[name];
  leaveSend();
  leaveReceive();
  leaveBuzzSend();
  leaveBuzzReceive();
  for (const id of pages) $(id).hidden = id !== page;
  $('crumb').textContent = crumb ?? '';
  document.title = crumb ? `${crumb} – Lightdrop` : 'Lightdrop: send files by light';
  if (page === 'home') home(name || 'camera');
  if (name === 'receive') enterReceive();
}

function home(mode) {
  const m = modes[mode];
  $('home-title').textContent = m.title;
  $('home-lead').textContent = m.lead;
  for (const k of ['send', 'receive']) {
    $(`go-${k}`).href = m[k][0];
    $(`go-${k}`).querySelector('small').textContent = m[k][1];
  }
  for (const k of Object.keys(modes)) {
    $(`facts-${k}`).hidden = k !== mode;
    if (k === mode) $(`mode-${k}`).setAttribute('aria-current', 'page');
    else $(`mode-${k}`).removeAttribute('aria-current');
  }
}

/** A one-byte module using a SIMD instruction: does this browser accept it? */
const simd = () => WebAssembly.validate(new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));

const missing = !window.isSecureContext ? 'Open this page over https.'
  : !crypto.subtle || !window.CompressionStream || !window.OffscreenCanvas || !simd()
    ? 'This browser is too old for Lightdrop. Use Safari 16.4, Chrome 105, Firefox 121 or newer.' : '';

if (missing) {
  home('camera');
  $('home').hidden = false;
  document.querySelector('.modes').hidden = true;
  document.querySelector('.choices').hidden = true;
  document.querySelector('.lead').textContent = missing;
} else {
  initSend();
  initReceive();
  initBuzzSend();
  initBuzzReceive();
  addEventListener('hashchange', route);
  route();
}

const offline = (text) => document.querySelectorAll('.offline').forEach((e) => { e.textContent = text; });
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(
    () => { offline('Saved on this device. Works in airplane mode.'); },
    () => { offline('This browser did not save a copy, so opening the page needs a connection.'); });
} else {
  offline('This browser cannot save a copy, so opening the page needs a connection.');
}
