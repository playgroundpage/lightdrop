import { enterSend, initSend, leaveSend } from './send.js';
import { initReceive, enterReceive, leaveReceive } from './receive.js';
import { enterNoteSend, initNoteSend, leaveNoteSend } from './note-send.js';
import { enterNoteReceive, initNoteReceive, leaveNoteReceive } from './note-receive.js';
import { $ } from './ui.js';

const pages = ['home', 'send', 'join', 'done', 'out', 'in'];
const routes = {
  '': { page: 'home' },
  light: { page: 'home' },
  sound: { page: 'home' },
  vibration: { page: 'home' },
  send: { page: 'send', crumb: 'Send' },
  receive: { page: 'join', crumb: 'Receive' },
  'light-send': { page: 'out', link: 'light', crumb: 'Send by light' },
  'light-receive': { page: 'in', link: 'light', crumb: 'Receive by light' },
  'sound-send': { page: 'out', link: 'sound', crumb: 'Send by sound' },
  'sound-receive': { page: 'in', link: 'sound', crumb: 'Receive by sound' },
  'vibration-send': { page: 'out', link: 'vibration', crumb: 'Send by vibration' },
  'vibration-receive': { page: 'in', link: 'vibration', crumb: 'Receive by vibration' },
};
const modes = {
  camera: {
    title: 'Send files by camera',
    lead: 'One screen shows a moving pattern. The other device’s camera reads it and rebuilds the files. Everything is encrypted to the device you connect to.',
    send: ['#send', 'Choose files and show the pattern on this screen'],
    receive: ['#receive', 'Show this device’s code, then read the pattern'],
  },
  light: {
    title: 'Send a note by light',
    lead: 'One device glows in changing colours, or blinks its flashlight. Another watches through its camera, with no aiming or focus.',
    send: ['#light-send', 'Type a short text and shine it from this device'],
    receive: ['#light-receive', 'Point this device’s camera at the light'],
  },
  sound: {
    title: 'Send by sound',
    lead: 'One device plays the message as sound, out loud or too high to hear. Another picks it up with its microphone.',
    send: ['#sound-send', 'Type text or choose a small file, and play it from this device'],
    receive: ['#sound-receive', 'Listen for a device that is sending'],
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
  const { page, crumb, link } = routes[name];
  leaveSend();
  leaveReceive();
  leaveNoteSend();
  leaveNoteReceive();
  for (const id of pages) $(id).hidden = id !== page;
  $('crumb').textContent = crumb ?? '';
  document.title = crumb ? `${crumb} – Lightdrop` : 'Lightdrop: send files by light';
  if (page === 'home') home(name || 'camera');
  if (page === 'send') enterSend();
  if (page === 'join') enterReceive();
  if (page === 'out') enterNoteSend(link);
  if (page === 'in') enterNoteReceive(link);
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
  initNoteSend();
  initNoteReceive();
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
