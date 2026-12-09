/**
 * The kernel-bound `Redaction` (§7.3): today's `SecretRedactor.batch` as the one read-scoped redactor every reader
 * shares, owner and ferret alike.
 *
 * ONE OPEN PER READ. `read(fn)` opens the masks once, hands `fn` a {@link RedactionScope} over them and revokes it
 * when `fn` settles. The VAULT's values are never among what it opens: they are matched by the vault's shared keyed
 * matcher (digests only, one per vault version). What the read does hold as plaintext — contributed logins and 2FA
 * seeds, typed values — lives exactly as long as that one read (S20 for those). There is no state on this object.
 *
 * IT FAILS CLOSED (S19). A source that cannot open rejects before `fn` runs, so the read refuses (a stream closes)
 * rather than serving unmasked text. A scope used after its read returned throws rather than masking with values
 * the daemon has let go of.
 *
 * The three shapes a reader needs:
 * - `text`: every known value replaced by `[redacted:NAME]` (S18), longest first.
 * - `cells`: same-width `*` over exactly the matched cells, the grid's shape untouched; the rows are matched as one
 *   run so a value wrapped across rows is masked in each row.
 * - `lines`: the same over plain lines, each line keeping its length.
 *
 * Masking is a UNION over every source: the vault, and whatever else is composed in through `combinedValues` (the
 * input redaction window is added there by the input half; I102). Overlapping matches merge, and each run is
 * replaced once.
 */

import type { CellGrid, Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { coverageOf, mergeRanges, type TextRange } from './policy.ts';
import { maskSourcesOf, scrubValues, type MaskInput, type OpenedMasks, type Scrub } from './redaction.ts';

/**
 * The most characters `lines` takes, joined. It is synchronous and cannot hand the event loop back, and an agent can flood
 * a text with a key's public prefix so that every copy costs an HMAC; 64 KiB of that is a few milliseconds. More than this
 * is a programming error (a caller with a large text uses `linesAsync`), so it throws instead of passing it on.
 */
const SYNC_LINES_LIMIT = 64 * 1024;

export class VaultRedaction implements Redaction {
  constructor(
    private readonly source: MaskInput,
    private readonly compose: (scrub: Scrub) => Scrub = scrub => scrub,
  ) {}

  async read<T>(fn: (scope: RedactionScope) => T | Promise<T>): Promise<T> {
    let opened: OpenedMasks | undefined = await maskSourcesOf(this.source).open();
    const current = (): OpenedMasks => {
      if (opened === undefined) throw new Error('a redaction scope was used after the read that opened it ended');
      return opened;
    };
    const scrub = this.compose(scrubValues(current));
    try {
      return await fn({
        holdsEncodedValue: (bytes, minimumValueLength, wideOnly) =>
          scrub.holdsEncodedValue(bytes, minimumValueLength, wideOnly),
        secretNamesIn: async bytes => {
          const { transient, matchers } = current();
          const haystack = Buffer.from(bytes);
          const names = new Set<string>(
            [...transient]
              .filter(([, value]) => value !== '' && haystack.includes(Buffer.from(value)))
              .map(([name]) => name),
          );
          for (const matcher of matchers) for (const name of await matcher.namesIn(bytes)) names.add(name);
          return [...names];
        },
        text: text => {
          current();
          return scrub.text(text);
        },
        cells: grid => maskGrid(grid, [], text => scrub.cover(text)),
        lines: (lines, minimumValueLength) =>
          maskLines(lines, [], text => {
            if (text.length > SYNC_LINES_LIMIT)
              throw new Error(`${text.length} characters are too large for the synchronous lines; use linesAsync`);
            return scrub.cover(text, undefined, minimumValueLength);
          }),
        linesAsync: async (lines, minimumValueLength) =>
          await maskLinesAsync(lines, text => scrub.coverAsync(text, undefined, minimumValueLength)),
        // The digest of what this scope masks, typed values included, so a caller may keep a verdict until it moves.
        fingerprint: () => {
          current();
          return scrub.fingerprint();
        },
      });
    } finally {
      // Revoked, so a scope that escaped its read holds nothing.
      opened = undefined;
    }
  }
}

/**
 * Every character of `text` inside `ranges` replaced by `*`, so the text keeps its length.
 *
 * LINEAR in the text and the ranges together: the ranges are merged first (sorted, disjoint), so one pass walks
 * them in step with the text. A screen dense with matches costs no more than its length; checking every range at
 * every character made a busy 200×2000 screen take minutes, synchronously, inside a read.
 */
function starred(text: string, ranges: readonly TextRange[]): string {
  let out = '';
  let at = 0;
  for (const range of mergeRanges(ranges)) {
    const start = Math.max(range.start, at);
    const end = Math.min(range.end, text.length);
    if (start >= end) continue;
    out += text.slice(at, start) + '*'.repeat(end - start);
    at = end;
  }
  return out + text.slice(at);
}

/** Lines matched as one run (a wrapped value spans the join), then cut back into lines of their own lengths. */
export function maskLines(
  lines: readonly string[],
  needles: readonly string[],
  cover: (text: string) => readonly TextRange[] = text => coverageOf(text, needles),
): readonly string[] {
  const joined = lines.join('');
  return carved(lines, joined, cover(joined));
}

/** {@link maskLines} with a cover that hands the event loop back: for lines too large for the synchronous one. */
async function maskLinesAsync(
  lines: readonly string[],
  cover: (text: string) => Promise<readonly TextRange[]>,
): Promise<readonly string[]> {
  const joined = lines.join('');
  return carved(lines, joined, await cover(joined));
}

function carved(lines: readonly string[], joined: string, ranges: readonly TextRange[]): readonly string[] {
  if (ranges.length === 0) return lines;
  const masked = starred(joined, ranges);
  const out: string[] = [];
  let offset = 0;
  for (const line of lines) {
    out.push(masked.slice(offset, offset + line.length));
    offset += line.length;
  }
  return out;
}

/** Cells matched over the whole grid read row by row; each matched cell becomes `*` of the same width. */
export function maskGrid(
  grid: CellGrid,
  needles: readonly string[],
  cover: (text: string) => readonly TextRange[] = text => coverageOf(text, needles),
): CellGrid {
  const flat: { readonly row: number; readonly cell: number; readonly start: number }[] = [];
  let text = '';
  grid.rows.forEach((row, rowIndex) => {
    row.forEach((cell, cellIndex) => {
      flat.push({ row: rowIndex, cell: cellIndex, start: text.length });
      text += cell;
    });
  });
  const ranges = cover(text);
  if (ranges.length === 0) return grid;
  const all = starred(text, ranges);
  const rows = grid.rows.map(row => [...row]);
  for (const entry of flat) {
    const cell = rows[entry.row]?.[entry.cell] ?? '';
    const masked = all.slice(entry.start, entry.start + cell.length);
    if (masked !== cell) (rows[entry.row] as string[])[entry.cell] = masked;
  }
  return { columns: grid.columns, rows };
}
