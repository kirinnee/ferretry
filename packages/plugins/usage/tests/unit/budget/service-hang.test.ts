/**
 * The minute check of the money limits never hangs (docs/budgets.md): every wait inside the step has a time limit, the stops of every login past
 * its hard limit come first and never wait for each other, and the telling of the owner is outside the step. Time here is the rows' own clock:
 * a wait that is not answered is ended by `clock.elapse`, never by a real timer.
 */
import { describe, it } from 'bun:test';
import type { Pause } from '../../../contract/index.ts';
import should from 'should';
import { METER_WAIT_MS, type MeterRead, SpendMeter } from '../../../daemon/lib/budget/meter.ts';
import { WINDOW_BUCKET_MS } from '../../../daemon/lib/context/fold-state.ts';
import {
  type BudgetConfig,
  type BudgetNotice,
  BudgetService,
  type BudgetSession,
} from '../../../daemon/lib/budget/service.ts';

const START = Date.parse('2026-10-30T12:00:00Z');
const MINUTE = 60_000;

/** Let every answered promise run its continuations. */
const flush = async (): Promise<void> => {
  for (let at = 0; at < 80; at += 1) await Promise.resolve();
};

/** A clock the rows move: `sleep` ends when the rows have moved it far enough, or when it is aborted. */
class Clock {
  now = START;
  #sleepers: { due: number; wake: () => void }[] = [];
  sleep = async (ms: number, signal?: AbortSignal): Promise<void> =>
    await new Promise<void>(resolve => {
      const sleeper = { due: this.now + ms, wake: resolve };
      this.#sleepers.push(sleeper);
      signal?.addEventListener(
        'abort',
        () => {
          this.#sleepers = this.#sleepers.filter(entry => entry !== sleeper);
          resolve();
        },
        { once: true },
      );
    });
  async elapse(ms: number): Promise<void> {
    this.now += ms;
    const due = this.#sleepers.filter(entry => entry.due <= this.now);
    this.#sleepers = this.#sleepers.filter(entry => entry.due > this.now);
    for (const entry of due) entry.wake();
    await flush();
  }
}

