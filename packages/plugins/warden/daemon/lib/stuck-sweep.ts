/**
 * ONE LOOK AT STUCK WORK: reads the stale tasks, the resting agenda items and the fleet, plans the way up (`stuck-work.ts`), writes
 * what it saw and is about to do BEFORE anybody is told, types the lead message, and keeps the ONE quiet machine item current
 * (`stuck-item.ts`). Every failure is tried again at the next look and never throws; a look that could not read something proves
 * nothing and changes nothing. All the world arrives through {@link StuckSweepPorts}.
 */
import { OfflineRefusedError } from './offline-guard.ts';
import { stuckItem, type StuckItem } from './stuck-item.ts';
import type { RememberedTask } from './stuck-unmoved.ts';
import { planStuckWork, type RestingItem, type StuckMemory, type StuckRow } from './stuck-work.ts';
import type { TaskView } from '@ferretry/plugin-board/contract';
import type { WardenSessionView } from './types.ts';

export interface StuckSweepPorts {
  /** Every open task the board calls stale. Throws when the board cannot be read. */
  readonly staleTasks: () => Promise<readonly TaskView[]>;
  /** When the board's sweep last reminded each open task's ferret (task id to instant); empty when the board is off. Throws when it cannot be read. */
  readonly reminded: () => Promise<Readonly<Record<string, string>>>;
  /**
   * The remembered tasks asked about that the board no longer calls stale but whose card has NOT moved (`stuck-unmoved.ts`).
   * Throws when the board cannot be read.
   */
  readonly unmoved: (remembered: readonly RememberedTask[]) => Promise<readonly TaskView[]>;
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
    const [stale, items, fleet, memory, enabled, mayNudge, reminded, extra] = await Promise.all([
      ports.staleTasks(),
      ports.resting(),
      ports.fleet(),
      ports.read(),
      ports.enabled(),
      ports.mayNudge(),
      ports.reminded(),
      ports.extra?.() ?? [],
    ]);
    const now = ports.now();
    // A remembered task the board no longer calls stale is not forgotten for that: its card may only have woken for a reminder.
    const staleKeys = new Set(stale.map(task => `task:${task.id}`));
    const known = memory?.things ?? {};
    const asked = Object.entries(known).flatMap(([key, seen]) =>
      key.startsWith('task:') && !staleKeys.has(key) ? [{ key, since: seen.since }] : [],
    );
    // A task the board's sweep reminded, whose card has not moved since that reminder, is stuck however briefly the board calls it
    // stale: a ferret that answers its reminder wakes within seconds, and the stale word is gone before this look. It counts from now.
    const reminders = Object.entries(reminded).flatMap(([id, at]) =>
      staleKeys.has(`task:${id}`) || known[`task:${id}`] !== undefined ? [] : [{ key: `task:${id}`, since: at }],
    );
    const [keptAll, freshAll] = await Promise.all([
      asked.length === 0 ? [] : ports.unmoved(asked),
      reminders.length === 0 ? [] : ports.unmoved(reminders),
    ]);
    // A card the board calls orphaned (its ferret ended) belongs to the older item "nobody working on it": not taken up here, and forgotten.
    const kept = keptAll.filter(card => card.activity !== 'orphaned');
    const fresh = freshAll.filter(card => card.activity !== 'orphaned');
    // A remembered card the board reminded AGAIN since it was first seen stuck, and still has not moved, may go on: each step of it
    // waits for a reminder of its own (`stuck-work.ts`). Without one it is only held (nothing new is said).
    const laterReminder = (card: TaskView): boolean =>
      Date.parse(reminded[card.id] ?? '') > Date.parse(known[`task:${card.id}`]?.since ?? '');
    const held = kept.filter(card => !laterReminder(card));
    const woken = [...fresh, ...kept.filter(laterReminder)];
    const plan = planStuckWork({
      tasks: stale,
      held,
      woken,
      reminders: Object.fromEntries(Object.entries(reminded).map(([id, at]) => [`task:${id}`, at])),
      items,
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
      for (const key of tell.keys)
        things[key] = { ...(things[key] ?? { since: now }), lead: now, told: tell.sessionId };
    await ports.write({ firstLook: plan.memory.firstLook, things });
    let unsent = false;
    for (const tell of plan.tell) {
      const typed = await ports.nudge(tell.sessionId, tell.message).then(
        () => 'typed' as const,
        (error: unknown) => (error instanceof OfflineRefusedError ? ('offline' as const) : ('failed' as const)),
      );
      if (typed === 'typed') {
        ports.log('warden.stuck_work_told', { sessionId: tell.sessionId, things: tell.keys.length });
        continue;
      }
      // A message that could not be typed is rows of the item instead, and the lead step is not counted as taken: while the item
      // is refused the row is made again at the next look, and once it landed the row is the item's (`listed`). One the gate
      // refused because the internet went is no failure of the lead: nothing is listed, and the next look tries it again.
      if (typed === 'failed') rows.push(...tell.fallbacks);
      for (const key of tell.keys) {
        const { lead: _untold, told: _nobody, ...unstamped } = things[key] ?? { since: now };
        things[key] = unstamped;
      }
      unsent = true;
    }
    if (unsent) await ports.write({ firstLook: plan.memory.firstLook, things });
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
    await ports.write({ firstLook: plan.memory.firstLook, things });
  }
}
