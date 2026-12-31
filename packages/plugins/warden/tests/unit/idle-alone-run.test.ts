import { describe, expect, it } from 'bun:test';
import {
  type ExchangeSend,
  type IdleAloneMemory,
  type WardenIdleAlonePort,
  type WardenSessionView,
  runIdleAlone,
} from '../../daemon/lib/index.ts';
import { OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';

/** The sweep's half of IDLE-ALONE: what is read, what is typed, what is remembered, and every way it does nothing. */

const NOW = Date.parse('2026-12-25T02:00:00.000Z');
const MINUTE = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const AT = iso(NOW);

const ferret = (
  id: string,
  over: Partial<WardenSessionView['state']> = {},
  parent?: string,
  mode: 'auto' | 'interactive' = 'auto',
): WardenSessionView => ({
  config: { id, mode, ...(parent === undefined ? {} : { parent }), teammate: id },
  state: {
    status: 'running',
    startedAt: iso(NOW - 300 * MINUTE),
    turnState: 'your-turn',
    turnStateAt: iso(NOW - 30 * MINUTE),
    ...over,
  },
  hasLiveMonitor: true,
});
const lead = ferret('lead', { turnState: 'working' });
const child = ferret('child', {}, 'lead');
const fleet = [lead, child];
const send = (from: string, at: number): ExchangeSend => ({ from, acceptedAt: iso(at), fate: 'delivered' });

function rig(
  over: {
    port?: Partial<WardenIdleAlonePort>;
    fail?: unknown;
    down?: boolean;
    state?: { idleAlone?: IdleAloneMemory };
  } = {},
) {
  const typed: { ferret: string; message: string }[] = [];
  const journal: string[] = [];
  const port: WardenIdleAlonePort = {
    queued: async () => 0,
    openItems: async () => 0,
    endedInError: async () => false,
    ...over.port,
  };
  const run = async (
    options: {
      sendsOf?: (id: string) => readonly ExchangeSend[];
      fleet?: readonly WardenSessionView[];
      enabled?: boolean;
      mayNudge?: boolean;
      stretch?: number;
      heldForLoad?: boolean;
      heldForHour?: boolean;
      lastRows?: readonly { key: string; title: string; name: string; line: string; since: string }[];
      overdue?: ReadonlySet<string>;
      port?: WardenIdleAlonePort | undefined;
      sends?: boolean;
      state?: { idleAlone?: IdleAloneMemory };
    } = {},
  ) =>
    await runIdleAlone({
      idleAlone: 'port' in options ? options.port : port,
      sends:
        options.sends === false
          ? undefined
          : async id => options.sendsOf?.(id) ?? (id === 'child' ? [send('lead', NOW - 40 * MINUTE)] : []),
      nudge: async (id, message) => {
        if (over.fail !== undefined) throw over.fail;
        typed.push({ ferret: id, message });
      },
      journal: type => journal.push(type),
      fleet: options.fleet ?? fleet,
      state: options.state ?? over.state ?? {},
      enabled: options.enabled ?? true,
      mayNudge: options.mayNudge ?? true,
      overdue: options.overdue ?? new Set(),
      watchSinceMs: NOW - 3 * 60 * MINUTE,
      cli: 'fy',
      at: AT,
      down: async () => over.down === true,
      stretch: options.stretch ?? 1,
      ...(options.heldForLoad === undefined ? {} : { heldForLoad: options.heldForLoad }),
      ...(options.heldForHour === undefined ? {} : { heldForHour: options.heldForHour }),
      ...(options.lastRows === undefined ? {} : { lastRows: options.lastRows }),
    });
  return { run, typed, journal };
}

describe('the push', () => {
  it('types ONE push to the ferret and remembers the episode', async () => {
    const r = rig();
    const done = await r.run();
    expect(r.typed).toHaveLength(1);
    expect(r.typed[0]?.ferret).toBe('child');
    expect(done.state.idleAlone?.child?.pushedAt).toBe(AT);
    expect(done.state.idleAlone?.child?.episode).toBe(`child|${iso(NOW - 40 * MINUTE)}`);
    expect(r.journal).toEqual(['fleet.warden_idle_alone_told']);
  });

  it('the next sweep over the same state types nothing more (no circle)', async () => {
    const r = rig();
    const first = await r.run();
    const again = await r.run({ state: first.state });
    expect(r.typed).toHaveLength(1);
    expect(again.state.idleAlone?.child?.pushedAt).toBe(AT);
  });

  it('a push that cannot be typed is not tried again this episode', async () => {
    const r = rig({ fail: new Error('refused') });
    const first = await r.run();
    expect(first.state.idleAlone?.child?.pushFailedAt).toBe(AT);
    expect(r.journal).toEqual(['fleet.warden_idle_alone_failed']);
    const again = await rig({ fail: new Error('refused') }).run({ state: first.state });
    expect(again.state.idleAlone?.child?.pushFailedAt).toBe(AT);
  });

  it('a refusal because the link went is forgotten: nothing was tried', async () => {
    const r = rig({ fail: new OfflineRefusedError() });
    const done = await r.run();
    expect(done.state.idleAlone).toBeUndefined();
    expect(r.journal).toEqual([]);
  });
});

describe('where an answer would show: both ledgers', () => {
  const giver = ferret('giver', { turnState: 'working' });
  const given = [lead, giver, child];
  it('a helper asked by ANOTHER ferret that answered THAT one is not pushed', async () => {
    const r = rig();
    const answered = (id: string): readonly ExchangeSend[] =>
      id === 'child' ? [send('giver', NOW - 40 * MINUTE)] : id === 'giver' ? [send('child', NOW - 20 * MINUTE)] : [];
    await r.run({ fleet: given, sendsOf: answered });
    expect(r.typed).toEqual([]);
  });
  it('the same helper that answered nobody is pushed, and one that answered its lead is not', async () => {
    const silent = rig();
    await silent.run({ fleet: given, sendsOf: id => (id === 'child' ? [send('giver', NOW - 40 * MINUTE)] : []) });
    expect(silent.typed).toHaveLength(1);
    const toLead = rig();
    await toLead.run({
      fleet: given,
      sendsOf: id =>
        id === 'child' ? [send('giver', NOW - 40 * MINUTE)] : id === 'lead' ? [send('child', NOW - 20 * MINUTE)] : [],
    });
    expect(toLead.typed).toEqual([]);
  });
});

describe('held for load: said once, and one push when the load falls', () => {
  it('says it ONCE when it is held, says it goes on ONCE, and pushes ONE time, never two', async () => {
    const r = rig();
    const held = await r.run({ stretch: 3 });
    expect(r.typed).toEqual([]);
    expect(held.heldForLoad).toBe(true);
    expect(r.journal).toEqual(['fleet.warden_idle_alone_held']);
    // Still loaded the next sweep: nothing new is said.
    const still = await r.run({ stretch: 2, heldForLoad: held.heldForLoad });
    expect(still.heldForLoad).toBe(true);
    expect(r.journal).toEqual(['fleet.warden_idle_alone_held']);
    // The load falls: one line, one push.
    const back = await r.run({ stretch: 1, heldForLoad: still.heldForLoad });
    expect(back.heldForLoad).toBe(false);
    expect(r.typed).toHaveLength(1);
    expect(r.journal).toEqual([
      'fleet.warden_idle_alone_held',
      'fleet.warden_idle_alone_resumed',
      'fleet.warden_idle_alone_told',
    ]);
    // The sweeps after it push nothing more.
    await r.run({ stretch: 1, heldForLoad: back.heldForLoad, state: back.state });
    expect(r.typed).toHaveLength(1);
  });

  it('a rule that is off says nothing about load', async () => {
    const r = rig();
    const done = await r.run({ stretch: 3, enabled: false });
    expect(done.heldForLoad).toBe(false);
    expect(r.journal).toEqual([]);
  });
});

describe('the hour cap: said once, and when it lets go', () => {
  const many = Array.from({ length: 21 }, (_, index) => ferret(`c${String(index)}`, {}, 'lead'));
  const crowd = [lead, ...many];
  const ordered = (id: string): readonly ExchangeSend[] =>
    id.startsWith('c') ? [send('lead', NOW - 40 * MINUTE)] : [];
  const pushedBefore = (minutesAgo: number): IdleAloneMemory =>
    Object.fromEntries(
      many.slice(0, 20).map(view => [
        view.config.id,
        {
          episode: `${view.config.id}|${iso(NOW - 40 * MINUTE)}`,
          pushedAt: iso(NOW - minutesAgo * MINUTE),
          wayUpAt: iso(NOW),
        },
      ]),
    );

  it('the 21st push of an hour waits and says so ONCE', async () => {
    const r = rig();
    const first = await r.run({ fleet: crowd, sendsOf: ordered, state: { idleAlone: pushedBefore(30) } });
    expect(r.typed).toEqual([]);
    expect(first.heldForHour).toBe(true);
    expect(r.journal).toEqual(['fleet.warden_idle_alone_held']);
    const again = await r.run({ fleet: crowd, sendsOf: ordered, state: first.state, heldForHour: true });
    expect(again.heldForHour).toBe(true);
    expect(r.journal).toEqual(['fleet.warden_idle_alone_held']);
  });

  it('when the hour has passed it goes on, says so once, and pushes the one that waited', async () => {
    const r = rig();
    const done = await r.run({
      fleet: crowd,
      sendsOf: ordered,
      state: { idleAlone: pushedBefore(90) },
      heldForHour: true,
    });
    expect(done.heldForHour).toBe(false);
    expect(r.typed.map(t => t.ferret)).toEqual(['c20']);
    expect(r.journal).toEqual(['fleet.warden_idle_alone_resumed', 'fleet.warden_idle_alone_told']);
  });
});

describe('every way it does nothing', () => {
  const nothing = async (
    options: Parameters<ReturnType<typeof rig>['run']>[0],
    over: Parameters<typeof rig>[0] = {},
  ) => {
    const r = rig(over);
    const done = await r.run(options);
    expect(r.typed).toEqual([]);
    expect(done.state.idleAlone).toBeUndefined();
    return done;
  };
  it('the Warden is off', async () => {
    await nothing({ enabled: false });
  });
  it('the owner does not let it nudge alone', async () => {
    await nothing({ mayNudge: false });
  });
  it('the internet is down', async () => {
    await nothing({}, { down: true });
  });
  it('the computer is overloaded', async () => {
    await nothing({ stretch: 2 });
  });
  it('no port, or no ledger', async () => {
    await nothing({ port: undefined });
    await nothing({ sends: false });
  });
  it('a read that throws proves nothing: the ferret is left alone', async () => {
    await nothing(
      {},
      {
        port: {
          queued: async () => {
            throw new Error('no queue');
          },
        },
      },
    );
    await nothing(
      {},
      {
        port: {
          openItems: async () => {
            throw new Error('no agenda');
          },
        },
      },
    );
    await nothing(
      {},
      {
        port: {
          endedInError: async () => {
            throw new Error('no transcript');
          },
        },
      },
    );
  });
  it('a ferret with an open item or a message on its way', async () => {
    await nothing({}, { port: { openItems: async () => 2 } });
    await nothing({}, { port: { queued: async () => 1 } });
  });
});

describe('the error words reach the ferret', () => {
  it('a turn cut off by an error is pushed with the error named', async () => {
    const r = rig({ port: { endedInError: async () => true } });
    await r.run();
    expect(r.typed[0]?.message).toContain('an error of the service cut off your last turn');
  });
});

describe('the way up', () => {
  const pushed: IdleAloneMemory = {
    child: { episode: `child|${iso(NOW - 40 * MINUTE)}`, pushedAt: iso(NOW - 11 * MINUTE) },
  };

  it('asks the way up once, with the lead and the choices, and remembers it', async () => {
    const calls: unknown[] = [];
    const r = rig({ port: { wayUp: async stop => void calls.push(stop) } });
    const done = await r.run({ state: { idleAlone: pushed } });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      ferret: 'child',
      lead: 'lead',
      key: `idle-alone:child|${iso(NOW - 40 * MINUTE)}`,
    });
    expect(done.state.idleAlone?.child?.wayUpAt).toBe(AT);
    expect(done.state.idleAlone?.child?.wayUpTo).toBe('lead');
    await r.run({ state: done.state });
    expect(calls).toHaveLength(1);
  });

  it('a way up that throws tells nobody and is not tried again this episode', async () => {
    const r = rig({
      port: {
        wayUp: async () => {
          throw new Error('refused');
        },
      },
    });
    const done = await r.run({ state: { idleAlone: pushed } });
    expect(r.typed).toEqual([]);
    expect(done.state.idleAlone?.child?.wayUpFailedAt).toBe(AT);
  });

  it('a way up refused because the link went keeps what was remembered of the episode (the push)', async () => {
    const r = rig({ fail: new OfflineRefusedError() });
    const done = await r.run({ state: { idleAlone: pushed } });
    expect(r.typed).toEqual([]);
    expect(done.state.idleAlone?.child).toEqual(pushed.child);
  });

  it('with no way up wired the lead is told once, the old way', async () => {
    const r = rig();
    const done = await r.run({ state: { idleAlone: pushed } });
    expect(r.typed).toHaveLength(1);
    expect(r.typed[0]?.ferret).toBe('lead');
    expect(r.typed[0]?.message).toContain('stands still');
    expect(done.state.idleAlone?.child?.wayUpAt).toBe(AT);
  });

  it('report_overdue tells the lead of the same silence: this rule stays out of it', async () => {
    const r = rig();
    await r.run({ state: { idleAlone: pushed }, overdue: new Set(['child']) });
    expect(r.typed).toEqual([]);
  });
});

describe('the rows of "Stuck work" are kept while the rule is held back', () => {
  const rows = [
    {
      key: 'idle:child',
      title: ':rebecca stopped and never said done',
      name: ':rebecca',
      line: ':rebecca stands still: its turn ended 2 hours ago.',
      since: iso(NOW - 120 * MINUTE),
    },
  ];
  it('held for load, or the internet down: the last rows stay, so an item does not leave and come back as new', async () => {
    const r = rig();
    expect((await r.run({ stretch: 3, lastRows: rows })).rows).toEqual(rows);
    const offline = rig({ down: true });
    expect((await offline.run({ lastRows: rows })).rows).toEqual(rows);
  });
});
