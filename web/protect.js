// The Security choice on the Send pages: scan the receiver, or use a passphrase.
// There is no way to send without one of them.
import { peer } from './connect.js';
import { makePhrase } from './container.js';
import { scanCode } from './receive.js';
import { $, copyFrom, segments } from './ui.js';

/** `page` is the prefix of the ids. Calls `onchange` when the choice changes. */
export function protect(page, onchange) {
  const at = (id) => $(`${page}-${id}`);
  let phrase = false;

  const guard = {
    /** False while there is still a device to scan. */
    get ready() { return phrase || peer.x !== null; },
    get phrase() { return phrase; },
    connect() {
      scanCode((x) => {
        peer.x = x;
        guard.refresh();
        at('start').focus();
      });
    },
    /** How to encrypt, for `pack` and `lock`. Throws if that is not settled. */
    how() {
      if (!phrase) return { to: peer.x };
      const text = at('phrase').value.trim();
      if (text.length < 8) throw new Error('Use at least 8 characters. A short passphrase can be guessed from a recording.');
      return { phrase: text };
    },
    refresh() {
      at('phrase-row').hidden = !phrase;
      at('rescan').hidden = phrase || !peer.x;
      at('guard-note').textContent = phrase ? 'For a receiver you cannot scan. Tell them the passphrase yourself. It is not sent.'
        : peer.x ? 'Connected. Only the device you scanned can open this. Start receiving on it now.'
          : 'Open Receive on the other device and scan its code. Only that device can then open this.';
      onchange();
    },
  };
  segments(at('guard'), `${page}-guard`, ['Connect', 'Passphrase'], 0, (i) => {
    phrase = i === 1;
    if (phrase && !at('phrase').value) at('phrase').value = makePhrase();
    guard.refresh();
  });
  at('copy').onclick = () => copyFrom(at('copy'), at('phrase').value);
  at('rescan').onclick = guard.connect;
  return guard;
}
