import type { JsonValue } from '@ferretry/std';
import { jsonBytes } from '@ferretry/kernel/contract';
import { type FerretSummary, toFleetRow } from '../../../contract/index.ts';

/** The one object that carries the live ferrets' rows: a window of them ({@link fleetWindow}). */
export const FLEET_OBJECT = 'fleet:rows';

/** The object that carries one ferret's whole status: `ferret:<ferret id>`. */
export const ferretObject = (ferret: string): string => `ferret:${ferret}`;

/** The ferret id inside a `ferret:<id>` object id, or `undefined` for any other id. */
export function ferretOfObject(object: string): string | undefined {
  const prefix = 'ferret:';
  return object.startsWith(prefix) && object.length > prefix.length ? object.slice(prefix.length) : undefined;
}

const rows = new WeakMap<FerretSummary, JsonValue>();
const statuses = new WeakMap<FerretSummary, JsonValue>();

/** A summary as JSON: the keys it holds a value for, nothing `undefined`. */
const asJson = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;

/**
 * One fleet row: the contract's lean `FleetRow` (`toFleetRow`: only what the list reads, the usual values left out, a wait
 * cut to who and what for). The same instance comes back while the summary has not moved, so the diff of two fleet
 * documents skips every unchanged row by identity. The folder is the one the device already reads from `GET /v1/ferrets`
 * behind the same `fleet.use`; there is still no handle and no notice.
 */
export function fleetRow(summary: FerretSummary): JsonValue {
  const known = rows.get(summary);
  if (known !== undefined) return known;
  const row = asJson(toFleetRow(summary));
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

/** Once rows were left out, the window says so until what it holds is under this share of its size: the flag must not flap at the edge. */
export const FLEET_WINDOW_RELEASE = 0.9;

export interface FleetWindow {
  /** The rows that fit, by ferret id. */
  readonly document: JsonValue;
  /** Whether rows were left out; those ferrets are read by a request. */
  readonly more: boolean;
}

/**
 * The fleet document: a window over the given ferrets (oldest first). Every ferret that is not stopped comes before any
 * stopped one, then the pinned stopped ones before the rest, newest first within each, and rows are taken until the next
 * one would pass `maxBytes`. So a stopped row in the window proves every running ferret is in it (a device that must not
 * miss a running one reads exactly that), and a pinned stopped ferret is the first to be kept after them.
 *
 * `wasMore`: rows were left out the last time. Every flip is told to every device with a whole reset, so a window at its edge
 * keeps saying so until everything fits with a tenth to spare.
 */
export function fleetWindow(
  summaries: readonly FerretSummary[],
  maxBytes = FLEET_WINDOW_MAX_BYTES,
  wasMore = false,
): FleetWindow {
  const newest = [...summaries].reverse();
  const stopped = newest.filter(summary => summary.state === 'stopped');
  const ranked = [
    ...newest.filter(summary => summary.state !== 'stopped'),
    ...stopped.filter(summary => summary.pinnedAt !== undefined),
    ...stopped.filter(summary => summary.pinnedAt === undefined),
  ];
  const document: Record<string, JsonValue> = {};
  let bytes = 2;
  for (const summary of ranked) {
    const row = fleetRow(summary);
    bytes += jsonBytes(summary.id) + jsonBytes(row) + 2;
    if (bytes > maxBytes) return { document, more: true };
    document[summary.id] = row;
  }
  return { document, more: wasMore && bytes > maxBytes * FLEET_WINDOW_RELEASE };
}
