import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextRepeat, ContextUnreferenced } from '../../../contract/index.ts';
import type { FoldSnapshot } from './fold-state.ts';

/** The repeated files one answer names (the largest by what the repeats added), and the large unread results. */
export const REPEATS_SHOWN = 12;
export const UNREFERENCED_SHOWN = 8;
/** The turns one repeat names as evidence. */
const EVIDENCE_SHOWN = 8;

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
}

/**
 * THE SAME FILE READ AGAIN, across a pack. A file is the same file when its whole path hashed to the same key (Conversation's
 * read), not when its name matches. `extra` is what every read after the first added (estimated: the mean result of that file
 * times the reads beyond one); `avoidable` is the part of it that came within ONE stretch of one ferret's context, where the
 * earlier read was still there to use; a read after a compaction, or in another ferret, starts a context over and is not counted
 * as avoidable. Pure; the folds are read, not changed.
 */
export function repeatsOf(sources: readonly Source[]): RepeatsAnswer {
  const files = new Map<
    string,
    {
      label: string;
      reads: number;
      tokens: number;
      avoidable: number;
      ferrets: Set<string>;
      turns: { ferret: FerretId; turn: number }[];
    }
  >();
  let partial = false;
  const unreferenced: ContextUnreferenced[] = [];
  for (const { id, fold } of sources) {
    if (fold.readsDropped > 0) partial = true;
    for (const row of Object.values(fold.reads)) {
      const file = files.get(row.key) ?? {
        label: row.label,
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
      for (const turn of row.turns) if (file.turns.length < EVIDENCE_SHOWN) file.turns.push({ ferret: id, turn });
      files.set(row.key, file);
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
        label: file.label,
        times: file.reads,
        ferrets: file.ferrets.size,
        extra: { tokens: Math.round((file.tokens * (file.reads - 1)) / file.reads), estimated: true },
        avoidable: { tokens: Math.round(file.avoidable), estimated: true },
        turns: file.turns,
      }),
    )
    .sort((a, b) => b.extra.tokens - a.extra.tokens || a.label.localeCompare(b.label));
  return {
    repeats: repeated.slice(0, REPEATS_SHOWN),
    repeatsTotal: repeated.length,
    avoidable: repeated.reduce((sum, file) => sum + file.avoidable.tokens, 0),
    partial,
    unreferenced: unreferenced
      .sort((a, b) => b.tokens.tokens - a.tokens.tokens || a.label.localeCompare(b.label))
      .slice(0, UNREFERENCED_SHOWN),
  };
}
