/**
 * ONE LOOK AT STUCK WORK: reads the stale tasks, the resting agenda items and the fleet, plans the way up (`stuck-work.ts`), writes
 * what it saw and is about to do BEFORE anybody is told, types the lead message, and keeps the ONE quiet machine item current
 * (`stuck-item.ts`). Every failure is tried again at the next look and never throws; a look that could not read something proves
 * nothing and changes nothing. All the world arrives through {@link StuckSweepPorts}.
 */
import type { FerretLetter } from './ferret-letters.ts';
import { OfflineRefusedError } from './offline-guard.ts';
import { stuckItem, type StuckItem } from './stuck-item.ts';
import type { RememberedTask } from './stuck-unmoved.ts';
import { leadsHeard, planStuckWork, type RestingItem, type StuckMemory, type StuckRow } from './stuck-work.ts';
import type { Asleep, LeadTold, TaskView } from '@ferretry/plugin-board/contract';
import type { WardenSessionView } from './types.ts';

export interface StuckSweepPorts {
  /** Names to the board every lead that was told and when nobody looked, before a look at it and after it told more. */
  readonly leadsTold: (heard: {
    readonly told: readonly LeadTold[];
    readonly asleep: readonly Asleep[];
    readonly ferrets: readonly FerretLetter[];
  }) => void;
  /** What leads were told of a ferret that rests or hangs, by whoever told it. Throws when it cannot be read. */
  readonly letters: (fleet: readonly WardenSessionView[]) => Promise<readonly FerretLetter[]>;
  /** Every open task the board calls stale. Throws when the board cannot be read. */
  readonly staleTasks: () => Promise<readonly TaskView[]>;
  /**
   * The remembered tasks asked about that the board no longer calls stale but whose card has NOT moved (`stuck-unmoved.ts`).
   * Throws when the board cannot be read.
   */
  readonly unmoved: (remembered: readonly RememberedTask[]) => Promise<readonly TaskView[]>;
  /** The open tasks past their time that wait their turn: their ferret works on another one. Throws when the board cannot be read. */
  readonly takeTheirTurn: () => Promise<readonly TaskView[]>;
  /** Every open agenda item that rests on its ferret. Throws when Asks cannot be read. */
  readonly resting: () => Promise<readonly RestingItem[]>;
  readonly fleet: () => Promise<readonly WardenSessionView[]>;
  /** The rows other watchers hold on the same item (`stuck-work-rows.ts`); throws when they cannot be read. */
  readonly extra?: () => Promise<readonly StuckRow[]>;
  /** Whether the Warden is on. */
  readonly enabled: () => Promise<boolean>;
  /** Whether the owner lets the Warden type to a ferret alone (`mayActAlone.nudge`): when not, a lead is not told, and the thing goes to the item at its time. */
  readonly mayNudge: () => Promise<boolean>;
  /** The internet is down: nothing is told, listed or remembered. */
  readonly offline: () => Promise<boolean>;
  readonly read: () => Promise<StuckMemory | undefined>;
  readonly write: (memory: StuckMemory) => Promise<void>;
  /** Types a message to a ferret; throws when it could not be typed. */
  readonly nudge: (ferret: string, message: string) => Promise<void>;
  /** Keeps the ONE item current (`undefined` closes it); throws when the Agenda refuses it. */
  readonly sync: (item: StuckItem | undefined, announce: boolean) => Promise<void>;
  readonly now: () => string;
  readonly clientName: string;
  readonly log: (type: string, data: Readonly<Record<string, string | number | boolean | null | undefined>>) => void;
}

const reasonOf = (error: unknown): string =>
  error instanceof Error && error.message !== '' ? error.message : 'it was refused';

export class StuckWorkSweep {
  /** Why the item was last refused, until it lands again: said once, not at every look that repeats it. */
  private refusal: string | undefined;

  constructor(private readonly ports: StuckSweepPorts) {}

  async look(): Promise<void> {
    try {
      await this.once();
    } catch (error) {
      this.ports.log('warden.stuck_work_unread', { reason: reasonOf(error) });
    }
  }

