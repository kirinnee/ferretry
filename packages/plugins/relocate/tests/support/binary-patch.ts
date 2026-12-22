import { deflateSync } from 'node:zlib';

/** A binary patch in git's actual wire format, for tests that need git's own bytes without git. */
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~';
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Git's base85 transport of one deflated payload, in the actual binary-patch wire format. */
function transport(payload: Uint8Array): string {
  const compressed = deflateSync(payload);
  const lines: string[] = [];
  for (let offset = 0; offset < compressed.length; offset += 52) {
    const part = compressed.subarray(offset, offset + 52);
    let line = String.fromCharCode(part.length <= 26 ? 64 + part.length : 70 + part.length);
    for (let at = 0; at < part.length; at += 4) {
      let word = 0;
      for (let i = 0; i < 4; i++) word = word * 256 + (part[at + i] ?? 0);
      let encoded = '';
      for (let i = 0; i < 5; i++) {
        encoded = ALPHABET[word % 85] + encoded;
        word = Math.floor(word / 85);
      }
      line += encoded;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export const OLD = '1'.repeat(40);
export const NEW = '2'.repeat(40);
/** A binary patch with the two directions git writes: forward first, then the reverse. */
export const patchOf = (
  directions: readonly (readonly ['literal' | 'delta', Uint8Array])[],
  options: { readonly header?: string; readonly old?: string } = {},
) =>
  bytes(
    `${options.header ?? 'diff --git a/asset.bin b/asset.bin'}\nindex ${options.old ?? OLD}..${NEW}\nGIT binary patch\n${directions
      .map(([kind, data]) => `${kind} ${String(data.length)}\n${transport(data)}\n\n`)
      .join('')}\n`,
  );
