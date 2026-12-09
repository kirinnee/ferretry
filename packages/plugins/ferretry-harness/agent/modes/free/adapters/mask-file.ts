// Written for Ferretry. A command's output file is read back by the model (and by `cat`), so a secret value in it is replaced
// in place, after the command ends, before anything reads it.
import { closeSync, fstatSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { Masker } from '../../../tools/mask.ts';

const CHUNK_BYTES = 1 << 20;

/**
 * Rewrite `path` with every secret value replaced by `[redacted:NAME]`, reading it in chunks (a value split across two chunks
 * is still caught). A file with nothing to redact is left byte-for-byte as it was. Only the bytes the file held when it was
 * opened are read: a writer that is still appending (or a file that never ends, like a device) cannot keep this loop going.
 */
export function maskFile(path: string, mask: Masker): void {
  const tmp = `${path}.masked`;
  const input = openSync(path, 'r');
  const output = openSync(tmp, 'w', 0o600);
  let changed = false;
  try {
    const size = fstatSync(input).size;
    const decoder = new StringDecoder('utf8');
    const stream = mask.stream();
    const emit = (text: string): void => {
      if (text === '') return;
      if (text.includes('[redacted:')) changed = true;
      writeSync(output, text);
    };
    const buffer = Buffer.alloc(CHUNK_BYTES);
    for (let left = size; left > 0; ) {
      const n = readSync(input, buffer, 0, Math.min(CHUNK_BYTES, left), null);
      if (n === 0) break;
      left -= n;
      emit(stream.push(decoder.write(buffer.subarray(0, n))));
    }
    emit(stream.push(decoder.end()));
    emit(stream.flush());
  } finally {
    closeSync(input);
    closeSync(output);
  }
  if (changed) renameSync(tmp, path);
  else rmSync(tmp, { force: true });
}
