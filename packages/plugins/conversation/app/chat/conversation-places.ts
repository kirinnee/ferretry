import { rowCoordinates, type ChatLogRow } from './conversation-rows.ts';

type Version = ChatLogRow['version'];
interface Place {
  readonly key: string;
  readonly row: ChatLogRow;
  readonly token: string | undefined;
  readonly left: Version | undefined;
  readonly right: Version | undefined;
  readonly ordinal: number;
  readonly fromRight: number | undefined;
}
const compare = (a: Version, b: Version): number => a.epoch - b.epoch || a.seq - b.seq;
const keyOf = (version: Version): string => `${version.epoch}.${version.seq}`;
const boundsOf = ({ left, right, ordinal, fromRight }: Place) => {
  const low =
    left === undefined
      ? right === undefined
        ? undefined
        : { ...right, seq: right.seq - (fromRight ?? ordinal) }
      : { ...left, seq: left.seq + ordinal };
  const high = right === undefined ? low : { ...right, seq: right.seq - (fromRight ?? 1) };
  return { low, high };
};
const samePlace = (a: Place, b: Place): boolean => {
  if (a.token !== undefined && a.token === b.token) return true;
  const aId = rowCoordinates(a.row).id,
    bId = rowCoordinates(b.row).id;
  if (aId !== undefined && bId !== undefined) return aId === bId;
  return (
    a.key === b.key ||
    (a.left !== undefined && b.left !== undefined && compare(a.left, b.left) === 0 && a.ordinal === b.ordinal) ||
    (a.right !== undefined && b.right !== undefined && compare(a.right, b.right) === 0 && a.fromRight === b.fromRight)
  );
};

/** A placeholder with no coordinates belongs between its proved neighbours, never at a fabricated version. */
export function splitConversationPlaces(rows: readonly ChatLogRow[], holes: ReadonlySet<string>) {
  if (!rows.some(row => row.damaged !== undefined && row.damaged.version === undefined))
    return { rows, places: [] as Place[] };
  const next: (Version | undefined)[] = [];
  const fromRight: (number | undefined)[] = [];
  let following: Version | undefined;
  let distance = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    next[i] = following;
    if (!holes.has(rows[i]!.id)) {
      const version = rowCoordinates(rows[i]!).version;
      fromRight[i] = following === undefined ? undefined : distance + 1;
      if (version === undefined) distance++;
      else {
        following = version;
        distance = 0;
      }
    }
  }
  const ordered: ChatLogRow[] = [],
    places: Place[] = [];
  let left: Version | undefined,
    ordinal = 0;
  for (const [index, row] of rows.entries()) {
    const version = rowCoordinates(row).version;
    if (version !== undefined) {
      ordered.push(row);
      if (!holes.has(row.id)) {
        left = version;
        ordinal = 0;
      }
      continue;
    }
    ordinal++;
    const right = next[index];
    const key = `${left === undefined ? (right === undefined ? 'unpositioned' : `before:${keyOf(right)}`) : `after:${keyOf(left)}`}:${ordinal}`;
    places.push({
      key,
      row: rowCoordinates(row).id === undefined ? { ...row, id: `gap:unreadable:place:${key}` } : row,
      token: row.damagedToken,
      left,
      right,
      ordinal,
      fromRight: fromRight[index],
    });
  }
  return { rows: ordered, places };
}

/** A contiguous page replaces unproved positions only when it covers their surrounding interval. */
export function restoreConversationPlaces(
  rows: ChatLogRow[],
  held: readonly Place[],
  incoming: readonly Place[],
  page: readonly ChatLogRow[],
  holes: ReadonlySet<string>,
) {
  if (held.length === 0 && incoming.length === 0) return rows;
  const first = page.find(row => rowCoordinates(row).version !== undefined);
  const last = page.findLast(row => rowCoordinates(row).version !== undefined);
  const from = first === undefined ? undefined : rowCoordinates(first).version;
  const to = last === undefined ? undefined : rowCoordinates(last).version;
  const ids = new Set(page.map(row => row.id));
  const covered = (place: Place): boolean => {
    if (ids.has(place.row.id)) return true;
    if (from === undefined || to === undefined) return false;
    const { left, right } = place;
    if (left !== undefined && right !== undefined && left.epoch !== right.epoch)
      return compare(from, left) <= 0 && compare(to, right) >= 0;
    const { low, high } = boundsOf(place);
    return low !== undefined && high !== undefined && compare(from, low) <= 0 && compare(to, high) >= 0;
  };
  const provedIds = new Set(rows.map(row => row.id));
  const positions = new Map(
    rows.flatMap((row, index) => {
      const version = rowCoordinates(row).version;
      return version === undefined || holes.has(row.id) ? [] : [[keyOf(version), index] as const];
    }),
  );
  const absorb = (place: Place): boolean => {
    const id = rowCoordinates(place.row).id;
    if (id !== undefined && provedIds.has(id)) return true;
    const { low, high } = boundsOf(place);
    const at =
      low !== undefined && high !== undefined && compare(low, high) === 0 ? positions.get(keyOf(low)) : undefined;
    if (at !== undefined) {
      const row = rows[at]!;
      if (id !== undefined && row.damaged !== undefined && row.damaged.id === undefined) {
        rows[at] = { ...row, id, damaged: { ...row.damaged, id } };
        provedIds.add(id);
      }
      return true;
    }
    return false;
  };
  const places = new Map(
    held
      .filter(place => !absorb(place) && (!covered(place) || incoming.some(other => samePlace(place, other))))
      .map(place => [place.key, place]),
  );
  for (const place of incoming) {
    if (absorb(place)) continue;
    const id = rowCoordinates(place.row).id;
    const match = [...places.values()].find(other => samePlace(place, other));
    if (match === undefined) places.set(place.key, place);
    else {
      const durable = id ?? rowCoordinates(match.row).id;
      places.set(match.key, {
        ...place,
        key: match.key,
        row: {
          ...place.row,
          id: durable ?? match.row.id,
          damaged: { ...place.row.damaged, ...(durable === undefined ? {} : { id: durable }) },
        },
      });
    }
  }
  const offsets = new Map<string, number>();
  for (const place of places.values()) {
    const { left, right } = place;
    const { low } = boundsOf(place);
    let at = rows.findIndex(row => {
      const version = rowCoordinates(row).version;
      return (
        version !== undefined &&
        (low !== undefined ? compare(version, low) >= 0 : right !== undefined && compare(version, right) >= 0)
      );
    });
    if (at < 0) at = left === undefined ? 0 : rows.length;
    if (left === undefined && right === undefined) {
      at += offsets.get('unpositioned') ?? 0;
      offsets.set('unpositioned', (offsets.get('unpositioned') ?? 0) + 1);
    }
    rows.splice(at, 0, place.row);
  }
  return rows;
}
