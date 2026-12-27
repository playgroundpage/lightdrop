// What light, sound and vibration carry: one byte for the kind, then text or a
// small file. On the way it is always encrypted: a kind byte, then the sender's
// public key or a salt, then all of that.
import { KEY_SIZE, TAG_SIZE, seal, unseal } from './connect.js';
import { WrongPhrase, deriveKey, safeName } from './container.js';

const FILE = 1;
const PACKED = 2;
const LOCKED = 4; // with a passphrase
const SEALED = 8; // to one device
const SALT = 16;
/** Bytes that encryption adds. */
export const extra = (phrase) => 1 + (phrase ? SALT : KEY_SIZE) + TAG_SIZE;
const LIMIT = 1_000_000; // most a message may unpack to

const through = async (bytes, stream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

async function bytesOf(what) {
  if (typeof what === 'string') return new TextEncoder().encode(what);
  const name = new TextEncoder().encode(what.name).subarray(0, 255);
  const out = new Uint8Array(1 + name.length + what.size);
  out[0] = name.length;
  out.set(name, 1);
  out.set(new Uint8Array(await what.arrayBuffer()), 1 + name.length);
  return out;
}

/** `what` is a string or a File. */
export async function wrap(what) {
  let body = await bytesOf(what);
  let kind = typeof what === 'string' ? 0 : FILE;
  const small = await through(body, new CompressionStream('deflate-raw'));
  if (small.length < body.length) {
    body = small;
    kind |= PACKED;
  }
  const out = new Uint8Array(1 + body.length);
  out[0] = kind;
  out.set(body, 1);
  return out;
}

export async function unwrap(bytes) {
  let body = bytes.subarray(1);
  if (bytes[0] & PACKED) {
    const reader = new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > LIMIT) { await reader.cancel(); throw new Error('The message unpacks to more than 1 MB.'); }
      parts.push(value);
    }
    body = new Uint8Array(await new Blob(parts).arrayBuffer());
  }
  if (!(bytes[0] & FILE)) return new TextDecoder().decode(body);
  const name = new TextDecoder().decode(body.subarray(1, 1 + body[0]));
  return new File([body.subarray(1 + body[0])], safeName(name));
}

// The key is used once, because every note has a new salt, so the nonce is fixed.
const cipher = { name: 'AES-GCM', iv: new Uint8Array(12), additionalData: Uint8Array.of(LOCKED) };

/** `how` is { to: public key } or { phrase }. `check` is for the first only. */
export async function lock(bytes, how) {
  const kind = how.to ? SEALED : LOCKED;
  let head;
  let body;
  let check = '';
  if (how.to) {
    ({ from: head, body, check } = await seal(bytes, how.to, Uint8Array.of(SEALED)));
  } else {
    head = crypto.getRandomValues(new Uint8Array(SALT));
    body = new Uint8Array(await crypto.subtle.encrypt(cipher, await deriveKey(how.phrase, head, 'encrypt'), bytes));
  }
  const out = new Uint8Array(1 + head.length + body.length);
  out[0] = kind;
  out.set(head, 1);
  out.set(body, 1 + head.length);
  return { bytes: out, check };
}

export const isLocked = (bytes) => bytes[0] === LOCKED;
export const isSealed = (bytes) => bytes[0] === SEALED;

export async function unlock(bytes, phrase) {
  const key = await deriveKey(phrase, bytes.slice(1, 1 + SALT), 'decrypt');
  try {
    return new Uint8Array(await crypto.subtle.decrypt(cipher, key, bytes.slice(1 + SALT)));
  } catch {
    throw new WrongPhrase();
  }
}

/** Opens a note sent to this device's `key`. */
export const open = (bytes, key) =>
  unseal(bytes.slice(1 + KEY_SIZE), key, bytes.slice(1, 1 + KEY_SIZE), Uint8Array.of(SEALED));
