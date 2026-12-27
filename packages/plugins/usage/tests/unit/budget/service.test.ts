import { describe, it } from 'bun:test';
import type { Pause } from '../../../contract/index.ts';
import should from 'should';
import { type MeterRead, SpendMeter } from '../../../daemon/lib/budget/meter.ts';
import { WINDOW_BUCKET_MS } from '../../../daemon/lib/context/fold-state.ts';
import { budgetNoticeRef, budgetNoticeText } from '../../../daemon/lib/budget/notice.ts';
import {
  type BudgetConfig,
  type BudgetNotice,
  BudgetService,
  type BudgetSession,
} from '../../../daemon/lib/budget/service.ts';

/** A ferret's cost cells, set by the test: each `spend` is one request costing `dollars`, in the 15-minute cell it was made in. */
class Ledger {
  readonly windows: Record<string, { micros: number; calls: number; unpricedCalls: number }> = {};
  spend(atIso: string, dollars: number): void {
    const bucket = Math.floor(Date.parse(atIso) / WINDOW_BUCKET_MS) * WINDOW_BUCKET_MS;
    const key = `${String(bucket)}|office|claude-opus-5-5`;
    const held = this.windows[key] ?? { micros: 0, calls: 0, unpricedCalls: 0 };
    this.windows[key] = {
      micros: held.micros + dollars * 1_000_000,
      calls: held.calls + 1,
      unpricedCalls: held.unpricedCalls,
    };
  }
}

interface World {
  now: number;
  config: BudgetConfig;
  live: BudgetSession[];
  republished: number;
  stopped: string[];
  /** The reason each stop was given, in order: it is what the ferret's cause record says. */
  reasons: string[];
  failing: Set<string>;
  notices: BudgetNotice[];
  told: string[];
  /** The refs of items this service closed (a closed item is not raised again under its key). */
  closedRefs: Set<string>;
  /** A publish that throws, as the provisioner does when it refuses an unrelated runtime. */
  publishFails?: boolean;
  /** The ferrets' turns cannot be read (no reader is bound, or every read fails). */
  unreadable?: boolean;
  /** A told record that can be neither read nor written. */
  toldBroken?: boolean;
  /** How many of the next notices fail to go (Asks refused the raise): each is tried again at the next tick. */
  notifyFails?: number;
  /** Sessions the Warden moves to another login instead of their being stopped. Absent: no mover is wired. */
  movable?: Set<string>;
  relocated?: string[];
  /** The owner's OPEN limit notices on Asks (what `notify` raised and nobody closed or answered), and the ones this service closed. */
  open: { ref: string; id: string }[];
  closed: string[];
  /** Raised so far (an id each), kept so a closed item is never raised under the same id again. */
  raised: number;
  /** `false`: the ferrets' roster came back short (a record not read): what was spent is not known whole. */
  rosterComplete?: boolean;
  /** Asks never answers the list of open items. */
  openNever?: boolean;
  /** Asks answers the list only once this resolves (a slow list). */
  openGate?: Promise<void>;
}

function serviceOver(
  world: World,
  ledger: Ledger,
  restored: Readonly<Record<string, Pause>> = {},
  remembered: Readonly<Record<string, Pause>>[] = [],
): BudgetService {
  const meter = new SpendMeter({
    ferrets: async () => [{ id: 's1', login: 'office', running: true }],
    history: async () => ['office'],
    archived: () => [],
    read: async ids =>
      new Map(
        ids.map((id): [string, MeterRead] => [
          id,
          world.unreadable === true ? { status: 'unread' } : { status: 'read', cells: { windows: ledger.windows } },
        ]),
      ),
  });
  const service = new BudgetService({
    config: async () => {
      if (world.config === undefined) throw new Error('the fleet manifest could not be read');
      return world.config;
    },
    hostTimeZone: () => 'UTC',
    meter,
    nowMs: () => world.now,
    // These rows never wait out a time limit: a wait that is not answered here is simply not ended (service-hang.test.ts runs a clock).
    sleep: async (_ms, signal) =>
      await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true })),
    republish: async () => {
      if (world.publishFails === true) throw new Error('fleet_change_refused: another runtime is broken');
      world.republished += 1;
    },
    liveSessions: async agents => world.live.filter(session => agents.has(session.agent)),
    recentSession: async () => ({ id: 's0', name: 'old', agent: 'office' }),
    ...(world.movable === undefined
      ? {}
      : {
          relocate: async (session: BudgetSession) => {
            if (!world.movable?.has(session.id)) return false;
            world.relocated?.push(session.id);
            world.live = world.live.filter(entry => entry.id !== session.id);
            return true;
          },
        }),
    stop: async (session, reason) => {
      if (world.failing.has(session.id)) throw new Error('pane refused to die');
      world.stopped.push(session.id);
      world.reasons.push(reason);
      world.live = world.live.filter(entry => entry.id !== session.id);
    },
    alternative: async () => 'home',
    notify: async notice => {
      if ((world.notifyFails ?? 0) > 0) {
        world.notifyFails = (world.notifyFails ?? 0) - 1;
        throw new Error('asks refused the raise');
      }
      world.notices.push(notice);
      // Asks keeps one item per raise key: the same key again raises nothing.
      const ref = budgetNoticeRef(notice);
      if (!world.open.some(row => row.ref === ref) && !world.closedRefs.has(ref)) {
        world.raised += 1;
        world.open.push({ ref, id: `A${String(world.raised)}` });
      }
    },
    notices: {
      complete: async () => world.rosterComplete !== false,
      open: async () => {
        if (world.openNever === true) return await new Promise<never>(() => undefined);
        if (world.openGate !== undefined) await world.openGate;
        return [...world.open];
      },
      close: async id => {
        const row = world.open.find(entry => entry.id === id);
        world.closed.push(id);
        if (row !== undefined) world.closedRefs.add(row.ref);
        world.open = world.open.filter(entry => entry.id !== id);
      },
    },
    told: {
      read: async () => {
        if (world.toldBroken === true) throw new Error('EACCES');
        return world.told;
      },
      write: async keys => {
        if (world.toldBroken === true) throw new Error('EACCES');
        world.told = [...keys];
      },
    },
    remember: async holds => {
      remembered.push(holds);
    },
  });
  service.restore(restored);
  // A real tick never waits for the closing of notices; the rows do, so they can read what it did.
  const plainTick = service.tick.bind(service);
  service.tick = async () => {
    await plainTick();
    await service.idle();
  };
  return service;
}