/** A port that can be made never to answer, and answers what it held when it is let go. */
class Gate {
  constructor(private readonly clock: Clock) {}
  /** Every call answers, but only after this long on the rows' clock. */
  delayMs = 0;
  hang = false;
  /** Only the NEXT call never answers; the ones after it do. */
  hangFirst = false;
  #held: (() => void)[] = [];
  async pass(): Promise<void> {
    if (this.delayMs > 0) await this.clock.sleep(this.delayMs);
    if (this.hangFirst) {
      this.hangFirst = false;
      await new Promise<void>(resolve => this.#held.push(resolve));
      return;
    }
    if (!this.hang) return;
    await new Promise<void>(resolve => this.#held.push(resolve));
  }
  release(): void {
    this.hang = false;
    const held = this.#held;
    this.#held = [];
    for (const resolve of held) resolve();
  }
}

class Ledger {
  readonly windows: Record<string, { micros: number; calls: number; unpricedCalls: number }> = {};
  constructor(private readonly login: string) {}
  spend(atIso: string, dollars: number): void {
    const bucket = Math.floor(Date.parse(atIso) / WINDOW_BUCKET_MS) * WINDOW_BUCKET_MS;
    this.windows[`${String(bucket)}|${this.login}|claude-opus-5-5`] = {
      micros: dollars * 1_000_000,
      calls: 1,
      unpricedCalls: 0,
    };
  }
}

const session = (id: string, agent: string): BudgetSession => ({ id, name: `name-${id}`, agent });

interface Rig {
  readonly clock: Clock;
  service: BudgetService;
  readonly gate: (name: string) => Gate;
  config: BudgetConfig;
  live: BudgetSession[];
  /** Every stop that was asked for (a late one too), and the ferrets that really stopped. */
  stopCalls: string[];
  stopped: string[];
  /** Every notice that went (raised), the events the Warden would hear, and the keys the record holds. */
  raised: BudgetNotice[];
  told: string[];
  toldWrites: number;
  republished: number;
  remembered: number;
  notifyFails: number;
  notifyCalls: number;
  /** The most stops that ran at the same time. */
  mostStopsAtOnce: number;
  /** What the check said in the daemon log. */
  logs: string[];
  /** The cells of a login, to let it spend more. */
  spendMore: (login: 'office' | 'home', atIso: string, dollars: number) => void;
  /** The owner's open limit notices, and the ones closed. */
  open: { ref: string; id: string }[];
  closed: string[];
  /** How the roster answers: yes, rejects, or the port is not wired at all. */
  complete: 'yes' | 'rejects' | 'absent';
  closeFails: Set<string>;
  recentFails: boolean;
  alternativeFails: boolean;
  /** A new service over the same machine: what a restart does. */
  /** How long one stop takes, on the rows' clock. */
  stopMs: number;
  restart: () => void;
  /** The raise lands but its answer comes late (Asks wrote the item), and a repeat is refused as another wording. */
  conflictOnRepeat: boolean;
}

const BOTH = {
  logins: [
    { id: 'office', budget: { daily: { trigger: 40, hard: 60 } }, agents: ['office'] },
    { id: 'home', budget: { daily: { trigger: 40, hard: 60 } }, agents: ['home'] },
  ],
} satisfies BudgetConfig;

const rig = (options: { officeSpend?: number; restored?: Readonly<Record<string, Pause>> } = {}): Rig => {
  const clock = new Clock();
  const gates = new Map<string, Gate>();
  const gate = (name: string): Gate => {
    const known = gates.get(name) ?? new Gate(clock);
    gates.set(name, known);
    return known;
  };
  const ledgers = { office: new Ledger('office'), home: new Ledger('home') };
  ledgers.office.spend('2026-10-30T11:50:00Z', options.officeSpend ?? 70);
  ledgers.home.spend('2026-10-30T11:50:00Z', 70);
  const ferrets = [
    { id: 's1', login: 'office' },
    { id: 'h1', login: 'home' },
  ];
  const world: Rig = {
    clock,
    gate,
    config: BOTH,
    live: [session('s1', 'office'), session('s2', 'office'), session('h1', 'home'), session('h2', 'home')],
    stopCalls: [],
    stopped: [],
    raised: [],
    told: [],
    toldWrites: 0,
    republished: 0,
    remembered: 0,
    notifyFails: 0,
    notifyCalls: 0,
    mostStopsAtOnce: 0,
    stopMs: 0,
    restart: () => undefined,
    logs: [],
    spendMore: () => undefined,
    open: [],
    closed: [],
    complete: 'yes',
    closeFails: new Set<string>(),
    recentFails: false,
    alternativeFails: false,
    conflictOnRepeat: false,
    service: undefined as unknown as BudgetService,
  };
  const meter = new SpendMeter(
    {
      ferrets: async () => {
        await gate('ferrets').pass();
        return ferrets.map(one => ({ id: one.id, login: one.login, running: true }));
      },
      history: async id => {
        await gate('history').pass();
        await gate(`history:${id}`).pass();
        return [ferrets.find(one => one.id === id)?.login ?? 'office'];
      },
      archived: () => [],
      read: async ids => {
        await gate('read').pass();
        return new Map(
          ids.map((id): [string, MeterRead] => [
            id,
            { status: 'read', cells: { windows: id === 's1' ? ledgers.office.windows : ledgers.home.windows } },
          ]),
        );
      },
    },
    { nowMs: () => clock.now, sleep: clock.sleep, waitMs: METER_WAIT_MS, log: line => world.logs.push(line) },
  );
  const raisedKeys = new Set<string>();
  let stopsNow = 0;
  const make = (): BudgetService =>
    new BudgetService({
      config: async () => {
        await gate('config').pass();
        return world.config;
      },
      hostTimeZone: () => 'UTC',
      meter,
      nowMs: () => clock.now,
      sleep: clock.sleep,
      log: line => world.logs.push(line),
      republish: async () => {
        await gate('republish').pass();
        world.republished += 1;
      },
      remember: async () => {
        await gate('remember').pass();
        world.remembered += 1;
      },
      liveSessions: async agents => {
        // The list of the FIRST login is the one that never answers: nothing can be known of what runs on it, but the other login goes on.
        if (agents.has('office')) await gate('liveSessions').pass();
        return world.live.filter(one => agents.has(one.agent));
      },
      recentSession: async agents => {
        await gate('recentSession').pass();
        if (world.recentFails) throw new Error('no session record');
        return world.live.find(one => agents.has(one.agent)) ?? session('old', [...agents][0] ?? 'office');
      },
      stop: async one => {
        world.stopCalls.push(one.id);
        stopsNow += 1;
        world.mostStopsAtOnce = Math.max(world.mostStopsAtOnce, stopsNow);
        try {
          await gate('stop').pass();
          await gate(`stop:${one.id}`).pass();
          if (world.stopMs > 0) await clock.sleep(world.stopMs);
        } finally {
          stopsNow -= 1;
        }
        world.stopped.push(one.id);
        world.live = world.live.filter(entry => entry.id !== one.id);
      },
      alternative: async () => {
        await gate('alternative').pass();
        if (world.alternativeFails) throw new Error('no logins list');
        return undefined;
      },
      notify: async notice => {
        world.notifyCalls += 1;
        if (world.notifyFails > 0) {
          world.notifyFails -= 1;
          throw new Error('asks refused the raise');
        }
        await gate('notify').pass();
        // Asks keeps one item per key: the same key again is the one item (here: raised once, never twice).
        const key = `${notice.login}|${String(notice.hardUsd)}`;
        if (raisedKeys.has(key)) return;
        raisedKeys.add(key);
        world.raised.push(notice);
      },
      notices: {
        open: async () => {
          await gate('notices.open').pass();
          return [...world.open];
        },
        close: async id => {
          if (world.closeFails.has(id)) throw new Error('asks refused the close');
          world.closed.push(id);
          world.open = world.open.filter(row => row.id !== id);
        },
        ...(world.complete === 'absent'
          ? {}
          : {
              complete: async () => {
                if (world.complete === 'rejects') throw new Error('the roster could not be read');
                return true;
              },
            }),
      },
      told: {
        read: async () => {
          await gate('told.read').pass();
          return world.told;
        },
        write: async keys => {
          await gate('told.write').pass();
          world.toldWrites += 1;
          world.told = [...keys];
        },
      },
    });
  world.spendMore = (login, atIso, dollars) => {
    const bucket = Math.floor(Date.parse(atIso) / WINDOW_BUCKET_MS) * WINDOW_BUCKET_MS;
    ledgers[login].windows[`${String(bucket)}|${login}|claude-opus-5-5`] = {
      micros: dollars * 1_000_000,
      calls: 1,
      unpricedCalls: 0,
    };
  };
  world.service = make();
  world.service.restore(options.restored ?? {});
  world.restart = () => {
    world.service = make();
  };
  return world;
};

/** Move the clock by `ms` in one-second steps, letting what waits for it run. */
const advance = async (r: Rig, ms: number): Promise<void> => {
  for (let at = 0; at < ms; at += 1_000) await r.clock.elapse(1_000);
};

/** One minute: the step through the rows' clock (it must END before the minute is over), then the rest of the minute. */
const minute = async (r: Rig): Promise<{ done: boolean; tookMs: number }> => {
  const from = r.clock.now;
  let done = false;
  void BudgetService.prototype.tick.call(r.service).then(() => {
    done = true;
  });
  await flush();
  while (!done && r.clock.now - from < 3 * MINUTE) await r.clock.elapse(1_000);
  const tookMs = r.clock.now - from;
  await advance(r, Math.max(0, MINUTE - tookMs));
  return { done, tookMs };
};

const ports = [
  'config',
  'ferrets',
  'history',
  'read',
  'remember',
  'republish',
  'liveSessions',
  'stop:s1',
  'recentSession',
  'alternative',
  'notify',
  'told.read',
  'told.write',
] as const;

/** Ports the measure needs: with these never answering at the FIRST minute nothing is known to enforce, so the rows measure once first. */
const needsMeasure = new Set<string>(['config', 'ferrets', 'history', 'read']);

describe('the minute check of the money limits never hangs', () => {
  for (const port of ports) {
    it(`should stop every login's ferrets, and a ferret started later, while ${port} never answers`, async () => {
      const r = rig();
      if (needsMeasure.has(port)) {
        // One whole minute first: the spend is known, then the measure hangs ("old spend, limits and clock of NOW").
        should((await minute(r)).done).be.true();
        r.live.push(session('s5', 'office'), session('h5', 'home'));
      }
      r.gate(port).hang = true;
      const first = await minute(r);
      should(first.done).be.true();
      should(first.tookMs).be.below(MINUTE);
      // The second login is stopped in the same minute although the first one's wait is stuck.
      should(r.stopped).containEql('h1');
      should(r.stopped).containEql('h2');
      if (port !== 'stop:s1' && port !== 'liveSessions') should(r.stopped).containEql('s1');
      if (port !== 'liveSessions') should(r.stopped).containEql('s2');
      // A ferret that starts one minute later is stopped too.
      r.live.push(session('s9', 'office'), session('h9', 'home'));
      const second = await minute(r);
      should(second.done).be.true();
      should(second.tookMs).be.below(MINUTE);
      if (port !== 'liveSessions') should(r.stopped).containEql('s9');
      should(r.stopped).containEql('h9');
    });

    it(`should hold nothing twice and lift nothing when ${port} answers late`, async () => {
      const r = rig();
      if (needsMeasure.has(port)) {
        await minute(r);
        r.live.push(session('s5', 'office'), session('h5', 'home'));
      }
      r.gate(port).hang = true;
      await minute(r);
      await minute(r);
      r.gate(port).release();
      await flush();
      await minute(r);
      await minute(r);
      // No ferret was asked to stop a second time beside a stop that still ran, and none that stopped is stopped again.
      for (const id of new Set(r.stopCalls)) should(r.stopCalls.filter(one => one === id).length).equal(1);
      should(new Set(r.stopped).size).equal(r.stopped.length);
      // Nothing lifted: both logins stay held; exactly one notice per login and one told key each.
      should(Object.keys(r.service.holds()).sort()).eql(['home', 'office']);
      should(r.raised.filter(notice => notice.login === 'office').length).equal(1);
      should(r.raised.filter(notice => notice.login === 'home').length).equal(1);
      should(r.told.length).equal(2);
    });
  }
});

describe('what the minute check keeps when waits are late', () => {
  it('should measure the other login on when one ferret never answers, and still end the step in under a minute', async () => {
    const r = rig();
    r.gate('history:s1').hang = true;
    const step = await minute(r);
    should(step.done).be.true();
    should(step.tookMs).be.below(MINUTE);
    // Only the login of the stuck ferret reads "unread" (partial); the other login is measured and caught.
    should(r.stopped).containEql('h1');
    should(r.stopped).containEql('h2');
  });

  it('should go on with the OLD spend but the limit of NOW: a raise while the measure hangs lets a new ferret run', async () => {
    const r = rig();
    await minute(r);
    r.gate('ferrets').hang = true;
    r.config = {
      logins: [
        { id: 'office', budget: { daily: { trigger: 40, hard: 100 } }, agents: ['office'] },
        ...BOTH.logins.slice(1),
      ],
    };
    r.live.push(session('s5', 'office'), session('h5', 'home'));
    await minute(r);
    // $70 is under the new $100: the office ferret is left alone; the home login is still past its $60 and is stopped.
    should(r.stopped).not.containEql('s5');
    should(r.stopped).containEql('h5');
    should(r.service.holds().home?.level).equal('over_hard');
    should(r.service.holds().office?.level).not.equal('over_hard');
  });

  it('should stop nobody on the old spend of a period that is over while the measure hangs', async () => {
    const r = rig();
    await minute(r);
    r.gate('ferrets').hang = true;
    await advance(r, 13 * 60 * MINUTE);
    r.live.push(session('s5', 'office'), session('h5', 'home'));
    const step = await minute(r);
    should(step.done).be.true();
    should(r.stopped).not.containEql('s5');
    should(r.stopped).not.containEql('h5');
  });

  it('should count a stop that is late as not stopped yet, and say so in the notice', async () => {
    const r = rig();
    r.gate('stop:s1').hang = true;
    await minute(r);
    const office = r.raised.find(notice => notice.login === 'office');
    should(office?.stopped.map(one => one.id)).eql(['s2']);
    should(office?.failed.map(one => one.id)).eql(['s1']);
  });

  it('should raise a notice once when its raise lands late, and send nothing a second time', async () => {
    const r = rig();
    r.gate('notify').hang = true;
    await minute(r);
    await minute(r);
    r.gate('notify').release();
    await flush();
    await minute(r);
    await minute(r);
    // One call per login: a call that was still out is not repeated, and one that landed is not asked again.
    should(r.notifyCalls).equal(2);
    should(r.told.length).equal(2);
  });

  it('should write the told record once the raise has landed, after a restart between the raise and the write', async () => {
    const r = rig();
    r.gate('told.write').hang = true;
    await minute(r);
    should(r.raised).have.length(2);
    r.restart();
    r.gate('told.write').release();
    await flush();
    await minute(r);
    await minute(r);
    // The item is the same one (its raise key); the record holds both limits afterwards.
    should(r.raised).have.length(2);
    should(r.told.length).equal(2);
  });

  it('should stop a few ferrets of one login at a time, never all at once', async () => {
    const r = rig();
    r.live = Array.from({ length: 10 }, (_, at) => session(`s${String(at + 10)}`, 'office'));
    r.gate('stop').hang = true;
    await minute(r);
    // 4 at first; the ones that did not answer step back, the last worker goes on (one more): never all ten.
    should(r.mostStopsAtOnce).be.belowOrEqual(5);
    r.gate('stop').release();
    await flush();
    await minute(r);
    await minute(r);
    should(r.live.filter(one => one.agent === 'office')).have.length(0);
  });

  it('should end the step in under a minute with every port stuck', async () => {
    const r = rig();
    await minute(r);
    for (const port of ports) r.gate(port).hang = true;
    const step = await minute(r);
    should(step.done).be.true();
    should(step.tookMs).be.below(MINUTE);
  });
});

describe('what the minute check does when a late answer or a refusal comes in the telling', () => {
  it('should name a ferret whose stop landed after the minute gave up on it as stopped, in the notice that had not gone yet', async () => {
    const r = rig();
    r.gate('stop:s1').hang = true;
    r.gate('told.read').hang = true;
    await minute(r);
    r.gate('stop:s1').release();
    await flush();
    await minute(r);
    r.gate('told.read').release();
    await flush();
    await minute(r);
    const office = r.raised.find(notice => notice.login === 'office');
    should(office?.stopped.map(one => one.id).sort()).eql(['s1', 's2']);
    should(office?.failed).eql([]);
  });

  it('should tell on with no alternative and on the last session when those two reads refuse', async () => {
    const r = rig();
    r.live = [];
    r.recentFails = true;
    await minute(r);
    // No ferret was running and the last session cannot be read: nobody to tell it on yet; the next minute looks again.
    should(r.raised).have.length(0);
    r.recentFails = false;
    r.alternativeFails = true;
    await minute(r);
    should(r.raised).have.length(2);
  });

  it('should leave a notice a late list cannot show, and go on, when the list of open items never answers', async () => {
    const r = rig();
    r.gate('notices.open').hang = true;
    await minute(r);
    // The hard limit was not held up by it: both logins were stopped and told.
    should(r.stopped).containEql('h1');
    should(r.raised).have.length(2);
  });
});

describe('what the closing of old notices needs to be sure of', () => {
  const item = { ref: 'budget:office:daily:2026-10-31T00:00:00.000Z:h6000', id: 'A7' };

  it('should close the notice of a login that is no longer past its limit when what was spent is known whole', async () => {
    const r = rig({ officeSpend: 50 });
    r.open = [item];
    await minute(r);
    await advance(r, 1_000);
    should(r.closed).eql(['A7']);
  });

  it('should close nothing for "no longer past it" when the roster cannot be read', async () => {
    const r = rig({ officeSpend: 50 });
    r.complete = 'rejects';
    r.open = [item];
    await minute(r);
    await advance(r, 1_000);
    should(r.closed).eql([]);
  });

  it('should close nothing for "no longer past it" when the roster port is not wired', async () => {
    const r = rig({ officeSpend: 50 });
    r.complete = 'absent';
    r.restart();
    r.open = [item];
    await minute(r);
    await advance(r, 1_000);
    should(r.closed).eql([]);
  });

  it('should close nothing for "no longer past it" while the measure has never answered', async () => {
    const r = rig({ officeSpend: 50 });
    r.gate('ferrets').hang = true;
    r.open = [item];
    await minute(r);
    await advance(r, 1_000);
    should(r.closed).eql([]);
  });

  it('should go on with the next item when one close is refused', async () => {
    const r = rig({ officeSpend: 50 });
    r.closeFails.add('A7');
    r.open = [item, { ref: 'budget:office:daily:2026-10-31T00:00:00.000Z:h5000', id: 'A8' }];
    await minute(r);
    await advance(r, 1_000);
    should(r.closed).eql(['A8']);
  });
});

describe('a read that never answers does not leave the check blind', () => {
  /** The first call of this port never answers; the rest do. A login that passes its limit after the hang is stopped within 5 minutes. */
  for (const port of ['config', 'ferrets', 'read', 'liveSessions'] as const) {
    it(`should stop a login that passes its limit after the first ${port} read never answered, within 5 minutes and with no restart`, async () => {
      const r = rig({ officeSpend: port === 'liveSessions' ? 70 : 50 });
      r.gate(port).hangFirst = true;
      await minute(r);
      // The login passes its limit after the hang began.
      r.spendMore('office', '2026-10-30T11:30:00Z', 20);
      for (let at = 0; at < 5 && !r.stopped.includes('s1'); at += 1) await minute(r);
      should(r.stopped).containEql('s1');
      should(r.stopped).containEql('s2');
      should(r.logs.some(line => line.includes('let go and asked anew'))).be.true();
      // The late answer of the first call changes nothing: nobody is stopped twice, one notice per login.
      r.gate(port).release();
      await flush();
      await minute(r);
      should(new Set(r.stopped).size).equal(r.stopped.length);
      should(r.raised.filter(notice => notice.login === 'office')).have.length(1);
      should(r.logs.some(line => line.includes('answers again'))).be.true();
    });
  }
});

const restoredOffice: Readonly<Record<string, Pause>> = {
  office: { period: 'daily', level: 'over_hard', limitUsd: 60, resetsAtMs: START + 12 * 3_600_000, timeZone: 'UTC' },
};

describe('a restart does not open a login that was stopped', () => {
  it('should keep the restored pause while the first list of ferrets takes longer than its limit', async () => {
    const r = rig({ restored: restoredOffice });
    r.gate('ferrets').hangFirst = true;
    for (let at = 0; at < 3; at += 1) {
      await minute(r);
      should(Object.keys(r.service.holds())).containEql('office');
    }
  });

  it('should keep the restored pause for ever while the first list never answers', async () => {
    const r = rig({ restored: restoredOffice });
    r.gate('ferrets').hang = true;
    for (let at = 0; at < 8; at += 1) await minute(r);
    should(Object.keys(r.service.holds())).containEql('office');
  });
});

describe('stops that never end do not take the other stops with them', () => {
  for (const hung of [0, 1, 3, 4]) {
    it(`should stop 24 new ferrets in a few minutes when ${String(hung)} stops never end`, async () => {
      const r = rig();
      r.stopMs = 3_000;
      const stuck = Array.from({ length: hung }, (_, at) => session(`H${String(at)}`, 'office'));
      for (const one of stuck) r.gate(`stop:${one.id}`).hang = true;
      r.live = [...stuck, ...Array.from({ length: 24 }, (_, at) => session(`n${String(at)}`, 'office'))];
      const fresh = (): number => r.stopped.filter(id => id.startsWith('n')).length;
      await minute(r);
      if (hung === 0) should(fresh()).equal(24);
      for (let at = 0; at < 5 && fresh() < 24; at += 1) {
        const step = await minute(r);
        should(step.tookMs).be.below(MINUTE);
      }
      should(fresh()).equal(24);
    });
  }

  it('should tell the owner once every ferret has been asked, not "could not be stopped" for the ones it had no time for yet', async () => {
    const r = rig();
    r.stopMs = 6_000;
    r.live = Array.from({ length: 24 }, (_, at) => session(`n${String(at)}`, 'office'));
    for (let at = 0; at < 4; at += 1) await minute(r);
    const office = r.raised.filter(notice => notice.login === 'office');
    should(office).have.length(1);
    should(office[0]?.stopped).have.length(24);
    should(office[0]?.failed).have.length(0);
  });
});

describe('a read that always takes a little too long does not switch the limit off', () => {
  for (const port of ['config', 'ferrets', 'read', 'liveSessions'] as const) {
    it(`should stop the ferrets of a login while ${port} always answers after 6 s, and say it`, async () => {
      const r = rig();
      r.gate(port).delayMs = 6_000;
      for (let at = 0; at < 6 && !r.stopped.includes('s1'); at += 1) await minute(r);
      should(r.stopped).containEql('s1');
      should(r.stopped).containEql('s2');
      for (let at = 0; at < 3; at += 1) await minute(r);
      // The wait of the other waits (the list of one login) is given more time instead: nothing old is used for it.
      if (port !== 'liveSessions') should(r.logs.some(line => line.includes('times in a row'))).be.true();
    });
  }
});

describe('the list of one login that is always late', () => {
  it('should be said in the log, and the other login is still stopped in the same minute', async () => {
    const r = rig();
    // The first login's list always takes 16 s (its limit is 15 s); nothing of an old list is ever used.
    r.gate('liveSessions').delayMs = 16_000;
    for (let at = 0; at < 4; at += 1) await minute(r);
    should(
      r.logs.some(line => line.includes('"live:office" has answered after its 15 s limit 3 times in a row')),
    ).be.true();
    should(r.stopped).containEql('h1');
    should(r.stopped).not.containEql('s1');
  });
});

describe('the two reads of the telling that are always late', () => {
  it('should tell each login once when the told record always answers after 6 s', async () => {
    const r = rig();
    r.gate('told.read').delayMs = 6_000;
    for (let at = 0; at < 60; at += 1) await minute(r);
    should(r.stopped).have.length(4);
    should(r.raised.filter(notice => notice.login === 'office')).have.length(1);
    should(r.raised.filter(notice => notice.login === 'home')).have.length(1);
  });

  it('should tell each login once when nobody runs on it and the last session always answers after 6 s', async () => {
    const r = rig();
    r.live = [];
    r.gate('recentSession').delayMs = 6_000;
    for (let at = 0; at < 60; at += 1) await minute(r);
    should(r.raised.filter(notice => notice.login === 'office')).have.length(1);
    should(r.raised.filter(notice => notice.login === 'home')).have.length(1);
  });
});
