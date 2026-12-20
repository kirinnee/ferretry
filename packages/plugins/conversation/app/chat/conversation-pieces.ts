import type { ChatLogRow } from './conversation-rows.ts';

type Version = ChatLogRow['version'];
const compare = (a: Version, b: Version): number => a.epoch - b.epoch || a.seq - b.seq;
const touches = (a: Version, b: Version): boolean => a.epoch === b.epoch && a.seq + 1 >= b.seq;

/** Insert a proved contiguous page as a piece; preserve each untouched hole and split only holes it enters. */
export function insertConversationPiece(
  held: readonly ChatLogRow[],
  holes: ReadonlySet<string>,
  incoming: readonly ChatLogRow[],
) {
  const pieces: ChatLogRow[][] = [];
  const gaps: { left: ChatLogRow; right: ChatLogRow; row: ChatLogRow }[] = [];
  let run: ChatLogRow[] = [];
  for (const [index, row] of held.entries()) {
    if (!holes.has(row.id)) {
      run.push(row);
      continue;
    }
    const left = held[index - 1],
      right = held[index + 1];
    if (left !== undefined && right !== undefined) gaps.push({ left, right, row });
    if (run.length > 0) pieces.push(run);
    run = [];
  }
  if (run.length > 0) pieces.push(run);
  if (incoming.length > 0) pieces.push([...incoming]);
  pieces.sort((a, b) => compare(a[0]!.version, b[0]!.version));
  const joined: ChatLogRow[][] = [];
  for (const piece of pieces) {
    const previous = joined.at(-1);
    if (previous === undefined || !touches(previous.at(-1)!.version, piece[0]!.version)) {
      joined.push(piece);
      continue;
    }
    const rows = new Map([...previous, ...piece].map(row => [row.id, row]));
    joined[joined.length - 1] = [...rows.values()].sort((a, b) => compare(a.version, b.version));
  }
  const rows: ChatLogRow[] = [];
  const remaining: { readonly row: ChatLogRow; readonly afterId: string; readonly beforeId: string }[] = [];
  const used = new Set<string>();
  for (const piece of joined) {
    const left = rows.at(-1),
      right = piece[0]!;
    if (left !== undefined) {
      const old = gaps.find(
        gap =>
          !used.has(gap.row.id) &&
          compare(gap.left.version, left.version) <= 0 &&
          compare(right.version, gap.right.version) <= 0,
      );
      const gap = old?.row ?? {
        id: `gap:pieces:${left.id}:${right.id}`,
        version: right.version,
        kind: 'gap' as const,
        reason: 'reconnect' as const,
      };
      used.add(gap.id);
      rows.push(gap);
      remaining.push({ row: gap, afterId: left.id, beforeId: right.id });
    }
    rows.push(...piece);
  }
  return { rows, holes: remaining };
}
