// The encryption on its own: who can open what, and what the sender gives away.
// node tests/connect.mjs
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import { WrongDevice, newKey, readCode, seal, unseal, writeCode } from '../web/connect.js';
import { WrongPhrase, matchesDigest, pack, readMeta, unpack } from '../web/container.js';
import { extra, isLocked, isSealed, lock, open, unlock, unwrap, wrap } from '../web/note.js';

const [me, other] = [await newKey(), await newKey()];
const aad = Uint8Array.of(1);
const text = new TextEncoder().encode('meet at the north gate');

// Any key survives the trip through the code. Its secret cannot be read out.
for (let i = 0; i < 20; i++) { const k = await newKey(); assert.deepEqual(await readCode(writeCode(k)), k.x); }
assert.equal(me.secret.extractable, false);
await assert.rejects(crypto.subtle.exportKey('jwk', me.secret));
// Junk, and numbers that are no point on the curve, are not codes.
assert.equal(await readCode(new Uint8Array(36)), null);
let off = 0;
for (let i = 0; i < 40; i++) { const b = writeCode(me); b[35] ^= i + 1; if (!await readCode(b)) off++; }
assert.ok(off > 8);

// The intended device opens it, with the same check number. No other one does.
const s = await seal(text, me.x, aad);
const got = await unseal(s.body, me, s.from, aad);
assert.deepEqual(got.bytes, text);
assert.equal(got.check, s.check);
assert.match(s.check, /^\d{3} \d{3}$/);
await assert.rejects(unseal(s.body, other, s.from, aad), WrongDevice);
await assert.rejects(unseal(s.body, me, other.x, aad), WrongDevice);
await assert.rejects(unseal(s.body, me, s.from, Uint8Array.of(2)), WrongDevice);
await assert.rejects(unseal(s.body, me, new Uint8Array(32).fill(255), aad), WrongDevice);
for (const at of [0, s.body.length - 1]) { const b = s.body.slice(); b[at] ^= 1; await assert.rejects(unseal(b, me, s.from, aad), WrongDevice); }
// Every message has its own key.
const again = await seal(text, me.x, aad);
assert.notDeepEqual(again.from, s.from);
assert.notDeepEqual(again.body, s.body);

// The curve arithmetic against another implementation.
const ref = createECDH('prime256v1'); ref.generateKeys();
const x = new Uint8Array(ref.getPublicKey().subarray(1, 33));
const theirs = await seal(text, x, aad);
const shared = ref.computeSecret(Buffer.concat([Buffer.from([2]), theirs.from]));
const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: Buffer.concat([theirs.from, x]), info: Buffer.from('lightdrop key') },
  base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
assert.deepEqual(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12), additionalData: aad }, key, theirs.body)), text);

// Files.
const has = (bytes, what) => Buffer.from(bytes).includes(what);
const files = [new File(['the plan'], 'secret-plan.txt'), new File([new Uint8Array(5000)], 'b.bin')];
for (const how of [{ to: me.x }, { phrase: 'correct horse' }]) {
  const { data, meta, check } = await pack(files, how);
  assert.ok(!has(data, 'secret-plan') && !has(meta, 'secret-plan') && !has(data, 'the plan'));
  const m = readMeta(meta);
  assert.ok(await matchesDigest(data, m));
  assert.deepEqual([m.sealed, m.locked, m.code], how.to ? [true, false, false] : [false, true, false]);
  const back = await unpack(data, m, how.to ? { key: me } : how);
  assert.deepEqual(back.files.map((f) => f.name), files.map((f) => f.name));
  assert.equal(await back.files[0].text(), 'the plan');
  assert.equal(back.check, check);
  await assert.rejects(unpack(data, m, how.to ? { key: other } : { phrase: 'wrong horse' }), how.to ? WrongDevice : WrongPhrase);
  const bent = readMeta(meta.map((b, i) => (i === 65 ? b ^ 1 : b))); // the size it claims
  await assert.rejects(unpack(data, bent, how.to ? { key: me } : how), how.to ? WrongDevice : WrongPhrase);
}

// Notes.
const note = await wrap('k7mq-4xtd-9wpr');
const a = await lock(note, { to: me.x });
assert.ok(isSealed(a.bytes) && !isLocked(a.bytes) && !has(a.bytes, 'k7mq'));
assert.equal(a.bytes.length, note.length + extra(false));
const opened = await open(a.bytes, me);
assert.equal(await unwrap(opened.bytes), 'k7mq-4xtd-9wpr');
assert.equal(opened.check, a.check);
await assert.rejects(open(a.bytes, other), WrongDevice);
const b = await lock(note, { phrase: 'correct horse' });
assert.equal(b.bytes.length, note.length + extra(true));
assert.equal(await unwrap(await unlock(b.bytes, 'correct horse')), 'k7mq-4xtd-9wpr');
await assert.rejects(unlock(b.bytes, 'wrong horse'), WrongPhrase);
console.log('ok');
