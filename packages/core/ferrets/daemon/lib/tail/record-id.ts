import { createHash } from 'node:crypto';
import { RECORD_ID_MAX, type TranslatorOutput } from '../../../contract/index.ts';

/**
 * The ONE boundary for harness-chosen ids (a record id, the record a gap stands in for, the record a partial reply belongs to, and
 * the tool call id that is correlated). A transcript's author chooses these strings, and ANY string is possible: a lone surrogate
 * (canonical JSON refuses one and SQLite turns every one into U+FFFD, so two different ids would become one row) or a length no
 * wire accepts ({@link RECORD_ID_MAX}: one row of that id would stick its ferret's chat for good). Every id leaves this boundary
 * well formed and at most {@link RECORD_ID_MAX} characters, so it is the same text in the log, the proofs, the feed and the wire:
 *
 * - a well-formed id of at most {@link RECORD_ID_MAX} characters is returned untouched, byte for byte;
 * - a broken id becomes `wf-u16:` plus its UTF-16 code units in hex (lossless: two different broken ids stay two ids), or, when
 *   that hex is over {@link BROKEN_HEX_MAX} characters, `wf-u16:sha256:` plus the SHA-256 of the hex;
 * - a well-formed id over {@link RECORD_ID_MAX} becomes `wf-long:sha256:` plus the SHA-256 of the id.
 *
 * Declared residuals: a well-formed id spelled exactly like one of these encodings shares the row of the id it spells, and two
 * different ids with the same SHA-256 would share one; both come from the same ferret's own transcript, so only that ferret's rows
 * can be confused with each other. Proof KEYS are never changed here.
 */
export const BROKEN_ID_PREFIX = 'wf-u16:';
export const LONG_ID_PREFIX = 'wf-long:sha256:';
/** The longest hex spelling of a broken id kept whole; a longer one is replaced by its digest. */
export const BROKEN_HEX_MAX = 400;

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export const wellFormedId = (id: string): string => {
  if (id.isWellFormed()) return id.length <= RECORD_ID_MAX ? id : LONG_ID_PREFIX + sha256(id);
  const units = Array.from({ length: id.length }, (_, index) =>
    id.charCodeAt(index).toString(16).padStart(4, '0'),
  ).join('');
  return BROKEN_ID_PREFIX + (units.length <= BROKEN_HEX_MAX ? units : `sha256:${sha256(units)}`);
};

/** One translator output with every id it names well formed; the same object when none needed a change. */
export function wellFormedOutput(out: TranslatorOutput): TranslatorOutput {
  const fine = (id: string): boolean => wellFormedId(id) === id;
  const broken =
    out.records.some(record => !fine(record.recordId)) ||
    out.proofs.some(proof => !fine(proof.recordId)) ||
    out.gaps.some(gap => gap.filledBy !== undefined && !fine(gap.filledBy)) ||
    out.registers.some(op => op.register === 'partial' && op.value !== null && !fine(op.value.recordId));
  if (!broken) return out;
  return {
    ...out,
    records: out.records.map(record => ({ ...record, recordId: wellFormedId(record.recordId) })),
    proofs: out.proofs.map(proof => ({ ...proof, recordId: wellFormedId(proof.recordId) })),
    gaps: out.gaps.map(gap => (gap.filledBy === undefined ? gap : { ...gap, filledBy: wellFormedId(gap.filledBy) })),
    registers: out.registers.map(op =>
      op.register === 'partial' && op.value !== null
        ? { ...op, value: { ...op.value, recordId: wellFormedId(op.value.recordId) } }
        : op,
    ),
  };
}
