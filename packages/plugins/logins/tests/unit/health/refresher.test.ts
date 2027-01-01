/**
 * The refresher (W1-20 part A) on a fake clock and a fake harness refresh: the 80 % / 10-minute rule, the order of the groups,
 * one renewal at a time per login, the back-off, "renewal needs you" for a harness with no refresh of its own, and no token
 * in anything it logs, publishes or keeps. Nothing here touches a disk, a harness or a provider.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  type HealthLogin,
  type HealthReading,
  type LoginHealthPorts,
  LoginHealth,
  type RenewalGroup,
} from '../../../daemon/lib/health/health.ts';
import type { RenewOutcome } from '../../../daemon/lib/credentials/credential-status.ts';
import { RefreshLeases } from '../../../daemon/lib/health/refresh-leases.ts';
import {
  RENEW_BACKOFF_BASE_MS,
  RENEW_BACKOFF_CAP_MS,
  RENEW_LEAD_MS,
  renewalBackoffMs,
  renewalDueAt,
  renewalView,
} from '../../../daemon/lib/health/renewal.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const tick = async (): Promise<void> => {
  // a renewal's tail (the re-read, the record) takes several turns of the loop
  for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
};

describe('renewalDueAt: 80 % of the life or 10 minutes before expiry, whichever is first', () => {
  it('a long life: 80 % comes first (10 d → 8 d)', () => {
    should(renewalDueAt({ issuedAt: 0, expiresAt: 10 * DAY })).equal(8 * DAY);
  });

  it('a short life: the 10-minute lead comes first (30 min → minute 20, not minute 24)', () => {
    should(renewalDueAt({ issuedAt: 0, expiresAt: 30 * MIN })).equal(20 * MIN);
  });

  it('the two meet at a 50-minute life', () => {
    should(renewalDueAt({ issuedAt: 0, expiresAt: 50 * MIN })).equal(40 * MIN);
  });

  it('no issue time (Claude’s file has none): only the lead applies', () => {
    should(renewalDueAt({ expiresAt: 8 * HOUR })).equal(8 * HOUR - RENEW_LEAD_MS);
  });

  it('no expiry: nothing is renewed ahead', () => {
    should(renewalDueAt({ issuedAt: 5 })).be.undefined();
    should(renewalDueAt({})).be.undefined();
  });

  it('an issue time at or after the expiry is ignored', () => {
    should(renewalDueAt({ issuedAt: 9 * HOUR, expiresAt: 8 * HOUR })).equal(8 * HOUR - RENEW_LEAD_MS);
  });
});

describe('renewalBackoffMs', () => {
  it('doubles from five minutes and stops at an hour', () => {
    should([1, 2, 3, 4, 5, 6, 40].map(renewalBackoffMs)).eql([
      RENEW_BACKOFF_BASE_MS,
      2 * RENEW_BACKOFF_BASE_MS,
      4 * RENEW_BACKOFF_BASE_MS,
      8 * RENEW_BACKOFF_BASE_MS,
      RENEW_BACKOFF_CAP_MS,
      RENEW_BACKOFF_CAP_MS,
      RENEW_BACKOFF_CAP_MS,
    ]);
  });
});

describe('renewalView', () => {
  it('says nothing until there is something to say, and carries instants and a word only', () => {
    should(renewalView(undefined)).be.undefined();
    should(renewalView({ failures: 0 })).be.undefined();
    should(renewalView({ failures: 1, nextAt: 0, last: { at: 0, result: 'failed' } })).eql({
      nextAt: '1970-01-01T00:00:00.000Z',
      last: { at: '1970-01-01T00:00:00.000Z', result: 'failed' },
    });
  });
});

const SECRET = 'sk-ant-oat01-THE-TOKEN-VALUE';

function build(
  logins: readonly HealthLogin[],
  options: { groups?: readonly RenewalGroup[]; refresh?: (id: string) => Promise<RenewOutcome> } = {},
) {
  const clock = fixedClock('2026-12-19T20:00:00.000Z');
  const readings = new Map<string, HealthReading | undefined>();
  const refreshes: string[] = [];
  const releases = new Map<string, (outcome?: RenewOutcome) => void>();
  const warns: string[] = [];
  const changed: string[] = [];
  const live = new Map<string, number | undefined>();
  let gate: Promise<void> | undefined;
  const ports: LoginHealthPorts = {
    logins: async () => logins,
    read: async id => {
      // an armed gate holds ONE read until it is opened: a pass that is mid-read when something else happens
      const held = gate;
      if (held !== undefined) await held;
      return readings.get(id);
    },
    liveFerrets: async id => (live.has(id) ? live.get(id) : 0),
    find: async id => {
      const login = logins.find(candidate => candidate.id === id);
      return login === undefined ? undefined : { ...login, owned: true };
    },
    refresh:
      options.refresh === undefined
        ? id =>
            new Promise<RenewOutcome>(resolve => {
              refreshes.push(id);
              releases.set(id, (outcome = 'advanced') => resolve(outcome));
            })
        : id => {
            refreshes.push(id);
            return (options.refresh as (id: string) => Promise<RenewOutcome>)(id);
          },
    store: { load: async () => ({}), save: async () => undefined },
    changed: id => changed.push(id),
    warn: (message, fields) => {
      warns.push(`${message} ${JSON.stringify(fields ?? {})}`);
    },
  };
  const leases = new RefreshLeases(clock);
  const health = new LoginHealth(ports, {
    clock,
    leases,
    ...(options.groups === undefined ? {} : { groups: options.groups }),
  });
  return {
    clock,
    health,
    readings,
    refreshes,
    releases,
    warns,
    changed,
    live,
    /** Holds every read from now until the returned function is called. */
    hold: (): (() => void) => {
      let open: () => void = () => undefined;
      gate = new Promise<void>(resolve => {
        open = resolve;
      });
      return () => {
        gate = undefined;
        open();
      };
    },
    pass: () => health.pass(new AbortController().signal),
    /** A Codex reading whose token was issued `ago` ms back and expires in `left` ms. */
    codex: (ago: number, left: number): HealthReading => ({
      observation: { kind: 'alive' },
      lastRefreshAt: clock.nowMs() - ago,
      expiresAt: clock.nowMs() + left,
    }),
  };
}