const freshWorld = (): World => ({
  now: Date.parse('2026-10-30T12:00:00Z'),
  config: {
    logins: [{ id: 'office', budget: { daily: { trigger: 40, hard: 60 } }, agents: ['office'] }],
  },
  live: [
    { id: 's1', name: 'hadi', agent: 'office' },
    { id: 's2', name: 'marin', agent: 'office' },
    { id: 's3', name: 'other', agent: 'home' },
  ],
  republished: 0,
  stopped: [],
  reasons: [],
  failing: new Set(),
  notices: [],
  told: [],
  closedRefs: new Set(),
  open: [],
  closed: [],
  raised: 0,
});

const RESTORED: Pause = {
  period: 'daily',
  level: 'over_trigger',
  limitUsd: 40,
  resetsAtMs: Date.parse('2026-10-31T00:00:00Z'),
  timeZone: 'UTC',
};

describe('BudgetService, a tick that could not measure', () => {
  it('should keep a restored pause and read the amount as partial when the ferrets cannot be read', async () => {
    const world = { ...freshWorld(), unreadable: true };
    const remembered: Readonly<Record<string, Pause>>[] = [];
    const service = serviceOver(world, new Ledger(), { office: RESTORED }, remembered);

    await service.tick();
    await service.tick();

    should(service.holds()).eql({ office: RESTORED });
    should(service.view('office')).match({ partial: true, measured: true });
    should(remembered.at(-1)).eql({ office: RESTORED });
  });

  it('should lift a restored pause once a tick has measured the login completely and it is under its limits', async () => {
    const world = { ...freshWorld(), unreadable: true };
    const service = serviceOver(world, new Ledger(), { office: RESTORED });
    await service.tick();
    should(service.holds()).eql({ office: RESTORED });

    world.unreadable = false;
    await service.tick();

    should(service.holds()).eql({});
    should(service.view('office')?.partial).equal(undefined);
    // And a later unreadable tick does not bring the old pause back.
    world.unreadable = true;
    await service.tick();
    should(service.holds()).eql({});
  });

  it('should not keep a restored pause past its reset, nor for a login whose budget was removed', async () => {
    const reset = { ...freshWorld(), unreadable: true, now: Date.parse('2026-10-31T00:30:00Z') };
    const afterReset = serviceOver(reset, new Ledger(), {
      office: { ...RESTORED, resetsAtMs: Date.parse('2026-10-31T00:00:00Z') },
    });
    await afterReset.tick();
    should(afterReset.holds()).eql({});

    const removed = { ...freshWorld(), unreadable: true };
    const service = serviceOver(removed, new Ledger(), { office: RESTORED });
    removed.config = { logins: [] };
    await service.tick();
    should(service.holds()).eql({});
  });

  it('should still raise a new hold on a partial amount that already crosses a limit', async () => {
    const world = freshWorld();
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', 45);
    const service = serviceOver(world, ledger, { office: { ...RESTORED, level: 'over_hard', limitUsd: 60 } });
    await service.tick();
    should(service.holds().office).match({ level: 'over_trigger', limitUsd: 40 });
  });
});

