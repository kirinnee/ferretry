import { Database, type SQLQueryBindings } from 'bun:sqlite';
import type { LaneCategory, Task } from '../../../contract/index.ts';
import { COLUMN_LIST, INSERT_EVENT_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import {
  type CardRow,
  CARD_COLUMNS,
  cardRow,
  eventParams,
  idKey,
  UNORDERED,
} from '../../../daemon/adapters/store/card-rows.ts';
import { boardTask, ferretActor, MACHINE } from '../../support/board.ts';

/**
 * THE WORK BENCH'S BULK SEED for `board.sqlite` (M1). The real store builds the schema in an empty file; this writes cards into
 * that schema in ONE transaction per call with prepared statements, using the store's OWN row shaping (`cardRow`,
 * `eventParams`, `COLUMN_LIST`), so a column change moves the bench with the store. Call it with the store CLOSED.
 */

/** The lanes of the bench board: id, the category the rig's `categoryOf` gives it, and its share of the live cards. */
export const LANES: readonly { readonly lane: string; readonly category: LaneCategory; readonly share: number }[] = [
  { lane: 'todo', category: 'backlog', share: 0.3 },
  { lane: 'doing', category: 'active', share: 0.2 },
  { lane: 'review', category: 'active', share: 0.1 },
  { lane: 'closed', category: 'closed', share: 0.4 },
];
const FERRETS = 2_000;
/** The lane a draw in [0, 1) lands in, by each lane's share of the live cards. */
function laneAt(pick: number): (typeof LANES)[number] {
  let upTo = 0;
  for (const each of LANES) {
    upTo += each.share;
    if (pick < upTo) return each;
  }
  return LANES[LANES.length - 1] as (typeof LANES)[number];
}

const BASE_MS = Date.parse('2026-06-01T00:00:00.000Z');
const PLACEHOLDER = 'F000000000';

const random = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
};

const iso = (ms: number): string => new Date(ms).toISOString();

/** One card of the bench as a task: a title and summary of a real card's length, three history events. */
function template(lane: string, parent: boolean): Task {
  const actor = ferretActor('lead');
  const at = iso(BASE_MS);
  return boardTask({
    id: PLACEHOLDER as Task['id'],
    laneId: lane,
    title: 'T',
    summary: 'A summary of what the card is for: '.repeat(10).slice(0, 140),
    brief: 'The brief says what to build and how it is checked. '.repeat(20),
    ...(parent ? { parent: { machineId: MACHINE, id: 'F1' as Task['id'] }, visibility: 'private' as const } : {}),
    history: [
      { seq: 1, at, actor, type: 'created', laneId: lane },
      { seq: 2, at, actor, type: 'note', text: 'Started on it.' },
      { seq: 3, at, actor, type: 'note', text: 'A note on the card, as a ferret writes them. '.repeat(6) },
    ] as Task['history'],
  });
}

export interface SeedResult {
  /** The id number of the first and last card written. */
  readonly first: number;
  readonly last: number;
  /** The id numbers of each lane's first card (live seed only). */
  readonly firstOfLane: Readonly<Record<string, number>>;
}

const INSERT_CARD = `INSERT INTO tasks (${COLUMN_LIST}, version, archived_at) VALUES (${[...CARD_COLUMNS, 'version', 'archived_at'].map(() => '?').join(', ')})`;

/**
 * Writes `count` cards from id `from`. `archived` writes closed, archived cards with no history beyond `created` (the archive
 * sweep removes the rest); a live seed spreads the cards over {@link LANES} (1% of them steps of a card, private).
 */
export function seedCards(path: string, from: number, count: number, archived: boolean): SeedResult {
  const db = new Database(path);
  const next = random(from);
  const firstOfLane: Record<string, number> = {};
  try {
    // The real store's worker may still be letting go of the file as the call starts.
    db.run('PRAGMA busy_timeout = 30000');
    db.run('PRAGMA synchronous = OFF');
    const insert = db.prepare(INSERT_CARD);
    const insertEvent = db.prepare(INSERT_EVENT_SQL);
    const closed = LANES.find(lane => lane.category === 'closed') as (typeof LANES)[number];
    const kinds = new Map<string, { readonly row: CardRow; readonly events: readonly (readonly unknown[])[] }>();
    const kindOf = (lane: string, category: LaneCategory, step: boolean) => {
      const key = `${lane}|${String(step)}`;
      let found = kinds.get(key);
      if (found === undefined) {
        const task = template(lane, step);
        found = {
          row: cardRow(task, category, () => true),
          events: (archived ? task.history.slice(0, 1) : task.history).map(event => eventParams(PLACEHOLDER, event)),
        };
        kinds.set(key, found);
      }
      return found;
    };
    db.run('BEGIN');
    for (let n = 0; n < count; n += 1) {
      const number = from + n;
      const id = `F${String(number)}`;
      const pick = next();
      const lane = archived ? closed : laneAt(pick);
      const step = !archived && n % 100 === 99;
      const { row, events } = kindOf(lane.lane, lane.category, step);
      if (firstOfLane[lane.lane] === undefined) firstOfLane[lane.lane] = number;
      const owner = `s${String(number % FERRETS)}`;
      const created = BASE_MS + number * 1_000;
      const updated = created + 120_000 + Math.floor(next() * 86_400_000);
      // The card schema keeps a title to five words.
      const title = `Card ${String(number)} ship signing fix`;
      const card: CardRow = {
        ...row,
        id,
        idk: idKey(id),
        title,
        owner,
        ferret: owner,
        // About a third are ordered by hand, the rest sort last (`UNORDERED`).
        ord_key: number % 3 === 0 ? (number % 10_000) + 1 : UNORDERED,
        created_at: iso(created),
        updated_at: iso(updated),
        closed_at: lane.category === 'closed' ? iso(updated) : null,
        body: row.body.replaceAll(PLACEHOLDER, id).replace('"title":"T"', `"title":${JSON.stringify(title)}`),
      };
      insert.run(...CARD_COLUMNS.map(column => card[column]), 1, archived ? iso(updated + 7 * 86_400_000) : null);
      for (const params of events) insertEvent.run(id, ...(params.slice(1) as SQLQueryBindings[]));
    }
    db.run('COMMIT');
    db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    return { first: from, last: from + count - 1, firstOfLane };
  } finally {
    db.close();
  }
}