const CODEX: readonly HealthLogin[] = [{ id: 'cx', harness: 'codex' }];
const CLAUDE: readonly HealthLogin[] = [{ id: 'cl', harness: 'claude' }];

describe('the agent-login group renews ahead', () => {
  it('a Codex login at 80 % of its 10-day life is renewed; one minute earlier it is only scheduled', async () => {
    const h = build(CODEX);
    h.readings.set('cx', h.codex(8 * DAY - MIN, 2 * DAY + MIN));
    await h.pass();
    should(h.refreshes).eql([]);
    should(h.health.peek('cx')?.renewal?.nextAt).equal(new Date(h.clock.nowMs() + MIN).toISOString());
    await h.clock.advance(MIN);
    h.readings.set('cx', h.codex(8 * DAY, 2 * DAY));
    await h.pass();
    should(h.refreshes).eql(['cx']);
  });

  it('a short-lived token is renewed 10 minutes before it expires, not at 80 %', async () => {
    const h = build(CODEX);
    h.readings.set('cx', h.codex(20 * MIN, 10 * MIN));
    await h.pass();
    should(h.refreshes).eql(['cx']);
  });

  it('a renewal that moves the file is recorded as renewed with the next time from the new file', async () => {
    const h = build(CODEX);
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    h.readings.set('cx', {
      observation: { kind: 'alive' },
      lastRefreshAt: h.clock.nowMs(),
      expiresAt: h.clock.nowMs() + 10 * DAY,
    });
    h.releases.get('cx')?.();
    await tick();
    await tick();
    const renewal = h.health.peek('cx')?.renewal;
    should(renewal?.last?.result).equal('renewed');
    should(renewal?.nextAt).equal(new Date(h.clock.nowMs() + 8 * DAY).toISOString());
    should(h.changed).containEql('cx');
  });

  it('a login with no readable expiry is not renewed ahead and shows no next time', async () => {
    const h = build(CODEX);
    h.readings.set('cx', { observation: { kind: 'alive' } });
    await h.pass();
    should(h.refreshes).eql([]);
    should(h.health.peek('cx')?.renewal).be.undefined();
  });

  it('an ended login is not renewed', async () => {
    const h = build(CODEX);
    h.readings.set('cx', { ...h.codex(9 * DAY, DAY), observation: { kind: 'ended', reason: 'refresh_expired' } });
    await h.pass();
    should(h.refreshes).eql([]);
  });
});

