import type { AgentRunMark, TranscriptItem } from './transcript-entries.ts';

export interface TranscriptSettledPiece {
  readonly id: string;
  readonly items: readonly TranscriptItem[];
  readonly runs: readonly (AgentRunMark | undefined)[];
}
const same = (a: TranscriptItem | undefined, b: TranscriptItem | undefined): boolean =>
  a?.entry === b?.entry && a?.previous === b?.previous && a?.answered === b?.answered;

/** Stable boundaries survive prepends and inserted ledger rows; only the open last piece grows. */
export class TranscriptPieces {
  #pieces: readonly TranscriptSettledPiece[] = [];
  project(
    items: readonly TranscriptItem[],
    runs: readonly (AgentRunMark | undefined)[],
  ): readonly TranscriptSettledPiece[] {
    const owner = new Map<string, string>();
    const prior = new Map(this.#pieces.map(piece => [piece.id, piece]));
    for (const piece of this.#pieces) for (const item of piece.items) owner.set(item.entry.id, piece.id);
    const pieces: TranscriptSettledPiece[] = [];
    let part: { id: string; items: TranscriptItem[]; runs: (AgentRunMark | undefined)[] } | undefined;
    const flush = () => {
      if (part === undefined) return;
      const old = prior.get(part.id);
      pieces.push(
        old !== undefined &&
          old.items.length === part.items.length &&
          part.items.every(
            (item, index) =>
              same(item, old.items[index]) &&
              part?.runs[index]?.role === old.runs[index]?.role &&
              part?.runs[index]?.end === old.runs[index]?.end,
          )
          ? old
          : part,
      );
      part = undefined;
    };
    for (const [index, item] of items.entries()) {
      const known = owner.get(item.entry.id);
      if (
        part !== undefined &&
        ((known !== undefined && known !== part.id) || (known === undefined && part.items.length >= 32))
      )
        flush();
      part ??= { id: known ?? item.entry.id, items: [], runs: [] };
      part.items.push(item);
      part.runs.push(runs[index]);
    }
    flush();
    this.#pieces = pieces;
    return pieces;
  }
}
