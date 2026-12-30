/**
 * THE MAC LIBRARY'S OWN ID, MADE FROM ITS CONTENT. The linker writes a random one (LC_UUID), so no two builds were the same file. This puts the first 16 bytes of the
 * SHA-256 of everything else in its place and renews the one page sum of the linker's ad-hoc signature that covers it: macOS checks that sum. Nothing else changes.
 *   node mac-id.mjs <file.dylib>
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [path] = process.argv.slice(2);
if (path === undefined) throw new Error('usage: node mac-id.mjs <file.dylib>');
const file = readFileSync(path);
const sha256 = bytes => createHash('sha256').update(bytes).digest();
if (file.readUInt32LE(0) !== 0xfeedfacf) throw new Error('not a 64-bit Mach-O file');

let id;
let signature;
for (let at = 32, left = file.readUInt32LE(16); left > 0; at += file.readUInt32LE(at + 4), left -= 1) {
  const command = file.readUInt32LE(at);
  if (command === 0x1b) id = at + 8;
  if (command === 0x1d) signature = file.readUInt32LE(at + 8);
}
if (id === undefined || signature === undefined) throw new Error('the library has no id or no signature');
file.fill(0, id, id + 16);
sha256(file.subarray(0, signature)).copy(file, id, 0, 16);

let renewed = 0;
for (let blob = 0; blob < file.readUInt32BE(signature + 8); blob += 1) {
  const directory = signature + file.readUInt32BE(signature + 12 + blob * 8 + 4);
  if (file.readUInt32BE(directory) !== 0xfade0c02) continue;
  if (file[directory + 36] !== 32 || file[directory + 37] !== 2) throw new Error('the signature is not SHA-256');
  const page = 2 ** (file[directory + 39]);
  const slot = Math.floor(id / page);
  const sum = sha256(file.subarray(slot * page, Math.min((slot + 1) * page, file.readUInt32BE(directory + 32))));
  sum.copy(file, directory + file.readUInt32BE(directory + 16) + slot * 32);
  renewed += 1;
}
if (renewed !== 1) throw new Error(`expected one signature, found ${String(renewed)}`);
writeFileSync(path, file);