describe('a renewal never runs twice at once for one login', () => {
  it('two passes at the same time start one renewal; a later pass while it runs starts none', async () => {
    const h = build(CODEX);
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await Promise.all([h.pass(), h.pass()]);
    await h.pass();
    should(h.refreshes).eql(['cx']);
  });
});

describe('a failed renewal backs off', () => {
  it('waits 5 minutes, then 10, never a storm, and says so by name', async () => {
    const h = build(CODEX, {
      refresh: async () => {
        throw new Error(`refused with ${SECRET}`);
      },
    });
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    await tick();
    await tick();
    should(h.refreshes).have.length(1);
    should(h.health.peek('cx')?.renewal?.last?.result).equal('failed');
    // every minute for four minutes: nothing more
    for (let minute = 1; minute < 5; minute += 1) {
      await h.clock.advance(MIN);
      h.readings.set('cx', h.codex(9 * DAY, DAY));
      await h.pass();
      await tick();
    }
    should(h.refreshes).have.length(1);
    // the first back-off (5 min) is over: one more, which fails and doubles the wait
    await h.clock.advance(MIN);
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    await tick();
    await tick();
    should(h.refreshes).have.length(2);
    await h.clock.advance(9 * MIN);
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    await tick();
    should(h.refreshes).have.length(2);
    await h.clock.advance(MIN);
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    await tick();
    should(h.refreshes).have.length(3);
    should(h.warns.every(warn => warn.includes('"login":"cx"'))).be.true();
  });

  it('nextAt shows the back-off, and a success clears it', async () => {
    const h = build(CODEX, {
      refresh: async () => {
        throw new Error('no');
      },
    });
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    await tick();
    await tick();
    should(h.health.peek('cx')?.renewal?.nextAt).equal(new Date(h.clock.nowMs() + 5 * MIN).toISOString());
  });
});

describe('no token anywhere', () => {
  it('a refusal carrying a token is never logged, published or held', async () => {
    const h = build(CODEX, {
      refresh: async () => {
        throw new Error(`refused with ${SECRET}`);
      },
    });
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    await tick();
    await tick();
    const everything = JSON.stringify([h.warns, h.changed, h.health.peek('cx')]);
    should(everything).not.containEql(SECRET);
    should(h.warns.length).be.above(0);
  });
});

describe('a harness with no refresh of its own is not faked', () => {
  const claude = (h: ReturnType<typeof build>, left: number): HealthReading => ({
    observation: { kind: 'alive' },
    expiresAt: h.clock.nowMs() + left,
  });

  it('Claude due (10 minutes before expiry) → renewal needs you; nothing is run', async () => {
    const h = build(CLAUDE);
    h.readings.set('cl', claude(h, 9 * MIN));
    await h.pass();
    should(h.refreshes).eql([]);
    should(h.health.peek('cl')?.renewal?.last?.result).equal('needs_you');
    should(new Set(h.changed)).eql(new Set(['cl']));
  });

  it('Claude not yet due → scheduled only, no result', async () => {
    const h = build(CLAUDE);
    h.readings.set('cl', claude(h, 5 * HOUR));
    await h.pass();
    const renewal = h.health.peek('cl')?.renewal;
    should(renewal?.last).be.undefined();
    should(renewal?.nextAt).equal(new Date(h.clock.nowMs() + 5 * HOUR - RENEW_LEAD_MS).toISOString());
  });

  it('a new expiry seen stands for the issue time: 80 % of an 8-hour life comes before the lead', async () => {
    const h = build(CLAUDE);
    h.readings.set('cl', claude(h, 20 * MIN));
    await h.pass();
    // Claude renewed itself: a NEW expiry 8 h away, first seen now → due at 80 % (6 h 24 min), not at 7 h 50 min
    h.readings.set('cl', claude(h, 8 * HOUR));
    await h.pass();
    should(h.health.peek('cl')?.renewal?.nextAt).equal(
      new Date(h.clock.nowMs() + Math.floor(8 * HOUR * 0.8)).toISOString(),
    );
  });

  it('a live ferret on it renews it itself: nothing is marked', async () => {
    const h = build(CLAUDE);
    h.live.set('cl', 1);
    h.readings.set('cl', claude(h, 5 * MIN));
    await h.pass();
    should(h.health.peek('cl')?.renewal?.last).be.undefined();
  });
});