describe('BudgetService', () => {
  it('should publish once at the start, and again only when what it holds moves', async () => {
    const world = freshWorld();
    const ledger = new Ledger();
    const service = serviceOver(world, ledger);
    ledger.spend('2026-10-30T09:00:00Z', 10);
    await service.tick();
    should(world.republished).equal(1);
    should(service.holds()).eql({});
    should(service.view('office')).match({ level: 'ok', measured: true, timeZone: 'UTC', timeZoneSet: false });
    should(service.view('office')?.daily).match({ trigger: 40, hard: 60, spentUsd: 10, level: 'ok' });
    await service.tick();
    should(world.republished).equal(1);

    // Past the trigger: held, published, nothing stopped.
    ledger.spend('2026-10-30T10:00:00Z', 31);
    await service.tick();
    should(world.republished).equal(2);
    should(service.holds().office).match({ period: 'daily', level: 'over_trigger', limitUsd: 40 });
    should(world.stopped).eql([]);
    should(world.notices).eql([]);
    // More spend under the hard limit moves no hold, so nothing is published again.
    ledger.spend('2026-10-30T11:00:00Z', 5);
    await service.tick();
    should(world.republished).equal(2);
  });

  it('should stop every live ferret on the login past its hard limit and tell the owner once', async () => {
    const world = freshWorld();
    const ledger = new Ledger();
    const service = serviceOver(world, ledger);
    ledger.spend('2026-10-30T09:00:00Z', 61);
    await service.tick();
    should(world.stopped).eql(['s1', 's2']);
    // The cause record says WHY: the login's spend cap, naming the login and the limit. NOT the amount: other ferrets can read it.
    should(world.reasons).eql(
      Array(2).fill('login spend limit: "office" is past its hard limit of $60.00 this day on this machine'),
    );
    should(world.notices).have.length(1);
    should(world.notices[0]).match({
      login: 'office',
      period: 'daily',
      spentUsd: 61,
      hardUsd: 60,
      alternative: 'home',
      anchor: { id: 's1' },
      resetsAtMs: Date.parse('2026-10-31T00:00:00Z'),
    });
    should(world.notices[0]?.stopped.map(session => session.name)).eql(['hadi', 'marin']);
    should(world.told).eql(['office|daily|2026-10-30T00:00:00.000Z|6000']);
    should(service.view('office')?.level).equal('over_hard');

    // A ferret that started anyway is stopped too, and the owner is not told again.
    world.live.push({ id: 's4', name: 'late', agent: 'office' });
    await service.tick();
    should(world.stopped).eql(['s1', 's2', 's4']);
    should(world.notices).have.length(1);
  });

  it('should still name the ferrets it stopped when the first notice could not go, and tell once it can', async () => {
    const world = { ...freshWorld(), notifyFails: 1 };
    const ledger = new Ledger();
    const service = serviceOver(world, ledger);
    ledger.spend('2026-10-30T09:00:00Z', 61);

    // The first tick stops both ferrets; its notice is refused, so nothing is told and nothing is recorded as told.
    await service.tick();
    should(world.stopped).eql(['s1', 's2']);
    should(world.notices).have.length(0);
    should(world.told).eql([]);

    // The next tick finds nothing running, yet the notice still names what was stopped (never "no ferret was running").
    await service.tick();
    should(world.notices).have.length(1);
    should(world.notices[0]?.stopped.map(session => session.name)).eql(['hadi', 'marin']);
    should(world.told).eql(['office|daily|2026-10-30T00:00:00.000Z|6000']);

    // And once it went, it is not said again.
    await service.tick();
    should(world.notices).have.length(1);
  });

  it('should let the Warden move a ferret past the hard limit instead of stopping it, and say so', async () => {
    const world = { ...freshWorld(), movable: new Set(['s1']), relocated: [] as string[] };
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', 61);
    await serviceOver(world, ledger).tick();
    should(world.relocated).eql(['s1']);
    should(world.stopped).eql(['s2']);
    should(world.notices[0]?.relocated?.map(session => session.name)).eql(['hadi']);
    should(world.notices[0]?.stopped.map(session => session.name)).eql(['marin']);
  });

  it('should not tell the owner twice across a restart, and tell them again in the next period', async () => {
    const world = freshWorld();
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', 61);
    await serviceOver(world, ledger).tick();
    should(world.notices).have.length(1);
    // The daemon restarts: a new service, the same told record.
    world.live.push({ id: 's5', name: 'resumed', agent: 'office' });
    await serviceOver(world, ledger).tick();
    should(world.notices).have.length(1);
    should(world.stopped).containEql('s5');
    // The next day starts clean; a new overspend is a new notice.
    world.now = Date.parse('2026-10-31T12:00:00Z');
    const nextDay = serviceOver(world, ledger);
    await nextDay.tick();
    should(nextDay.holds()).eql({});
    ledger.spend('2026-10-31T10:00:00Z', 70);
    await nextDay.tick();
    should(world.notices).have.length(2);
  });

  it('should start from the holds the last daemon published, and keep the ones it publishes', async () => {
    const world = freshWorld();
    const ledger = new Ledger();
    const held: Pause = {
      period: 'daily',
      level: 'over_trigger',
      limitUsd: 40,
      resetsAtMs: Date.parse('2026-10-31T00:00:00Z'),
      timeZone: 'UTC',
    };
    const lapsed: Pause = { ...held, resetsAtMs: Date.parse('2026-10-30T00:00:00Z') };
    const remembered: Readonly<Record<string, Pause>>[] = [];
    const service = serviceOver(world, ledger, { office: held, home: lapsed }, remembered);
    // Before the first count: a publish now still holds the login.
    should(service.holds()).eql({ office: held });
    ledger.spend('2026-10-30T09:00:00Z', 45);
    await service.tick();
    should(service.holds().office).match({ level: 'over_trigger' });
    should(remembered).have.length(1);
    should(Object.keys(remembered[0] ?? {})).eql(['office']);
  });

  it('should stop the ferrets past a hard limit even while the fleet will not publish', async () => {
    // Security regression: the stop used to wait on the publish, so a fleet that refused to publish kept
    // a login's ferrets running past their hard limit for as long as the publish kept failing.
    const world = freshWorld();
    world.publishFails = true;
    const ledger = new Ledger();
    const service = serviceOver(world, ledger);
    ledger.spend('2026-10-30T09:00:00Z', 100);
    await service.tick();
    should(world.republished).equal(0);
    should(world.stopped).eql(['s1', 's2']);
    should(world.notices).have.length(1);
    // The publish is tried again on the next tick, and lands once the fleet will take it.
    world.publishFails = false;
    await service.tick();
    should(world.republished).equal(1);
  });

  it('should keep every hold and publish nothing while the configuration cannot be read', async () => {
    // A manifest read error used to read as "no runtimes": $0 spent, every hold lifted and published.
    const world = freshWorld();
    const ledger = new Ledger();
    const service = serviceOver(world, ledger);
    ledger.spend('2026-10-30T09:00:00Z', 45);
    await service.tick();
    const held = service.holds();
    should(held.office).match({ level: 'over_trigger' });
    const published = world.republished;
    const working = world.config;
    world.config = undefined as unknown as BudgetConfig;
    await service.tick();
    should(service.holds()).eql(held);
    should(world.republished).equal(published);
    world.config = working;
  });

  it('should tell the owner once even when the told record can be neither read nor written', async () => {
    const world = freshWorld();
    world.toldBroken = true;
    const ledger = new Ledger();
    const service = serviceOver(world, ledger);
    ledger.spend('2026-10-30T09:00:00Z', 61);
    await service.tick();
    await service.tick();
    await service.tick();
    should(world.notices).have.length(1);
  });

  it('should name a ferret it could not stop and try it again next tick', async () => {
    const world = freshWorld();
    world.failing.add('s2');
    const ledger = new Ledger();
    const service = serviceOver(world, ledger);
    ledger.spend('2026-10-30T09:00:00Z', 61);
    await service.tick();
    should(world.notices[0]?.failed.map(session => session.id)).eql(['s2']);
    world.failing.clear();
    await service.tick();
    should(world.stopped).eql(['s1', 's2']);
  });

  it("should anchor the notice on the login's last session when nothing was running", async () => {
    const world = freshWorld();
    world.live = [];
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', 61);
    await serviceOver(world, ledger).tick();
    should(world.notices[0]).match({ anchor: { id: 's0' }, stopped: [] });
  });

  it('should count days in the zone machine.yaml names', async () => {
    const world = freshWorld();
    world.config = { ...world.config, timeZone: 'America/Los_Angeles' };
    const ledger = new Ledger();
    // 05:00 UTC on the 30th is still the 29th in Los Angeles: yesterday there.
    ledger.spend('2026-10-30T05:00:00Z', 45);
    const service = serviceOver(world, ledger);
    await service.tick();
    should(service.view('office')).match({ timeZone: 'America/Los_Angeles', timeZoneSet: true, level: 'ok' });
    should(service.view('office')?.daily?.resetsAt).equal('2026-10-31T07:00:00.000Z');
  });

  it('should hold nothing and read nothing for a machine with no budget', async () => {
    const world = freshWorld();
    world.config = { logins: [] };
    const service = serviceOver(world, new Ledger());
    await service.tick();
    should(service.holds()).eql({});
    should(service.view('office')).be.undefined();
  });
});

