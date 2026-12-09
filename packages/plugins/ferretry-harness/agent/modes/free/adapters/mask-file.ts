// Written for Ferretry. A command's output file is read back by the model (and by `cat`), so a secret value in it is replaced
// in place, after the command ends, before anything reads it.
import { closeSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { Masker } from '../../../tools/mask.ts';

const CHUNK_BYTES = 1 << 20;

/**
 * Rewrite `path` with every secret value replaced by `[redacted:NAME]`, reading it in chunks (a value split across two chunks
 * is still caught). A file with nothing to redact is left byte-for-byte as it was.
 */
export function maskFile(path: string, mask: Masker): void {
  const tmp = `${path}.masked`;
  const input = openSync(path, 'r');
  const output = openSync(tmp, 'w', 0o600);
  let changed = false;
  try {
    const decoder = new StringDecoder('utf8');
    const stream = mask.stream();
    const emit = (text: string): void => {
      if (text === '') return;
      if (text.includes('[redacted:')) changed = true;
      writeSync(output, text);
    };
    const buffer = Buffer.alloc(CHUNK_BYTES);
    for (
      let n = readSync(input, buffer, 0, CHUNK_BYTES, null);
      n > 0;
      n = readSync(input, buffer, 0, CHUNK_BYTES, null)
    ) {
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
