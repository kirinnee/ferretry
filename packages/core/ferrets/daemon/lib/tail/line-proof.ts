/** The proof a saved transcript offset carries: what the last complete line before it was, so a later read can tell the file is still the one read. */
import { createHash } from 'node:crypto';

/** The most bytes before a saved offset (its last complete line) that are kept as a digest and re-read before that offset is trusted again. */
export const PROOF_BYTES = 4096;

/** The last complete line read up to a saved offset: how many bytes it is (at most {@link PROOF_BYTES}) and their SHA-256. */
export interface LineProof {
  readonly length: number;
  readonly digest: string;
}

export const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;

/** The digest of one run of bytes. */
const digestOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The proof of `consumed`, the bytes an ingest took up to the new offset: its last complete line, or the tail of a line still open. `undefined` for no bytes. */
export function lineProof(consumed: Uint8Array): LineProof | undefined {
  if (consumed.length === 0) return undefined;
  const lineStart =
    consumed.at(-1) === 10 && consumed.length > 1 ? consumed.lastIndexOf(10, consumed.length - 2) + 1 : 0;
  const last = consumed.subarray(Math.max(lineStart, consumed.length - PROOF_BYTES));
  return { length: last.length, digest: digestOf(last) };
}

/** Whether `found`, read again from `length` bytes before a saved offset, is what was read there: exactly those bytes, never a shorter read. */
export const matchesProof = (found: Uint8Array, proof: LineProof): boolean =>
  found.length === proof.length && digestOf(found) === proof.digest;