describe('BudgetService, a restored pause and the limit it was made for', () => {
  it('should drop a restored pause whose limit is not the configured one any more, even while a ferret is not read', async () => {
    // Restored at $40; the owner has raised the trigger to $400; one ferret is not read (the amount is partial).
    const world = { ...freshWorld(), unreadable: true };
    world.config = {
      logins: [{ id: 'office', budget: { daily: { trigger: 400, hard: 600 } }, agents: ['office'] }],
    };
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', 50);
    const service = serviceOver(world, ledger, { office: RESTORED });

    await service.tick();

    should(service.holds()).eql({});
  });

  it('should keep a restored pause whose limit is still the configured one while a ferret is not read', async () => {
    const world = { ...freshWorld(), unreadable: true };
    const service = serviceOver(world, new Ledger(), { office: RESTORED });

    await service.tick();

    should(service.holds()).eql({ office: RESTORED });
  });
});

describe('BudgetService, requests with no price', () => {
  /** One request at `dollars` that has a price, and `unpriced` that have none, in the same quarter hour. */
  const ledgerWith = (dollars: number, unpriced: number): Ledger => {
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', dollars);
    const [key] = Object.keys(ledger.windows);
    const held = ledger.windows[key as string];
    if (held !== undefined)
      ledger.windows[key as string] = { ...held, calls: held.calls + unpriced, unpricedCalls: unpriced };
    return ledger;
  };

  it('should say the amount is at least to the owner, and give the lead the limit and no amount, when a request had no price', async () => {
    const world = freshWorld();
    const service = serviceOver(world, ledgerWith(61, 2));

    await service.tick();

    should(service.view('office')).match({ unpriced: 2, requests: 3, level: 'over_hard' });
    should(world.stopped).eql(['s1', 's2']);
    should(world.reasons[0]).not.containEql('61');
    should(world.notices[0]?.unpriced).equal(2);
  });

  it('should not mention a price when every request had one', async () => {
    const world = freshWorld();
    const service = serviceOver(world, ledgerWith(61, 0));

    await service.tick();

    should(world.notices[0]?.unpriced).be.undefined();
    should(world.notices[0]?.partial).be.undefined();
  });

  it('should carry the count of requests so most-unpriced can be told from a few', async () => {
    const world = freshWorld();
    const service = serviceOver(world, ledgerWith(1, 5));

    await service.tick();

    should(service.view('office')).match({ unpriced: 5, requests: 6, level: 'ok' });
  });
});