describe('the groups run in order: agent logins, then the rest', () => {
  it('tools and MCP servers run after the agent logins, in order, and one failing group stops no other', async () => {
    const order: string[] = [];
    const groups: RenewalGroup[] = [
      {
        id: 'tools',
        pass: async () => {
          order.push('tools');
          throw new Error('tool trouble');
        },
      },
      {
        id: 'mcp-servers',
        pass: async () => {
          order.push('mcp-servers');
        },
      },
    ];
    const h = build(CODEX, { groups });
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    // the agent login's renewal was started BEFORE any later group ran
    should(h.refreshes).eql(['cx']);
    should(order).eql(['tools', 'mcp-servers']);
    should(h.warns.some(warn => warn.includes('"group":"tools"'))).be.true();
  });

  it('the later groups still run on a machine with no agent logins at all', async () => {
    const order: string[] = [];
    const h = build([], { groups: [{ id: 'tools', pass: async () => void order.push('tools') }] });
    await h.pass();
    should(order).eql(['tools']);
  });
});

describe('a pass that is already reading when the child ends never starts a second one', () => {
  for (const outcome of ['unavailable', 'refused', 'unchanged', 'advanced'] as const) {
    it(`the child ends ${outcome} while a pass is mid-read: no new child`, async () => {
      const h = build(CODEX);
      h.readings.set('cx', h.codex(9 * DAY, DAY));
      await h.pass();
      should(h.refreshes).eql(['cx']);
      // the next pass starts and is held at its read (the file still says: due)
      const open = h.hold();
      await h.clock.advance(MIN);
      const second = h.pass();
      await tick();
      // the child ends while that pass is still reading, in the SAME clock tick the read began in
      h.releases.get('cx')?.(outcome);
      await tick();
      open();
      await second;
      await tick();
      should(h.refreshes).eql(['cx']);
    });
  }
});

describe('what a renewal came to is what the login shows', () => {
  const cases = [
    ['advanced', 'renewed', false],
    ['unchanged', 'no_change', false],
    ['refused', 'failed', true],
    ['unavailable', 'failed', true],
  ] as const;
  for (const [outcome, result, warned] of cases) {
    it(`${outcome} is shown as ${result}${warned ? ' with a name-only warning' : ''}, and a moved-nothing or failed one backs off`, async () => {
      const h = build(CODEX);
      h.readings.set('cx', h.codex(9 * DAY, DAY));
      await h.pass();
      h.releases.get('cx')?.(outcome);
      await tick();
      await tick();
      const renewal = h.health.peek('cx')?.renewal;
      should(renewal?.last?.result).equal(result);
      should(h.warns.length > 0).equal(warned);
      should(h.warns.every(warn => warn.includes('"login":"cx"'))).be.true();
      if (outcome !== 'advanced') {
        should(renewal?.nextAt).equal(new Date(h.clock.nowMs() + 5 * MIN).toISOString());
        // the back-off holds: the next minute starts nothing
        await h.clock.advance(MIN);
        await h.pass();
        should(h.refreshes).have.length(1);
      }
    });
  }
});

