import { initSend, leaveSend } from './send.js';
import { initReceive, enterReceive, leaveReceive } from './receive.js';
import { $ } from './ui.js';

const views = { '': 'home', send: 'send', receive: null };
const crumbs = { send: 'Send', receive: 'Receive' };

function route() {
  const at = location.hash.slice(1);
  const name = at in views ? at : '';
  leaveSend();
  leaveReceive();
  for (const id of ['home', 'send', 'done']) $(id).hidden = id !== views[name];
  $('crumb').textContent = crumbs[name] ?? '';
  document.title = name ? `${crumbs[name]} – Lightdrop` : 'Lightdrop: send files by light';
  if (name === 'receive') enterReceive();
}

/** A one-byte module using a SIMD instruction: does this browser accept it? */
const simd = () => WebAssembly.validate(new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));

const missing = !window.isSecureContext ? 'Open this page over https.'
  : !crypto.subtle || !window.CompressionStream || !window.OffscreenCanvas || !simd()
    ? 'This browser is too old for Lightdrop. Use Safari 16.4, Chrome 105, Firefox 121 or newer.' : '';

if (missing) {
  $('home').hidden = false;
  document.querySelector('.choices').hidden = true;
  document.querySelector('.lead').textContent = missing;
} else {
  initSend();
  initReceive();
  addEventListener('hashchange', route);
  route();
}

const offline = $('offline');
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(
    () => { offline.textContent = 'Saved on this device. Works in airplane mode.'; },
    () => { offline.textContent = 'This browser did not save a copy, so opening the page needs a connection.'; });
} else {
  offline.textContent = 'This browser cannot save a copy, so opening the page needs a connection.';
}
