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

let used = false; // true once this page has been past the home screen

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
  else used = true;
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

// ---- Offline ---------------------------------------------------------------------

function offline(short, long) {
  $('saved').textContent = short;
  document.querySelectorAll('.offline').forEach((e) => { e.textContent = long; });
}

const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const apple = /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

async function keepCopy() {
  const { serviceWorker: sw } = navigator;
  const had = !!sw.controller;
  const reg = await sw.register('sw.js').catch((e) => { if (!had) throw e; return sw.getRegistration(); });
  // A newer version takes over only on a page that has just opened: reloading
  // would lose a connection or a transfer.
  const update = () => { if (had && !used) reg.waiting?.postMessage('take over'); };
  reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', update));
  sw.addEventListener('controllerchange', () => { if (had && !used) location.reload(); });
  update();
  await sw.ready;
  // The oldest copy is the one in use. A newer one may be waiting.
  const version = (await caches.keys()).filter((n) => n.startsWith('lightdrop-')).map((n) => n.slice(10))[0];
  if (!version || !await caches.match('./')) throw new Error('not saved');
  if (installed) navigator.storage?.persist?.().catch(() => {});
  offline('Ready offline', `Saved on this device, version ${version}. Opens and transfers without internet.${
    apple && !installed ? ' Safari may clear it after a week unused. To keep it, tap Share, then Add to Home Screen, and open it there once while online.' : ''}`);
}

const unsaved = () => offline('Needs internet', 'This browser did not save a copy, so opening the page needs a connection. Transfers do not. A private window is a common cause.');
if ('serviceWorker' in navigator && window.isSecureContext) keepCopy().catch(unsaved);
else unsaved();

let install = null;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  install = e;
  $('install').hidden = false;
});
addEventListener('appinstalled', () => { $('install').hidden = true; });
$('install').onclick = () => {
  $('install').hidden = true;
  install?.prompt();
};
