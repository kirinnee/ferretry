import type { JsonValue } from '@ferretry/std';
import { jsonBytes } from '@ferretry/kernel/contract';
import type { FerretSummary } from '../../../contract/index.ts';

/** The one object that carries the live ferrets' rows: a window of them ({@link fleetWindow}). */
export const FLEET_OBJECT = 'fleet:rows';

/** The object that carries one ferret's whole status: `ferret:<ferret id>`. */
export const ferretObject = (ferret: string): string => `ferret:${ferret}`;

/** The ferret id inside a `ferret:<id>` object id, or `undefined` for any other id. */
export function ferretOfObject(object: string): string | undefined {
  const prefix = 'ferret:';
  return object.startsWith(prefix) && object.length > prefix.length ? object.slice(prefix.length) : undefined;
}

/** What a list row says of a ferret: who it is, where it stands and what it works on. Never a path or a handle. */
const ROW_FIELDS = [
  'id',
  'name',
  'title',
  'state',
  'stateAt',
  'parent',
  'pack',
  'role',
  'mode',
  'harness',
  'runtime',
  'task',
  'createdAt',
  'pinnedAt',
  'finishedAt',
  'cause',
  'movedTo',
] as const;

const rows = new WeakMap<FerretSummary, JsonValue>();
const statuses = new WeakMap<FerretSummary, JsonValue>();

/** A summary as JSON: the keys it holds a value for, nothing `undefined`. */
const asJson = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;

/**
 * One fleet row. The same instance comes back while the summary has not moved, so the diff of two fleet documents
 * skips every unchanged row by identity. `waiting` and `working` are stated as flags: the row says THAT a ferret waits, and
 * the status object says what for.
 */
export function fleetRow(summary: FerretSummary): JsonValue {
  const known = rows.get(summary);
  if (known !== undefined) return known;
  const picked: Record<string, unknown> = {};
  for (const field of ROW_FIELDS) if (summary[field] !== undefined) picked[field] = summary[field];
  if (summary.waiting !== undefined) picked.waiting = true;
  if (summary.working !== undefined) picked.working = true;
  const row = asJson(picked);
  rows.set(summary, row);
  return row;
}

/** One ferret's status: its whole summary, the same one `GET /v1/ferrets/:ferretId` answers (minus what only a read can know). */
export function ferretStatus(summary: FerretSummary): JsonValue {
  const known = statuses.get(summary);
  if (known !== undefined) return known;
  const status = asJson(summary);
  statuses.set(summary, status);
  return status;
}

/**
 * The most JSON the fleet document holds. It is under the kernel's reset page (about 31 KiB), so a reset always carries the
 * whole document and every later patch speaks of rows the device holds: a patch into a row it never got could not apply.
 */
export const FLEET_WINDOW_MAX_BYTES = 24 * 1024;

export interface FleetWindow {
  /** The rows that fit, by ferret id. */
  readonly document: JsonValue;
  /** Whether rows were left out; those ferrets are read by a request. */
  readonly more: boolean;
}

/**
 * The fleet document: a window over the given ferrets (oldest first). Every ferret that is not stopped comes before any
 * stopped one, newest first within each, and rows are taken until the next one would pass `maxBytes`.
 */
export function fleetWindow(summaries: readonly FerretSummary[], maxBytes = FLEET_WINDOW_MAX_BYTES): FleetWindow {
  const newest = [...summaries].reverse();
  const ranked = [
    ...newest.filter(summary => summary.state !== 'stopped'),
    ...newest.filter(summary => summary.state === 'stopped'),
  ];
  const document: Record<string, JsonValue> = {};
  let bytes = 2;
  for (const summary of ranked) {
    const row = fleetRow(summary);
    bytes += jsonBytes(summary.id) + jsonBytes(row) + 2;
    if (bytes > maxBytes) return { document, more: true };
    document[summary.id] = row;
  }
  return { document, more: false };
}
