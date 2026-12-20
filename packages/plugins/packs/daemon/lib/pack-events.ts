/**
 * THE PACK'S STATE-CHANGES LOG (`GET /v1/ferrets/:ferretId/pack/events`; docs/pack-mode.md). A pure fold of what the pack
 * table already read plus each ferret's birth and last state-change times: nothing is read here, and no event carries a
 * ferret's own words (the sentences are built from names, numbers and state words), so the log needs no masking.
 *
 * The board keeps no PR history, so a PR line is dated by the newest time the daemon holds for that ferret (its state
 * change), and the sentence says what is true now, not when GitHub said it.
 */
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import {
  PACK_EVENTS_DEFAULT,
  PACK_EVENTS_MAX,
  type PackEvent,
  type PackEvents,
  type PackRow,
  type PackTable,
} from '../../contract/index.ts';

/** When one ferret was born and last changed state (the Ferrets record's own times). */
export interface PackFerretTimes {
  readonly createdAt: Instant;
  readonly stateAt: Instant;
}

/** The limit a request asked for, clamped to what a read may return; anything unreadable is the default. */
export function eventLimit(raw: string | null | undefined): number {
  const asked = raw === null || raw === undefined || raw.trim() === '' ? Number.NaN : Number(raw);
  if (!Number.isInteger(asked) || asked < 1) return PACK_EVENTS_DEFAULT;
  return Math.min(asked, PACK_EVENTS_MAX);
}

const prWords = (pr: NonNullable<PackRow['pr']>): string => `${pr.draft ? 'draft ' : ''}#${pr.number}`;

/** Every event one member yields, undated order. */
function eventsOf(
  row: PackRow,
  times: PackFerretTimes,
  names: ReadonlyMap<string, string>,
  rootName: string,
): readonly PackEvent[] {
  const events: PackEvent[] = [];
  const parentName = row.parent === undefined ? rootName : (names.get(row.parent) ?? rootName);
  events.push({ at: times.createdAt, ferret: row.id, kind: 'started', text: `${parentName} started ${row.name}` });
  const pr = row.pr;
  if (pr?.state === 'merged')
    events.push({ at: times.stateAt, ferret: row.id, kind: 'merged', text: `${row.name}’s #${pr.number} merged` });
  else if (pr?.state === 'open' && pr.checks === 'failing')
    events.push({
      at: times.stateAt,
      ferret: row.id,
      kind: 'ci-failed',
      text: `${row.name}’s #${pr.number}: CI failing`,
    });
  else if (pr?.state === 'open')
    events.push({ at: times.stateAt, ferret: row.id, kind: 'pr-opened', text: `${row.name} opened ${prWords(pr)}` });
  if (row.state === 'ended')
    events.push({ at: row.endedAt ?? times.stateAt, ferret: row.id, kind: 'ended', text: `${row.name} finished` });
  else if (row.state === 'needs-you')
    events.push({ at: times.stateAt, ferret: row.id, kind: 'asked', text: `${row.name} asked you a question` });
  else if (row.state === 'waiting')
    events.push({ at: times.stateAt, ferret: row.id, kind: 'idle', text: `${row.name} is at its prompt` });
  return events;
}

/**
 * The log, newest first, cut to `limit`; `total` is how many there were before the cut. A ferret whose times are not
 * known (it left the registry between the two reads) yields no events rather than invented ones.
 */
export function buildPackEvents(
  table: PackTable,
  times: ReadonlyMap<string, PackFerretTimes>,
  limit: number,
  nowMs: number,
): PackEvents {
  const names = new Map(table.rows.map(row => [row.id, row.name] as const));
  const all = table.rows
    .flatMap(row => {
      const known = times.get(row.id);
      return known === undefined ? [] : eventsOf(row, known, names, table.root.name);
    })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.text.localeCompare(b.text));
  return { root: table.root, at: instantFromEpochMs(nowMs), total: all.length, events: all.slice(0, limit) };
}
