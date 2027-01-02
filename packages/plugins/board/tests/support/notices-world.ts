import type { PullNoticesFile, TaskId } from '../../contract/index.ts';
import { NO_NOTICES } from '../../daemon/lib/notices/model.ts';
import { Notices, type OwnerItem } from '../../daemon/lib/notices/service.ts';
import type { FerretNow, NoticeFate } from '../../daemon/lib/notices/way-up.ts';
import type { PullLook, TrueNow } from '../../daemon/lib/pulls/types.ts';

export const START = Date.parse('2026-12-30T06:00:00.000Z');
export const MINUTE = 60_000;

interface NoticeSaid {
  readonly to: string;
  readonly text: string;
  readonly sendId: string;
  readonly task: string | undefined;
}

/** The notices over a made-up fleet: who owns a task, who started whom, who is over for good, what the Mailbox holds. */
export const noticesWorld = (
  owners: Readonly<Record<string, string>>,
  above: Readonly<Record<string, string>> = {},
) => {
  const world = {
    ms: START,
    file: NO_NOTICES as PullNoticesFile,
    writes: 0,
    owners: { ...owners } as Record<string, string>,
    holders: {} as Record<string, string>,
    over: new Set<string>(),
    stopped: new Set<string>(),
    /** A helper and the one ferret that hears what belongs to it (its interactive lead). */
    helpers: new Map<string, string>(),
    isUnread: false,
    isOff: false,
    /** The next messages are written and never sent: the daemon stopped in between. */
    isKilled: false,
    said: [] as NoticeSaid[],
    /** A message to one of these is on its way until its promise ends. */
    slow: new Map<string, Promise<void>>(),
    fates: new Map<string, NoticeFate>(),
    /** Whom each message went to: a record is found by the ferret it was sent to, and by no other. */
    sentTo: new Map<string, string>(),
    ids: 0,
    /** What each ferret does; one that is not named has rested since the start. */
    doing: new Map<string, FerretNow>(),
    /** Messages go into the queue of these ferrets and no further. */
    deaf: new Set<string>(),
    items: [] as readonly OwnerItem[],
    itemWrites: 0,
    isItemRefused: false,
    /** The pull requests an open item of their lead names. */
    named: new Set<string>(),
    isAgendaAway: false,
    namedAsked: 0,
  };
  const make = (): Notices =>
    new Notices({
      serial: { run: async (_key, work) => await work() },
      read: async () => world.file,
      keep: async file => {
        world.writes += 1;
        world.file = file;
      },
      tasksOf: async tasks =>
        new Map(
          tasks
            .filter(id => id !== 'F9')
            .map(id => {
              const ferrets = [world.owners[id] ?? [], world.holders[id] ?? []].flat();
              return [id, { title: 'Water the garden', ferrets }] as const;
            }),
        ),
      lineage: async ferret => {
        const line = [ferret];
        for (let next = above[ferret]; next !== undefined; next = above[next]) line.push(next);
        return line;
      },
      isOver: async ferret => {
        if (world.isUnread) throw new Error('not all ferrets could be read yet');
        return world.over.has(ferret);
      },
      spokenFor: async ferret => world.helpers.get(ferret) ?? ferret,
      // The ONE ferret that hears: the helper's hearer, else the ferret itself, else the nearest one above that is there. One look, no second step.
      hears: async ferret => {
        if (world.isUnread) throw new Error('not all ferrets could be read yet');
        const line = [world.helpers.get(ferret) ?? ferret];
        for (let next = above[line[0] as string]; next !== undefined; next = above[next]) line.push(next);
        return line.find(each => !world.over.has(each));
      },
      canSend: () => !world.isOff,
      send: async (to, text, sendId, task) => {
        if (world.isKilled) throw new Error('killed');
        await world.slow.get(to);
        if (world.stopped.has(to)) return 'stopped';
        if (!world.fates.has(sendId)) world.said.push({ to, text, sendId, task });
        world.sentTo.set(sendId, to);
        world.fates.set(
          sendId,
          world.deaf.has(to) ? { kind: 'waiting' } : { kind: 'in', at: new Date(world.ms).toISOString() },
        );
        return undefined;
      },
      fateOf: async (to, sendId) =>
        (world.sentTo.get(sendId) === to ? world.fates.get(sendId) : undefined) ?? { kind: 'absent' },
      doing: async ferret => {
        if (world.isUnread) throw new Error('not all ferrets could be read yet');
        const isStopped = world.stopped.has(ferret);
        return (
          world.doing.get(ferret) ?? { is: isStopped ? 'stopped' : 'resting', since: new Date(START).toISOString() }
        );
      },
      nameOf: async ferret => `:${ferret}`,
      limitMs: () => 10 * MINUTE,
      namedBy: async (_ferret, pulls) => {
        world.namedAsked += 1;
        if (world.isAgendaAway) return undefined;
        return new Set(pulls.map(each => each.url).filter(url => world.named.has(url)));
      },
      items: async items => {
        world.itemWrites += 1;
        if (!world.isItemRefused) world.items = items;
        return !world.isItemRefused;
      },
      mintSendId: () => {
        world.ids += 1;
        return `board-notice-${String(world.ids)}`;
      },
      now: () => new Date(world.ms).toISOString(),
      bin: 'fy',
    });
  const notices = make();
  return {
    world,
    notices,
    make,
    /** Beats until `minutes` are over, one every 20 seconds. */
    pass: async (minutes: number): Promise<void> => {
      for (let beats = minutes * 3; beats > 0; beats -= 1) {
        world.ms += 20_000;
        await notices.beat();
        // A ferret that takes its time is waited for by nobody.
        if (world.slow.size === 0) await notices.settled();
      }
    },
  };
};

export const seen = (state: TrueNow['state'], of = 'head-1', over: Partial<TrueNow> = {}): TrueNow => ({
  state,
  of,
  line: `it is ${state}.`,
  waitsFor: 'lead',
  ...over,
});

export const look = (
  hearer: { readonly task: string } | { readonly follower: string },
  trueNow: readonly TrueNow[],
  pull = 12,
): PullLook => ({
  of: {
    pull: `acme/app#${String(pull)}`,
    url: `https://github.com/acme/app/pull/${String(pull)}`,
    hearer: 'task' in hearer ? { task: hearer.task as TaskId } : hearer,
  },
  trueNow,
});