  private async once(): Promise<void> {
    const ports = this.ports;
    if (await ports.offline()) return;
    // Anything that cannot be read proves nothing: the look is skipped whole, so nothing is forgotten or told on a guess.
    const memory = await ports.read();
    const fleet = await ports.fleet();
    const now = ports.now();
    const letters = await ports.letters(fleet);
    ports.leadsTold({ ...leadsHeard(memory, fleet, now), ferrets: letters });
    const [stale, items, enabled, mayNudge, extra] = await Promise.all([
      ports.staleTasks(),
      ports.resting(),
      ports.enabled(),
      ports.mayNudge(),
      ports.extra?.() ?? [],
    ]);
    // A remembered task the board no longer calls stale is not forgotten for that: its ferret may only have woken for a message.
    const staleKeys = new Set(stale.map(task => `task:${task.id}`));
    const known = memory?.things ?? {};
    const asked = Object.entries(known).flatMap(([key, seen]) =>
      key.startsWith('task:') && !staleKeys.has(key) ? [{ key, since: seen.since }] : [],
    );
    const unmoved = asked.length === 0 ? [] : await ports.unmoved(asked);
    const kept = new Set(unmoved.map(card => card.id));
    const keptAll = [...unmoved, ...(await ports.takeTheirTurn()).filter(card => !kept.has(card.id))];
    // A card the board calls orphaned (its ferret ended) belongs to the older item "nobody working on it": not taken up here, and forgotten.
    const held = keptAll.filter(card => card.activity !== 'orphaned');
    const plan = planStuckWork({
      tasks: stale,
      held,
      items,
      letters,
      fleet,
      memory,
      now,
      enabled,
      mayNudge,
      clientName: ports.clientName,
    });
    const before = memory?.things ?? {};
    const things = { ...plan.memory.things };
    // Other watchers' rows are listed beside ours and carried in the memory while they stay, so a row is news once, not at every look.
    // They wait for no period of ours and for no grace: their own watcher judged them.
    const rows: StuckRow[] = [...plan.list, ...(enabled ? extra : [])];
    if (enabled) for (const row of extra) things[row.key] = before[row.key] ?? { since: row.since };
    // WRITTEN FIRST: the lead steps of this look are on disk before a message is typed.
    for (const tell of plan.tell)
      for (const key of tell.keys) {
        const { turned: _ofTheLast, ...seen } = things[key] ?? { since: now };
        things[key] = { ...seen, lead: now, told: tell.sessionId };
      }
    await ports.write({ ...plan.memory, things });
    let unsent = false;
    const type = async (sessionId: string, message: string) =>
      await ports.nudge(sessionId, message).then(
        () => 'typed' as const,
        (error: unknown) => (error instanceof OfflineRefusedError ? ('offline' as const) : ('failed' as const)),
      );
    for (const tell of plan.tell) {
      const typed = await type(tell.sessionId, tell.message);
      if (typed === 'typed') {
        ports.log('warden.stuck_work_told', { sessionId: tell.sessionId, things: tell.keys.length });
        continue;
      }
      // A message that could not be typed is rows of the item instead, and the lead step is not counted as taken: while the item
      // is refused the row is made again at the next look, and once it landed the row is the item's (`listed`). One the gate
      // refused because the internet went is no failure of the lead: nothing is listed, and the next look tries it again.
      if (typed === 'failed') rows.push(...tell.fallbacks);
      for (const key of tell.keys) {
        things[key] = plan.memory.things[key] ?? { since: now };
      }
      unsent = true;
    }
    if (unsent) await ports.write({ ...plan.memory, things });
    ports.leadsTold({ ...leadsHeard({ ...plan.memory, things }, fleet, now), ferrets: letters });
    // Rows that were not on the item at the last look are news: an item the owner closed is raised again for them alone.
    const joined = rows.filter(row => before[row.key]?.listed === undefined);
    const reason = await ports.sync(stuckItem(rows), joined.length > 0).then(
      () => undefined,
      (error: unknown) => reasonOf(error),
    );
    if (reason !== this.refusal) {
      this.refusal = reason;
      if (reason !== undefined) ports.log('warden.stuck_work_failed', { rows: rows.length, reason });
    }
    if (reason !== undefined || joined.length === 0) return;
    for (const row of joined) things[row.key] = { ...(things[row.key] ?? { since: now }), listed: now };
    await ports.write({ ...plan.memory, things });
  }
}
