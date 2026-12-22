import type { TranslatorOutput } from '../../../contract/index.ts';

/**
 * The ONE boundary for harness-chosen ids (a record id, the record a gap stands in for, and the tool call id that is
 * correlated). A transcript's author chooses these strings, and any string is possible, a lone surrogate included. Canonical
 * JSON refuses one and SQLite turns every one into U+FFFD, so a raw broken id would either throw inside the log writer or make
 * two different ids one row. A broken id is therefore replaced here, BEFORE masking, digests and SQL, by a plain-text id that
 * spells its UTF-16 code units in hex: lossless (two different broken ids stay two ids) and total. A well-formed id is returned
 * untouched, byte for byte.
 *
 * Declared residual: a well-formed id that is spelled exactly like the encoding of a broken one would share its row. Both come
 * from the same ferret's own transcript, so it can only confuse that ferret's rows with each other.
 */
export const BROKEN_ID_PREFIX = 'wf-u16:';

export const wellFormedId = (id: string): string =>
  id.isWellFormed()
    ? id
    : BROKEN_ID_PREFIX +
      Array.from({ length: id.length }, (_, index) => id.charCodeAt(index).toString(16).padStart(4, '0')).join('');

/** One translator output with every id it names well formed; the same object when none needed a change. */
export function wellFormedOutput(out: TranslatorOutput): TranslatorOutput {
  const broken =
    out.records.some(record => !record.recordId.isWellFormed()) ||
    out.proofs.some(proof => !proof.recordId.isWellFormed()) ||
    out.gaps.some(gap => gap.filledBy !== undefined && !gap.filledBy.isWellFormed());
  if (!broken) return out;
  return {
    ...out,
    records: out.records.map(record => ({ ...record, recordId: wellFormedId(record.recordId) })),
    proofs: out.proofs.map(proof => ({ ...proof, recordId: wellFormedId(proof.recordId) })),
    gaps: out.gaps.map(gap => (gap.filledBy === undefined ? gap : { ...gap, filledBy: wellFormedId(gap.filledBy) })),
  };
}
