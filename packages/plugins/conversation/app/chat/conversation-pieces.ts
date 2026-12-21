import { conversationCursor, rowCoordinates, type ChatLogRow } from './conversation-rows.ts';
import { restoreConversationPlaces, splitConversationPlaces } from './conversation-places.ts';

type Version = ChatLogRow['version'];
const compare = (a: Version, b: Version): number => a.epoch - b.epoch || a.seq - b.seq;
const touches = (a: Version, b: Version): boolean => a.epoch === b.epoch && a.seq + 1 >= b.seq;
const coordinateKey = (row: ChatLogRow): string | undefined => {
  const version = rowCoordinates(row).version;
  return version === undefined ? undefined : `${version.epoch}.${version.seq}`;
};

/** Merge ordered runs without sorting or indexing the settled prefix on every live arrival. */
function mergeRows(
  a: readonly ChatLogRow[],
  b: readonly ChatLogRow[],
  incoming: ReadonlyMap<string, ChatLogRow>,
): ChatLogRow[] {
  let low = 0,
    high = a.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compare(a[middle]!.version, b[0]!.version) < 0) low = middle + 1;
    else high = middle;
  }
  const rows = a.slice(0, low);
  let left = low,
    right = 0;
  while (left < a.length && right < b.length) {
    const x = a[left]!,
      y = b[right]!;
    const order = compare(x.version, y.version);
    const key = coordinateKey(x);
    if ((key !== undefined && key === coordinateKey(y)) || x.id === y.id) {
      const newest = key === undefined ? undefined : incoming.get(key);
      let chosen =
        x.damaged === undefined && y.damaged !== undefined
          ? x
          : y.damaged === undefined && x.damaged !== undefined
            ? y
            : (newest ?? y);
      if (x.damaged !== undefined && y.damaged !== undefined) {
        const id = chosen.damaged?.id ?? x.damaged.id ?? y.damaged.id;
        chosen = {
          ...chosen,
          id: id ?? chosen.id,
          damaged: { ...x.damaged, ...y.damaged, ...(id === undefined ? {} : { id }) },
        };
      }
      rows.push(chosen);
      left++;
      right++;
    } else if (order <= 0) {
      rows.push(x);
      left++;
    } else {
      rows.push(y);
      right++;
    }
  }
  rows.push(...a.slice(left), ...b.slice(right));
  return rows;
}

/** One ordered piece merge for live windows, pages and search. Each supplied page proves its own interval. */
export function insertConversationPiece(
  held: readonly ChatLogRow[],
  holes: ReadonlySet<string>,
  incoming: readonly ChatLogRow[],
) {
  const heldPlaces = splitConversationPlaces(held, holes);
  const newPlaces = splitConversationPlaces(incoming, new Set());
  held = heldPlaces.rows;
  incoming = newPlaces.rows;
  const pieces: (readonly ChatLogRow[])[] = [];
  const gaps: { left: ChatLogRow; right: ChatLogRow; row: ChatLogRow }[] = [];
  let start = 0;
  for (let index = 0; index < held.length; index++) {
    const row = held[index]!;
    if (!holes.has(row.id)) continue;
    const left = held[index - 1],
      right = held[index + 1];
    if (left !== undefined && right !== undefined) gaps.push({ left, right, row });
    if (index > start) pieces.push(held.slice(start, index));
    start = index + 1;
  }
  if (start < held.length) pieces.push(start === 0 ? held : held.slice(start));
  if (incoming.length > 0) pieces.push(incoming);
  pieces.sort((a, b) => compare(a[0]!.version, b[0]!.version));
  const newest = new Map(
    incoming.flatMap(row => {
      const key = coordinateKey(row);
      return key === undefined ? [] : [[key, row] as const];
    }),
  );
  const joined: (readonly ChatLogRow[])[] = [];
  for (const piece of pieces) {
    const previous = joined.at(-1);
    if (previous === undefined || !touches(previous.at(-1)!.version, piece[0]!.version)) joined.push(piece);
    else joined[joined.length - 1] = mergeRows(previous, piece, newest);
  }
  const rows: ChatLogRow[] = [];
  const remaining: {
    readonly row: ChatLogRow;
    readonly after: ReturnType<typeof conversationCursor>;
    readonly before: ReturnType<typeof conversationCursor>;
  }[] = [];
  const used = new Set<string>();
  let previous: readonly ChatLogRow[] | undefined;
  for (const piece of joined) {
    const left = previous?.at(-1),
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
      remaining.push({
        row: gap,
        after: conversationCursor(previous!, 'after'),
        before: conversationCursor(piece, 'before'),
      });
    }
    rows.push(...piece);
    previous = piece;
  }
  return {
    rows: restoreConversationPlaces(
      rows,
      heldPlaces.places,
      newPlaces.places,
      incoming,
      new Set(remaining.map(gap => gap.row.id)),
    ),
    holes: remaining,
  };
}
