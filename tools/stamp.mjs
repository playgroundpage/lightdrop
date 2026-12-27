// Writes the version into sw.js: a digest of every file the app keeps offline.
// Run on the files about to be published, after building the codec.
// node tools/stamp.mjs [folder]
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '../web'));
const at = path.join(root, 'sw.js');
const source = fs.readFileSync(at, 'utf8');
const files = [...source.match(/const FILES = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => (m[1] === './' ? 'index.html' : m[1]));

const there = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
  .map((f) => path.relative(root, path.join(f.parentPath ?? f.path, f.name))).filter((f) => f !== 'sw.js' && !f.endsWith('.txt'));
const odd = [...there.filter((f) => !files.includes(f)), ...files.filter((f) => !there.includes(f))];
if (odd.length) { console.error('sw.js and the folder do not list the same files:', odd.join(', ')); process.exit(1); }

const sha256 = (b) => createHash('sha256').update(b).digest();
const version = sha256(Buffer.concat(files.map((f) => sha256(fs.readFileSync(path.join(root, f)))))).toString('hex').slice(0, 8);
if (!/const VERSION = '\w+';/.test(source)) throw new Error('No VERSION in sw.js');
fs.writeFileSync(at, source.replace(/const VERSION = '\w+';/, `const VERSION = '${version}';`));
console.log(version);