describe('budgetNoticeText', () => {
  const notice: BudgetNotice = {
    anchor: { id: 's1', name: 'hadi', agent: 'office' },
    login: 'office',
    period: 'daily',
    spentUsd: 61.234,
    hardUsd: 60,
    resetsAtMs: Date.parse('2026-10-31T07:00:00Z'),
    timeZone: 'America/Los_Angeles',
    stopped: [
      { id: 's1', name: 'hadi', agent: 'office' },
      { id: 's2', name: 'marin', agent: 'office' },
    ],
    failed: [],
    alternative: 'home',
  };

  it('should say the spend is at least the figure, and the limit may have acted late, when it is a floor', () => {
    for (const patch of [{ unpriced: 1 }, { partial: true as const }]) {
      const text = budgetNoticeText({ ...notice, ...patch }, 'fy', 'Office EC2');
      should(text.summary).match(/spent at least \$61\.23 today on Office EC2/u);
      should(text.body).match(/Some use is not counted, so the hard limit may have acted late\./u);
    }
    should(budgetNoticeText(notice, 'fy', 'Office EC2').body).not.match(/acted late/u);
  });

  it('should name the spend on this machine, the ferrets stopped and the way forward', () => {
    const text = budgetNoticeText(notice, 'fy', 'Office EC2');
    should(text.ref).equal(budgetNoticeRef(notice));
    should(text.title).equal('office hit its $60.00 daily spend limit');
    should([text.limit, text.resets]).eql(['$60.00', 'Sat 12:00 AM PDT']);
    should(text.body).match(/raise the limit: `fy login budget office --daily-hard <amount>`/u);
    should(text.summary).match(/\$61\.23 today on Office EC2, past its \$60\.00 hard limit/u);
    should(text.body).match(/Stopped, with their turns saved: :hadi, :marin\./u);
    should(text.body).match(/such as home, or raise the limit\. It resets Sat 12:00 AM PDT\./u);
    should(text.body).match(/Ferretry does not move them for you\./u);
    should(text.body.match(/Sat 12:00 AM PDT/gu)).have.length(1);
  });

  it("should word the reset in the zone the owner's device reported, else the budget's, never as an ISO time", () => {
    const away = budgetNoticeText(notice, 'fy', 'box', 'Asia/Singapore');
    should(away.resets).equal('Sat 3:00 PM GMT+8');
    should(away.body).match(/It resets Sat 3:00 PM GMT\+8\./u);
    should(budgetNoticeText(notice, 'fy', 'box', undefined).resets).equal('Sat 12:00 AM PDT');
    should(away.body).not.match(/\d{4}-\d{2}-\d{2}T/u);
  });

  it('should name the ferrets the Warden moved, and not say that nothing ran', () => {
    const text = budgetNoticeText({ ...notice, stopped: [], relocated: [notice.anchor] }, 'fy', 'box');
    should(text.body).match(/Moved to another login by the Warden: :hadi\./u);
    should(text.body).not.match(/No ferret was running/u);
  });

  it('should say so when nothing ran, and name the ferrets it could not stop', () => {
    const quiet = budgetNoticeText({ ...notice, stopped: [], failed: [] }, 'fy', 'box');
    should(quiet.body).match(/No ferret was running on it\./u);
    should(quiet.body).match(/^Start new work on another login, such as home, or raise the limit\. It resets /u);
    const stuck = budgetNoticeText({ ...notice, stopped: [], failed: [notice.anchor] }, 'fy', 'box');
    should(stuck.body).match(/Could not stop yet .*:hadi/u);
    // Ferrets that could NOT be stopped were running: "No ferret was running" is only for stopped, moved AND failed all empty.
    should(stuck.body).not.match(/No ferret was running/u);
    should(stuck.body).not.match(/ {2}|\n\n|^ | $/mu);
    should(quiet.body).match(/No ferret was running on it\./u);
    should(quiet.body).not.match(/ {2}|\n\n|^ | $/mu);
    const moved = budgetNoticeText({ ...notice, stopped: [], failed: [], relocated: [notice.anchor] }, 'fy', 'box');
    should(moved.body).not.match(/No ferret was running/u);
    should(moved.body).not.match(/ {2}|\n\n|^ | $/mu);
  });

  /** What the Updates row shows: the body with line breaks folded, cut at 160 (`summaryOf` in core Asks' rows.ts). */
  const rowOf = (body: string): string => body.replace(/\s+/gu, ' ').trim().slice(0, 160);
  const LONG = 'a-login-id-of-32-characters-xxxx';

  it('should put the way on, complete with its end, inside the first 160 characters the Updates row shows', () => {
    should(LONG).have.length(32);
    const cases: ReadonlyArray<readonly [string, Partial<BudgetNotice>]> = [
      ['ferrets stopped, with an alternative', {}],
      ['ferrets stopped, no alternative', { alternative: undefined }],
      ['nothing running, with an alternative', { stopped: [], failed: [] }],
      ['nothing running, no alternative', { stopped: [], failed: [], alternative: undefined }],
      ['could not stop', { stopped: [], failed: [notice.anchor] }],
      ['weekly (its end carries a date)', { period: 'weekly', resetsAtMs: Date.parse('2026-11-02T08:00:00Z') }],
      ['a 32-character login and alternative', { login: LONG, alternative: LONG }],
      ['weekly, long login and alternative, far zone', { period: 'weekly', login: LONG, alternative: LONG }],
    ];
    for (const [label, patch] of cases) {
      for (const zone of [undefined, 'Asia/Singapore']) {
        const text = budgetNoticeText({ ...notice, ...patch }, 'fy', 'Office EC2', zone);
        const row = rowOf(text.body);
        const alternative = 'alternative' in patch ? patch.alternative : notice.alternative;
        const way =
          (patch.stopped?.length ?? 1) + (patch.failed?.length ?? 0) === 0
            ? 'Start new work on another login'
            : 'To carry on now, start the same work on another login';
        const such = alternative === undefined ? '' : `, such as ${alternative}`;
        const first = `${way}${such}, or raise the limit. It resets ${text.resets}.`;
        should.ok(row.startsWith(first), `${label}: the row shows "${row}"`);
        should.ok(text.body.split(text.resets).length === 2, `${label}: the end is said once`);
      }
    }
  });

  it('should keep every fact the body had, after the way on', () => {
    const text = budgetNoticeText(
      { ...notice, unpriced: 1, failed: [notice.anchor], relocated: [notice.anchor] },
      'fy',
      'box',
    );
    for (const fact of [
      'spent at least $61.23 today on box, past its $60.00 hard limit',
      'Some use is not counted, so the hard limit may have acted late.',
      'Stopped, with their turns saved: :hadi, :marin.',
      'Moved to another login by the Warden: :hadi.',
      'Could not stop yet (tried again every minute): :hadi.',
      'Ferretry does not move them for you.',
      'resume them with `fy resume <id>`',
      'raise the limit: `fy login budget office --daily-hard <amount>` (a raise waits for your confirmation)',
    ])
      should(text.body).containEql(fact);
  });
});

