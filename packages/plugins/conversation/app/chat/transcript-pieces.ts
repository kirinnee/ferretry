import { screenIdOf, type AgentRunMark, type TranscriptItem } from './transcript-entries.ts';

export interface TranscriptSettledPiece {
  readonly id: string;
  readonly items: readonly TranscriptItem[];
  readonly runs: readonly (AgentRunMark | undefined)[];
}
const same = (a: TranscriptItem | undefined, b: TranscriptItem | undefined): boolean =>
  a?.entry === b?.entry && a?.previous === b?.previous && a?.answered === b?.answered;
const sameRun = (a: AgentRunMark | undefined, b: AgentRunMark | undefined): boolean =>
  a?.role === b?.role && a?.end === b?.end;

/** Stable boundaries survive prepends and inserted ledger rows; only the open last piece grows. */
export class TranscriptPieces {
  #pieces: readonly TranscriptSettledPiece[] = [];
  #items: readonly TranscriptItem[] = [];
  #runs: readonly (AgentRunMark | undefined)[] = [];
  readonly #owner = new Map<string, string>();
  project(
    items: readonly TranscriptItem[],
    runs: readonly (AgentRunMark | undefined)[],
  ): readonly TranscriptSettledPiece[] {
    let unchanged = 0;
    while (
      unchanged < items.length &&
      same(items[unchanged], this.#items[unchanged]) &&
      sameRun(runs[unchanged], this.#runs[unchanged])
    )
      unchanged++;
    if (unchanged === items.length && items.length === this.#items.length) return this.#pieces;
    let cut = 0,
      start = 0;
    while (cut < this.#pieces.length && start + this.#pieces[cut]!.items.length <= unchanged) {
      start += this.#pieces[cut]!.items.length;
      cut++;
    }
    const prior = new Map(this.#pieces.slice(cut).map(piece => [piece.id, piece]));
    const pieces: TranscriptSettledPiece[] = [...this.#pieces.slice(0, cut)];
    let part: { id: string; items: TranscriptItem[]; runs: (AgentRunMark | undefined)[] } | undefined;
    const flush = () => {
      if (part === undefined) return;
      const old = prior.get(part.id);
      pieces.push(
        old !== undefined &&
          old.items.length === part.items.length &&
          part.items.every((item, index) => same(item, old.items[index]) && sameRun(part?.runs[index], old.runs[index]))
          ? old
          : part,
      );
      part = undefined;
    };
    for (let index = start; index < items.length; index++) {
      const item = items[index]!;
      const known = this.#owner.get(screenIdOf(item.entry));
      if (
        part !== undefined &&
        ((known !== undefined && known !== part.id) || (known === undefined && part.items.length >= 32))
      )
        flush();
      part ??= { id: known ?? screenIdOf(item.entry), items: [], runs: [] };
      part.items.push(item);
      part.runs.push(runs[index]);
      this.#owner.set(screenIdOf(item.entry), part.id);
    }
    flush();
    this.#pieces = pieces;
    this.#items = items;
    this.#runs = runs;
    if (this.#owner.size > items.length * 2 + 64) {
      this.#owner.clear();
      for (const piece of pieces) for (const item of piece.items) this.#owner.set(screenIdOf(item.entry), piece.id);
    }
    return pieces;
  }
}