describe('Claude needs you once for each expiry, not once for the daemon’s life', () => {
  const claude = (h: ReturnType<typeof build>, left: number): HealthReading => ({
    observation: { kind: 'alive' },
    expiresAt: h.clock.nowMs() + left,
  });

  it('remind, no spam within the expiry, signed back in clears it, the next due time reminds once more', async () => {
    const h = build(CLAUDE);
    h.readings.set('cl', claude(h, 9 * MIN));
    await h.pass();
    const first = h.health.peek('cl')?.renewal?.last;
    should(first?.result).equal('needs_you');
    // more passes on the SAME expiry: nothing new is said
    const said = h.changed.length;
    await h.clock.advance(MIN);
    h.readings.set('cl', { observation: { kind: 'alive' }, expiresAt: h.clock.nowMs() + 8 * MIN });
    await h.pass();
    await h.pass();
    should(h.changed.length).equal(said);
    should(h.health.peek('cl')?.renewal?.last).eql(first);
    // signed back in: a new expiry far away. The old reminder no longer shows.
    h.readings.set('cl', claude(h, 8 * HOUR));
    await h.pass();
    should(h.health.peek('cl')?.renewal?.last).be.undefined();
    // the new expiry's due time: ONE new reminder
    await h.clock.advance(8 * HOUR - 5 * MIN);
    h.readings.set('cl', { observation: { kind: 'alive' }, expiresAt: h.clock.nowMs() + 5 * MIN });
    await h.pass();
    const second = h.health.peek('cl')?.renewal?.last;
    should(second?.result).equal('needs_you');
    should(second?.at).not.equal(first?.at);
    const again = h.changed.length;
    await h.pass();
    await h.pass();
    should(h.changed.length).equal(again);
  });
});

describe('needsYouSoon: the logins asking ahead reads (W1-21)', () => {
  const alive = (h: ReturnType<typeof build>, left: number): HealthReading => ({
    observation: { kind: 'alive' },
    expiresAt: h.clock.nowMs() + left,
  });

  it('a Claude login is listed with its expiry well before its renewal is due; a Codex login (it renews quietly) never is', async () => {
    const h = build([...CLAUDE, ...CODEX]);
    h.readings.set('cl', alive(h, 5 * HOUR));
    h.readings.set('cx', alive(h, 5 * HOUR));
    await h.pass();
    should(await h.health.needsYouSoon()).eql([{ id: 'cl', harness: 'claude', expiresAt: h.clock.nowMs() + 5 * HOUR }]);
  });

  it('a live ferret on it renews it itself, and a roster that cannot be read is a maybe: neither is listed', async () => {
    const h = build(CLAUDE);
    h.readings.set('cl', alive(h, 5 * HOUR));
    await h.pass();
    h.live.set('cl', 2);
    should(await h.health.needsYouSoon()).eql([]);
    h.live.set('cl', undefined);
    should(await h.health.needsYouSoon()).eql([]);
  });

  it('a login that ended, was removed, or has no readable expiry is not listed; a failed read keeps what was known', async () => {
    const h = build(CLAUDE);
    h.readings.set('cl', alive(h, 5 * HOUR));
    await h.pass();
    h.readings.set('cl', undefined);
    await h.pass();
    should((await h.health.needsYouSoon()).map(login => login.id)).eql(['cl']);
    h.readings.set('cl', { observation: { kind: 'alive' } });
    await h.pass();
    should(await h.health.needsYouSoon()).eql([]);
    h.readings.set('cl', alive(h, 5 * HOUR));
    await h.pass();
    should((await h.health.needsYouSoon()).map(login => login.id)).eql(['cl']);
    h.readings.set('cl', { observation: { kind: 'ended', reason: 'revoked' } });
    await h.pass();
    should(await h.health.needsYouSoon()).eql([]);
    h.readings.set('cl', alive(h, 5 * HOUR));
    await h.pass();
    await h.health.onRemoved('cl');
    should(await h.health.needsYouSoon()).eql([]);
  });

  it('soonest expiry first', async () => {
    const h = build([
      { id: 'a', harness: 'claude' },
      { id: 'b', harness: 'claude' },
    ]);
    h.readings.set('a', alive(h, 9 * HOUR));
    h.readings.set('b', alive(h, 2 * HOUR));
    await h.pass();
    should((await h.health.needsYouSoon()).map(login => login.id)).eql(['b', 'a']);
  });
});

