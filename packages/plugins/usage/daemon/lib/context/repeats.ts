import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEvidence, ContextRepeat, ContextUnreferenced } from '../../../contract/index.ts';
import type { FoldSnapshot } from './fold-state.ts';

/** The repeated files one answer names (the largest by what the repeats added), and the large unread results. */
export const REPEATS_SHOWN = 12;
export const UNREFERENCED_SHOWN = 8;
/** The turns one repeat names, and the reads the repeats answer cites as the evidence of its estimate. */
const EVIDENCE_SHOWN = 8;

const AGAIN = { file: 'read again', url: 'fetched again', command: 'run again' } as const;

interface Source {
  readonly id: FerretId;
  readonly fold: Pick<FoldSnapshot, 'reads' | 'readsDropped' | 'big'>;
}

export interface RepeatsAnswer {
  readonly repeats: readonly ContextRepeat[];
  /** Files read again, counting those the list left out. */
  readonly repeatsTotal: number;
  /** What every repeated file's avoidable reads added, counting those the list left out (estimated tokens). */
  readonly avoidable: number;
  /** A table filled up and dropped its smallest rows: the list is a floor. */
  readonly partial: boolean;
  readonly unreferenced: readonly ContextUnreferenced[];
  /**
   * The reads that EARNED `avoidable`: every read after the first of one stretch of context, the largest file's first, with
   * what it returned. Reads of a file that never repeated, and repeats across a compaction or another ferret, are not here.
   */
  readonly earned: readonly ContextEvidence[];
  /** Every such read, counting those `earned` left out. */
  readonly earnedTotal: number;
}

/**
 * THE SAME READ AGAIN, across a pack: a part of a file (path AND range), a URL, or a command that only reads. It is the same
 * read when what it acted on, whole, hashed to the same key (Conversation's read), not when its name matches; a read that
 * failed is not a read, and a command that changes anything never gets here. `extra` is what every read after the first added (estimated: the mean result of that file
 * times the reads beyond one); `avoidable` is the part of it that came within ONE stretch of one ferret's context, where the
 * earlier read was still there to use; a read after a compaction, or in another ferret, starts a context over and is not counted
 * as avoidable. Pure; the folds are read, not changed.
 */
export function repeatsOf(sources: readonly Source[]): RepeatsAnswer {
  const files = new Map<
    string,
    {
      label: string;
      kind: ContextRepeat['kind'];
      reads: number;
      tokens: number;
      avoidable: number;
      ferrets: Set<string>;
      turns: { ferret: FerretId; turn: number }[];
    }
  >();
  let partial = false;
  const groups: { avoidable: number; label: string; items: ContextEvidence[]; total: number }[] = [];
  const unreferenced: ContextUnreferenced[] = [];
  for (const { id, fold } of sources) {
    if (fold.readsDropped > 0) partial = true;
    for (const row of Object.values(fold.reads)) {
      const file = files.get(row.key) ?? {
        label: row.label,
        kind: row.kind,
        reads: 0,
        tokens: 0,
        avoidable: 0,
        ferrets: new Set<string>(),
        turns: [],
      };
      file.reads += row.count;
      file.tokens += row.tokens;
      file.avoidable += row.count > 1 ? (row.tokens * (row.count - 1)) / row.count : 0;
      file.ferrets.add(id);
      for (const read of row.reads)
        if (file.turns.length < EVIDENCE_SHOWN) file.turns.push({ ferret: id, turn: read.turn });
      files.set(row.key, file);
      if (row.count > 1) {
        const first = row.reads[0]?.turn ?? 0;
        groups.push({
          avoidable: (row.tokens * (row.count - 1)) / row.count,
          label: row.label,
          total: row.count - 1,
          items: row.reads.slice(1).map(read => ({
            ferret: id,
            turn: read.turn,
            detail:
              `${row.label} ${AGAIN[row.kind]}; first read at turn ${String(first)} and still in the context.`.slice(
                0,
                300,
              ),
            tokens: { tokens: read.tokens, estimated: true },
          })),
        });
      }
    }
    for (const big of fold.big)
      if (!big.touched)
        unreferenced.push({
          ferret: id,
          turn: big.turn,
          label: big.label,
          tokens: { tokens: big.tokens, estimated: true },
        });
  }
  const repeated = [...files.values()]
    .filter(file => file.reads > 1)
    .map(
      (file): ContextRepeat => ({
        kind: file.kind,
        label: file.label,
        times: file.reads,
        ferrets: file.ferrets.size,
        extra: { tokens: Math.round((file.tokens * (file.reads - 1)) / file.reads), estimated: true },
        avoidable: { tokens: Math.round(file.avoidable), estimated: true },
        turns: file.turns,
      }),
    )
    .sort((a, b) => b.extra.tokens - a.extra.tokens || a.label.localeCompare(b.label));
  groups.sort((a, b) => b.avoidable - a.avoidable || a.label.localeCompare(b.label));
  return {
    earned: groups.flatMap(group => group.items).slice(0, EVIDENCE_SHOWN),
    earnedTotal: groups.reduce((sum, group) => sum + group.total, 0),
    repeats: repeated.slice(0, REPEATS_SHOWN),
    repeatsTotal: repeated.length,
    avoidable: repeated.reduce((sum, file) => sum + file.avoidable.tokens, 0),
    partial,
    unreferenced: unreferenced
      .sort((a, b) => b.tokens.tokens - a.tokens.tokens || a.label.localeCompare(b.label))
      .slice(0, UNREFERENCED_SHOWN),
  };
}
