import { screenIdOf, type AgentRunMark, type TranscriptItem } from './transcript-entries.ts';

export interface TranscriptSettledPiece {
  readonly id: string;
  readonly items: readonly TranscriptItem[];
  readonly runs: readonly (AgentRunMark | undefined)[];
}
const same = (a: TranscriptItem | undefined, b: TranscriptItem | undefined): boolean =>
  a?.entry === b?.entry && a?.previous === b?.previous && a?.answered === b?.answered;
const sameRun = (a: AgentRunMark | undefined, b: AgentRunMark | undefined): boolean =>
  a?.role === b?.role && a?.end === b?.end && a?.open === b?.open;

/** How many rows one piece holds. Few, for an opening draws whole pieces: with 32 it drew up to 64 rows where 20 fill a phone. */
const PIECE_ROWS = 16;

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
    /** The pieces this pass opened. A piece's id is its key on screen: opened twice, it would leave copies of its rows behind. */
    const opened = new Set(pieces.map(piece => piece.id));
    const open = (wanted: string) => {
      let id = wanted;
      while (opened.has(id)) id = `${id}+`;
      opened.add(id);
      return { id, items: [], runs: [] };
    };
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
      const row = screenIdOf(item.entry);
      const owner = this.#owner.get(row);
      // Rows that landed above this one filled its piece, and it is closed: this row goes on with what is open now.
      const known = owner !== undefined && owner !== part?.id && opened.has(owner) ? undefined : owner;
      if (
        part !== undefined &&
        ((known !== undefined && known !== part.id) || (known === undefined && part.items.length >= PIECE_ROWS))
      )
        flush();
      part ??= open(known ?? row);
      part.items.push(item);
      part.runs.push(runs[index]);
      this.#owner.set(row, part.id);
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