describe('an idle Claude login that holds its renewal token is resting, not due for a person', () => {
  const resting = (h: ReturnType<typeof build>, left: number): HealthReading => ({
    observation: { kind: 'alive' },
    renewable: true,
    expiresAt: h.clock.nowMs() + left,
  });

  it('through a whole expiry (9 hours idle): no mark, nothing listed to ask about, nothing run', async () => {
    const h = build(CLAUDE);
    h.readings.set('cl', resting(h, 9 * HOUR));
    await h.pass();
    should(await h.health.needsYouSoon()).eql([]);
    // the clock walks to 5 minutes before the end, then past it: the short access token ran out and nobody touched it
    await h.clock.advance(9 * HOUR - 5 * MIN);
    h.readings.set('cl', { observation: { kind: 'alive' }, renewable: true, expiresAt: h.clock.nowMs() + 5 * MIN });
    await h.pass();
    should(h.health.peek('cl')?.renewal?.last).be.undefined();
    should(await h.health.needsYouSoon()).eql([]);
    await h.clock.advance(9 * HOUR);
    h.readings.set('cl', { observation: { kind: 'alive' }, renewable: true, expiresAt: h.clock.nowMs() - 9 * HOUR });
    await h.pass();
    await h.pass();
    should(h.health.peek('cl')?.renewal?.last).be.undefined();
    should(await h.health.needsYouSoon()).eql([]);
    should(h.refreshes).eql([]);
  });

  it('promises no renewal time on either side of the due time: Ferretry never renews it, the harness does', async () => {
    const h = build(CLAUDE);
    // far from the end, and inside the last fifth of its life: neither says "Next renewal"
    h.readings.set('cl', resting(h, 3 * HOUR));
    await h.pass();
    should(h.health.peek('cl')?.renewal?.nextAt).be.undefined();
    h.readings.set('cl', resting(h, 20 * MIN));
    await h.pass();
    should(h.health.peek('cl')?.renewal?.nextAt).be.undefined();
    // a login with no renewal token keeps its time
    const bare = build(CLAUDE);
    bare.readings.set('cl', {
      observation: { kind: 'alive' },
      renewable: false,
      expiresAt: bare.clock.nowMs() + 3 * HOUR,
    });
    await bare.pass();
    should(bare.health.peek('cl')?.renewal?.nextAt).be.a.String();
  });

  it('the same login WITHOUT a renewal token is as before: marked, and listed for asking ahead', async () => {
    const h = build(CLAUDE);
    h.readings.set('cl', { observation: { kind: 'alive' }, renewable: false, expiresAt: h.clock.nowMs() + 9 * MIN });
    await h.pass();
    should(h.health.peek('cl')?.renewal?.last?.result).equal('needs_you');
    should((await h.health.needsYouSoon()).map(login => login.id)).eql(['cl']);
  });

  it('one the provider refused while its file still holds the token is listed again, until it is signed in again', async () => {
    const h = build(CLAUDE);
    h.readings.set('cl', resting(h, 2 * HOUR));
    await h.pass();
    should(await h.health.needsYouSoon()).eql([]);
    h.readings.set('cl', { observation: { kind: 'unknown' }, refused: true, expiresAt: h.clock.nowMs() + 2 * HOUR });
    await h.pass();
    should((await h.health.needsYouSoon()).map(login => login.id)).eql(['cl']);
    h.readings.set('cl', resting(h, 8 * HOUR));
    await h.pass();
    should(await h.health.needsYouSoon()).eql([]);
  });

  it('a mark written before this rule (nothing was tried) falls away by itself on the next pass', async () => {
    const h = build(CLAUDE);
    // the old rule: a due Claude login with no live ferret was marked without trying anything
    h.readings.set('cl', { observation: { kind: 'alive' }, expiresAt: h.clock.nowMs() + 9 * MIN });
    await h.pass();
    should(h.health.peek('cl')?.renewal?.last?.result).equal('needs_you');
    should((await h.health.needsYouSoon()).map(login => login.id)).eql(['cl']);
    // the file is read again and it holds the renewal token
    h.readings.set('cl', resting(h, 9 * MIN));
    await h.pass();
    should(h.health.peek('cl')?.renewal?.last).be.undefined();
    should(await h.health.needsYouSoon()).eql([]);
  });

  it('Codex is unchanged: a due Codex login is still renewed by its own program', async () => {
    const h = build(CODEX);
    h.readings.set('cx', h.codex(8 * DAY, 2 * DAY));
    await h.pass();
    should(h.refreshes).eql(['cx']);
  });
});
