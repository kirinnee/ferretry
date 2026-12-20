import { parseSlashCommandText } from '../composer/slash-commands.ts';
import { conversationEntries, type ChatLogRow } from './conversation-rows.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

interface Piece {
  readonly start: number;
  readonly rows: readonly ChatLogRow[];
  readonly entries: readonly TranscriptEntry[];
}

/** A user opener resets hand-off interpretation and closes the preceding tool run. */
const opens = (row: ChatLogRow): boolean =>
  row.kind === 'user' && (row.text ?? '') !== '' && parseSlashCommandText(row.text ?? '') === null;
const callKey = (row: ChatLogRow): string | undefined =>
  row.tool === undefined ? undefined : JSON.stringify([row.source?.identity, row.tool.id]);

/** Settled turns keep their projection. Only changed pieces and the open tail are interpreted again. */
export class ConversationProjection {
  #rows: readonly ChatLogRow[] = [];
  #pieces: readonly Piece[] = [];
  #entries: readonly TranscriptEntry[] = [];

  project(rows: readonly ChatLogRow[]): readonly TranscriptEntry[] {
    if (rows === this.#rows) return this.#entries;
    let same = 0;
    while (same < rows.length && rows[same] === this.#rows[same]) same++;
    if (same === rows.length && same === this.#rows.length) return this.#entries;
    let cut = this.#pieces.findIndex((piece, index) => (this.#pieces[index + 1]?.start ?? Infinity) > same);
    if (cut < 0) cut = 0;
    // Late results may amend a call in a settled piece. Reopen its piece rather than drawing an orphan.
    const keys = new Set(
      [...rows.slice(same), ...this.#rows.slice(same)].filter(row => row.kind === 'tool-result').map(callKey),
    );
    if (keys.size > 0) {
      const owner = this.#pieces.findIndex(piece =>
        piece.rows.some(row => row.kind === 'tool-call' && keys.has(callKey(row))),
      );
      if (owner >= 0) cut = Math.min(cut, owner);
    }
    const start = this.#pieces[cut]?.start ?? 0;
    const kept = this.#pieces.slice(0, cut);
    const groups: { start: number; rows: ChatLogRow[] }[] = [];
    const calls = new Map<string, number>();
    let current = { start, rows: [] as ChatLogRow[] };
    groups.push(current);
    for (let index = start; index < rows.length; index++) {
      const row = rows[index]!;
      if (current.rows.length > 0 && opens(row)) {
        current = { start: index, rows: [] };
        groups.push(current);
      }
      const key = callKey(row);
      if (row.kind === 'tool-call' && key !== undefined) calls.set(key, groups.length - 1);
      const owner = row.kind === 'tool-result' && key !== undefined ? calls.get(key) : undefined;
      (owner === undefined ? current : groups[owner]!).rows.push(row);
    }
    const old = new Map(this.#pieces.slice(cut).map(piece => [piece.rows[0]?.id, piece]));
    const pieces = [
      ...kept,
      ...groups.map(piece => {
        const known = old.get(piece.rows[0]?.id);
        const unchanged =
          known !== undefined &&
          known.rows.length === piece.rows.length &&
          piece.rows.every((row, index) => row === known.rows[index]);
        return { ...piece, entries: unchanged ? known.entries : conversationEntries(piece.rows) };
      }),
    ];
    this.#rows = rows;
    this.#pieces = pieces;
    this.#entries = pieces.flatMap(piece => piece.entries);
    return this.#entries;
  }
}