// ── the limit notice closes by itself (docs/budgets.md) ──────────────────────────────────────────────────────────────────────────
const budgetOf = (hard: number, trigger = hard * 0.8) => ({
  logins: [{ id: 'office', budget: { daily: { trigger, hard } }, agents: ['office'] }],
});

/** A login past its $60 daily hard limit, the notice raised and open. */
async function hit(): Promise<{ world: World; ledger: Ledger; service: BudgetService }> {
  const world = freshWorld();
  const ledger = new Ledger();
  ledger.spend('2026-10-30T09:00:00Z', 61);
  const service = serviceOver(world, ledger);
  await service.tick();
  should(world.open).have.length(1);
  return { world, ledger, service };
}

describe('BudgetService, the limit notice closes by itself', () => {
  it('should close the item, and tell nobody, once the raised limit is in effect', async () => {
    const { world, service } = await hit();
    const first = world.open[0];
    world.config = budgetOf(100);
    await service.tick();
    should(world.closed).eql([first?.id]);
    should(world.open).eql([]);
    // Nobody was told: no second notice, no ferret stopped or written to again.
    should(world.notices).have.length(1);
    should(world.stopped).eql(['s1', 's2']);
  });

  it('should leave the item open while a raise is only held (the limit in effect is still the old one)', async () => {
    const { world, service } = await hit();
    await service.tick();
    await service.tick();
    should(world.closed).eql([]);
    should(world.open).have.length(1);
  });

  it('should close it when the period resets, and when the limit is removed or the login has no budget any more', async () => {
    const reset = await hit();
    reset.world.now = Date.parse('2026-10-31T00:30:00Z');
    await reset.service.tick();
    should(reset.world.open).eql([]);

    const removed = await hit();
    removed.world.config = { logins: [] };
    await removed.service.tick();
    should(removed.world.open).eql([]);

    const weeklyOnly = await hit();
    weeklyOnly.world.config = {
      logins: [{ id: 'office', budget: { weekly: { trigger: 400, hard: 500 } }, agents: ['office'] }],
    };
    await weeklyOnly.service.tick();
    should(weeklyOnly.world.open).eql([]);
  });

  it('should close it though the NEW trigger is passed too: the hard limit no longer holds it', async () => {
    const { world, service } = await hit();
    world.config = budgetOf(100, 50);
    await service.tick();
    should(world.open).eql([]);
    should(service.holds().office).match({ level: 'over_trigger', limitUsd: 50 });
  });

  it('should never touch an item the owner answered or dismissed (only open ones are listed)', async () => {
    const { world, service } = await hit();
    // The owner dismissed it: Asks no longer lists it as open.
    world.open = [];
    world.config = budgetOf(100);
    await service.tick();
    should(world.closed).eql([]);
  });

  it('should raise a NEW item for a second hit of a higher limit the same day, and close the first', async () => {
    const { world, ledger, service } = await hit();
    const first = world.open[0];
    world.config = budgetOf(100);
    await service.tick();
    ledger.spend('2026-10-30T10:00:00Z', 45);
    await service.tick();
    should(world.notices).have.length(2);
    should(world.notices[1]).match({ hardUsd: 100 });
    should(world.open).have.length(1);
    should(world.open[0]?.id).not.equal(first?.id);
    should(world.open[0]?.ref).not.equal(first?.ref);
    should(world.closed).eql([first?.id]);
    should(world.told).eql([
      'office|daily|2026-10-30T00:00:00.000Z|6000',
      'office|daily|2026-10-30T00:00:00.000Z|10000',
    ]);
  });

  it('should not raise a second item for the same limit again after a restart', async () => {
    const { world, ledger } = await hit();
    await serviceOver(world, ledger).tick();
    await serviceOver(world, ledger).tick();
    should(world.notices).have.length(1);
    should(world.open).have.length(1);
  });

  it('should keep a weekly item while the weekly limit holds, though the daily one was raised', async () => {
    const world = freshWorld();
    world.config = {
      logins: [
        {
          id: 'office',
          budget: { daily: { trigger: 500, hard: 600 }, weekly: { trigger: 40, hard: 60 } },
          agents: ['office'],
        },
      ],
    };
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', 61);
    const service = serviceOver(world, ledger);
    await service.tick();
    should(world.open.map(row => row.ref.split(':')[2])).eql(['weekly']);
    world.config = {
      logins: [
        {
          id: 'office',
          budget: { daily: { trigger: 700, hard: 800 }, weekly: { trigger: 40, hard: 60 } },
          agents: ['office'],
        },
      ],
    };
    await service.tick();
    should(world.closed).eql([]);
    should(world.open).have.length(1);
  });

  it('should close it at the next tick after a restart even when the ferrets cannot be read yet: the limit it names is not in effect', async () => {
    const { world, ledger } = await hit();
    world.config = budgetOf(100);
    world.unreadable = true;
    const restarted = serviceOver(world, ledger);
    await restarted.tick();
    should(world.open).eql([]);
  });

  it('should keep it while the limit is still in effect and the ferrets cannot be read, and close it once they are read and it is under', async () => {
    const { world } = await hit();
    // A restart: the same limit, a new meter that reads nothing yet.
    world.unreadable = true;
    const restarted = serviceOver(world, new Ledger());
    await restarted.tick();
    await restarted.tick();
    should(world.closed).eql([]);
    should(world.open).have.length(1);
    world.unreadable = false;
    await restarted.tick();
    should(world.open).eql([]);
  });

  it('should close nothing for "no longer past it" while the roster of ferrets is short (nothing read reads as nothing spent)', async () => {
    const { world } = await hit();
    world.rosterComplete = false;
    const restarted = serviceOver(world, new Ledger());
    await restarted.tick();
    should(world.open).have.length(1);
    world.rosterComplete = true;
    await restarted.tick();
    should(world.open).eql([]);
  });

  it('should close it at the reset by the clock alone, though the login stays partial', async () => {
    const { world, ledger } = await hit();
    world.unreadable = true;
    const restarted = serviceOver(world, ledger);
    world.now = Date.parse('2026-10-30T23:00:00Z');
    await restarted.tick();
    should(world.open).have.length(1);
    world.now = Date.parse('2026-10-31T00:30:00Z');
    await restarted.tick();
    should(world.open).eql([]);
  });

  it('should leave it open when the configuration cannot be read, and for a restored pause that is not measured yet', async () => {
    const { world, ledger, service } = await hit();
    world.config = undefined as never;
    await service.tick();
    should(world.closed).eql([]);
    world.config = budgetOf(60);
    world.unreadable = true;
    const restarted = serviceOver(world, ledger, {
      office: {
        period: 'daily',
        level: 'over_hard',
        limitUsd: 60,
        resetsAtMs: Date.parse('2026-10-31T00:00:00Z'),
        timeZone: 'UTC',
      },
    });
    await restarted.tick();
    should(world.closed).eql([]);
    should(world.open).have.length(1);
  });

  it('should judge by what stands AFTER a slow list answers: a limit raised and hit meanwhile keeps its new, true item', async () => {
    const { world, ledger, service } = await hit();
    let release: () => void = () => undefined;
    world.openGate = new Promise<void>(resolve => {
      release = resolve;
    });
    // The raw tick: it never waits for the closing of notices (stuck on the slow list) or for the telling, which runs outside it; let the telling run.
    const tick = async (): Promise<void> => {
      await BudgetService.prototype.tick.call(service);
      for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
    };
    // The limit is raised and a tick asks for the list; Asks is slow.
    world.config = budgetOf(100);
    await tick();
    // Meanwhile the login is hit again at the NEW limit: its item is raised.
    ledger.spend('2026-10-30T10:00:00Z', 45);
    await tick();
    should(world.open.map(row => row.ref.split(':').at(-1))).eql(['h6000', 'h10000']);
    release();
    await service.idle();
    // The list answers late: the old item goes, the new one (true NOW) stays.
    should(world.open.map(row => row.ref.split(':').at(-1))).eql(['h10000']);
  });

  it('should not close a brand-new notice for good when the limit is lowered while a slow list is still out', async () => {
    const world = freshWorld();
    world.config = budgetOf(100);
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', 61);
    const service = serviceOver(world, ledger);
    let release: () => void = () => undefined;
    world.openGate = new Promise<void>(resolve => {
      release = resolve;
    });
    // The raw tick: it never waits for the closing of notices (stuck on the slow list) or for the telling, which runs outside it; let the telling run.
    const tick = async (): Promise<void> => {
      await BudgetService.prototype.tick.call(service);
      for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
    };
    // Tick 1: $61 of a $100 limit; its closing asks Asks for the list, and Asks is slow.
    await tick();
    should(world.notices).have.length(0);
    // The owner lowers the limit to $60: tick 2 stops the ferrets and raises the notice.
    world.config = budgetOf(60);
    await tick();
    should(world.stopped).eql(['s1', 's2']);
    should(world.notices).have.length(1);
    should(world.open).have.length(1);
    // The list answers late: it is judged by what stands NOW (past $60), not by tick 1's states ($100, not past it).
    release();
    await service.idle();
    should(world.open).have.length(1);
    should(world.closed).eql([]);
  });

  it('should never let a list that Asks does not answer hold the hard limit: the next ticks still stop ferrets', async () => {
    const world = freshWorld();
    const ledger = new Ledger();
    const service = serviceOver(world, ledger);
    world.openNever = true;
    // The tick itself (not the rows' waiting one) returns, though the closing hangs.
    // The raw tick: it never waits for the closing of notices (stuck on the slow list) or for the telling, which runs outside it; let the telling run.
    const tick = async (): Promise<void> => {
      await BudgetService.prototype.tick.call(service);
      for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
    };
    await tick();
    ledger.spend('2026-10-30T09:00:00Z', 61);
    await tick();
    should(world.stopped).eql(['s1', 's2']);
    world.live.push({ id: 's9', name: 'late', agent: 'office' });
    await tick();
    should(world.stopped).eql(['s1', 's2', 's9']);
    should(world.notices).have.length(1);
  });

  it('should say a limit once more at an update (exactly one open item), and a second, different limit after it is a NEW item', async () => {
    const world = freshWorld();
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', 61);
    // An earlier build told this period (no limit in its key) and its item is open.
    world.told = ['office|daily|2026-10-30T00:00:00.000Z'];
    world.open = [{ ref: 'budget:office:daily:2026-10-31T00:00:00.000Z', id: 'old-1' }];
    const service = serviceOver(world, ledger);
    await service.tick();
    should(world.notices).have.length(1);
    should(world.open.map(row => row.ref)).eql(['budget:office:daily:2026-10-31T00:00:00.000Z:h6000']);
    should(world.closed).eql(['old-1']);
    // The owner raises the limit and it is hit again the same day: a NEW notice, the old key never hides it.
    world.config = budgetOf(100);
    await service.tick();
    ledger.spend('2026-10-30T10:00:00Z', 45);
    await service.tick();
    should(world.notices).have.length(2);
    should(world.notices[1]).match({ hardUsd: 100 });
    should(world.open.map(row => row.ref)).eql(['budget:office:daily:2026-10-31T00:00:00.000Z:h10000']);
    // A restart in between changes nothing: the same limit is not said twice.
    await serviceOver(world, ledger).tick();
    should(world.notices).have.length(2);
  });

  it('should tell a limit raised and hit before the first tick of the new build, though an old key is in the record', async () => {
    const world = freshWorld();
    const ledger = new Ledger();
    ledger.spend('2026-10-30T09:00:00Z', 106);
    world.told = ['office|daily|2026-10-30T00:00:00.000Z'];
    world.config = budgetOf(100);
    await serviceOver(world, ledger).tick();
    should(world.notices).have.length(1);
    should(world.notices[0]).match({ hardUsd: 100 });
    should(world.stopped).eql(['s1', 's2']);
  });

  it('should leave an item of an earlier build while nothing newer stands for it and the login is still past its limit', async () => {
    const { world, ledger } = await hit();
    world.open = [{ ref: 'budget:office:daily:2026-10-31T00:00:00.000Z', id: 'old-2' }];
    // The notice of this build is not raised (Asks refused it): the old item is the only one the owner has, and stays.
    world.notifyFails = 100;
    world.told = [];
    const restarted = serviceOver(world, ledger);
    await restarted.tick();
    should(world.open.map(row => row.id)).eql(['old-2']);
  });

  it('should close nothing when usage.yaml is not in effect (no file, or a broken one with no last good version)', async () => {
    const { world, service } = await hit();
    world.config = { known: false, logins: [] };
    await service.tick();
    should(world.closed).eql([]);
    should(world.open).have.length(1);
    // The file is read again: now no budget is a real answer.
    world.config = { logins: [] };
    await service.tick();
    should(world.open).eql([]);
  });
});
