/**
 * "STUCK WORK" STANDS ON THE FERRET IT IS ABOUT: one standing item per ferret (`warden.stuck-work:<ferret>`), and the older
 * machine item (`warden.stuck-work`) only for the rows no ferret can be named for. Nothing stands before the owner with no ferret on it.
 */
import { stuckItem, type StuckItem } from './stuck-item.ts';
import type { StuckRow } from './stuck-work.ts';

/** A ferret id as a raise key can carry it. */
const KEYABLE = /^[A-Za-z0-9_-]{1,128}$/u;

/** The rows by the ferret they stand on; `machine` holds every row no ferret can be named for (no ferret, a ferret that is gone, or an id a key cannot carry). */
export interface StuckGroups {
  readonly machine: readonly StuckRow[];
  readonly ferrets: ReadonlyMap<string, readonly StuckRow[]>;
}

/** Groups rows by ferret. `there`: whether the ferret still exists (one gone for good names nobody, so its rows go to the machine). */
export function groupByFerret(rows: readonly StuckRow[], there: (ferret: string) => boolean): StuckGroups {
  const machine: StuckRow[] = [];
  const ferrets = new Map<string, StuckRow[]>();
  for (const row of rows) {
    const { ferret } = row;
    if (ferret === undefined || !KEYABLE.test(ferret) || !there(ferret)) machine.push(row);
    else ferrets.set(ferret, [...(ferrets.get(ferret) ?? []), row]);
  }
  return { machine, ferrets };
}

export interface StuckSyncPorts {
  /** Whether the ferret still exists, live or finished (one gone for good names nobody). */
  readonly there: (ferret: string) => boolean;
  /** The ferrets that have an open "Stuck work" item now. Throws when Asks cannot be read. */
  readonly standing: () => Promise<readonly string[]>;
  /** Keeps ONE item current (`ferret` undefined: the machine's; `item` undefined closes it); throws when the Agenda refuses it. */
  readonly keep: (ferret: string | undefined, item: StuckItem | undefined, announce: boolean) => Promise<void>;
}

/**
 * Keeps every "Stuck work" item current: one for each ferret that has rows, the machine's for the rest, and closes the items
 * of ferrets that have no rows left. `joined`: the rows that were not on an item at the last look: an item the owner closed is raised
 * again for a ferret only when a row OF THAT ferret joined. Every item is tried; the first refusal is thrown after them all.
 */
export async function syncStuckItems(
  rows: readonly StuckRow[],
  joined: readonly StuckRow[],
  ports: StuckSyncPorts,
): Promise<void> {
  const now = groupByFerret(rows, ports.there);
  const news = groupByFerret(joined, ports.there);
  const targets = [...new Set([...now.ferrets.keys(), ...(await ports.standing())])];
  const refused: unknown[] = [];
  const keep = async (ferret: string | undefined, held: readonly StuckRow[], fresh: readonly StuckRow[]) =>
    await ports.keep(ferret, stuckItem(held), fresh.length > 0).catch((error: unknown) => void refused.push(error));
  await keep(undefined, now.machine, news.machine);
  for (const ferret of targets) await keep(ferret, now.ferrets.get(ferret) ?? [], news.ferrets.get(ferret) ?? []);
  if (refused.length > 0) throw refused[0];
}
