import type { MachineAgendaPort, MachineMembersStore } from './machine-notices.ts';
import { SerialQueue } from './serial-queue.ts';
import { fitDetail, rowName } from './stuck-rows.ts';

/** Why the Warden left a ferret stopped: each cause has ONE notice for all of its ferrets. */
export type LeftCause = 'too_old' | 'held_too_long' | 'hourly_cap';

/** The ref of the one machine item every ferret left stopped for `cause` is listed on. */
export const leftDownRef = (cause: LeftCause): string => `warden:left-down:${cause}`;

const CAUSES: readonly LeftCause[] = ['too_old', 'held_too_long', 'hourly_cap'];

/** What one cause says to the owner, for one ferret and for several. */
const WORDS: Readonly<
  Record<
    LeftCause,
    {
      readonly one: (who: string) => string;
      readonly many: (count: number) => string;
      readonly why: string;
      readonly resolve: string;
    }
  >
> = {
  too_old: {
    one: who => `${who} died too long ago to be started again`,
    many: count => `${count} ferrets died too long ago to be started again`,
    why: 'The Warden starts a ferret again only soon after it died. These died earlier, so each stays stopped.',
    resolve: 'Start each one you still need with the command on its line.',
  },
  held_too_long: {
    one: who => `${who} waited too long for the busy computer`,
    many: count => `${count} ferrets waited too long for the busy computer`,
    why: 'The computer stayed too busy to start these for two hours, so each was left stopped.',
    resolve: 'Start each one you still need with the command on its line, once the computer is quieter.',
  },
  hourly_cap: {
    one: who => `${who} was started again too often`,
    many: count => `${count} ferrets were started again too often`,
    why: 'The Warden starts one ferret again only so many times an hour, so a crash cannot loop. These reached it and stay stopped.',
    resolve: 'Look at why each keeps dying, then start it with the command on its line.',
  },
};

/** One listed ferret as it is kept (`MachineMembersStore` holds string lists): its callsign, then when it was left. */
type Held = readonly [name: string, since: string];

/**
 * The ferrets the Warden left stopped, as ONE machine item per cause (docs/agenda.md § The machine agenda), instead of a line per
 * ferret: sixteen that died too long ago are one notice with sixteen names, and the notice grows as more are left. A ferret joins
 * when it is left, leaves when it runs again, is stopped on purpose or is gone, and the item closes when its list is empty.
 * A person who closed the item is not shown it again for the ferrets they saw (the agenda port tells a new member from a seen one).
 */
export class LeftDownList {
  private readonly queue = new SerialQueue();

  constructor(
    private readonly storeOf: (ref: string) => MachineMembersStore,
    private readonly machine: MachineAgendaPort,
  ) {}

  /** `sessionId` was left stopped for `cause`; `name` is its callsign (or `A ferret`), `since` when it died. */
  note(cause: LeftCause, sessionId: string, name: string, since: string): Promise<void> {
    return this.queue.run(async () => {
      const store = this.storeOf(leftDownRef(cause));
      const held = await store.read();
      if (held[sessionId]?.[0] === name && held[sessionId]?.[1] === since) return;
      await store.write({ ...held, [sessionId]: [name, since] });
      await this.refresh(cause);
    });
  }

  /** Drop every ferret that is no longer stopped (running again, stopped by a person, gone); `down` is the ids that still are. */
  reconcile(down: ReadonlySet<string>): Promise<void> {
    return this.queue.run(async () => {
      for (const cause of CAUSES) {
        const store = this.storeOf(leftDownRef(cause));
        const held = await store.read();
        const kept = Object.fromEntries(Object.entries(held).filter(([id]) => down.has(id)));
        if (Object.keys(kept).length === Object.keys(held).length) continue;
        await store.write(kept);
        await this.refresh(cause);
      }
    });
  }

  private async refresh(cause: LeftCause): Promise<void> {
    const ref = leftDownRef(cause);
    const held = await this.storeOf(ref).read();
    // Oldest first, so the list reads in the order they died.
    const ids = Object.keys(held).sort(
      (a, b) => (held[a]?.[1] ?? '').localeCompare(held[b]?.[1] ?? '') || a.localeCompare(b),
    );
    if (ids.length === 0) {
      await this.machine.resolve(ref, 'No ferret is left stopped for this reason any more.');
      return;
    }
    const words = WORDS[cause];
    const rows = ids.map(id => `- ${rowName((held[id] as Held | undefined)?.[0] ?? id)}: \`fy resume ${id}\``);
    const who = rowName((held[ids[0] ?? ''] as Held | undefined)?.[0] ?? '');
    await this.machine.raiseOrUpdate(
      ref,
      {
        title: ids.length === 1 ? words.one(who) : words.many(ids.length),
        subject: ids.length === 1 ? 'It is stopped.' : 'Each is stopped.',
        why: words.why,
        context: fitDetail(
          [
            'Each ferret is named below with the command that starts it again; `fy ps` lists every ferret.',
            'A ferret leaves this list when it runs again.',
          ],
          rows,
          ids.length,
        ),
        howToResolve: words.resolve,
        waitingSince: (held[ids[0] ?? ''] as Held | undefined)?.[1],
        notice: true,
        kind: 'info',
      },
      ids,
    );
  }
}
