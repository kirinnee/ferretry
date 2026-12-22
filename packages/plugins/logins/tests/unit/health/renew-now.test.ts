/**
 * The renew-now door (`LoginHealth.renewNow`, `LoginsApi.renewNow`) on a fake clock and a fake harness refresh: every refuse
 * path (not owned, ended, floor, lease held, launch under way, two already running, others live, roster unknown, unknown
 * login), Claude → `needs_you`, Codex idle → renewed / no_change, and the back-off counted after. No token anywhere.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  HEALTH_INTERVAL_MS,
  type HealthLogin,
  type HealthReading,
  LoginHealth,
  type LoginHealthPorts,
  PORT_DEADLINE_MS,
} from '../../../daemon/lib/health/health.ts';
import type { RenewOutcome } from '../../../daemon/lib/credentials/credential-status.ts';
import { RefreshLeases } from '../../../daemon/lib/health/refresh-leases.ts';
import { RENEW_BACKOFF_BASE_MS, RENEW_NOW_FLOOR_MS } from '../../../daemon/lib/health/renewal.ts';
import { RenewNowAnswerSchema } from '../../../contract/index.ts';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const SECRET = 'sk-ant-oat01-THE-TOKEN-VALUE';
const tick = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
};

interface Login extends HealthLogin {
  readonly owned?: boolean;
}

function build(
  logins: readonly Login[],
  options: { refresh?: (id: string) => Promise<RenewOutcome>; override?: Partial<LoginHealthPorts> } = {},
) {
  const clock = fixedClock('2026-12-21T20:00:00.000Z');
  const readings = new Map<string, HealthReading | undefined>();
  const refreshes: string[] = [];
  const asked: { id: string; except: string | undefined }[] = [];
  const warns: string[] = [];
  const changed: string[] = [];
  const live = new Map<string, number | undefined>();
  const releases = new Map<string, (outcome?: RenewOutcome) => void>();
  let gate: Promise<void> | undefined;
  const ports: LoginHealthPorts = {
    logins: async () => logins.filter(login => login.owned !== false),
    find: async id => {
      const login = logins.find(candidate => candidate.id === id);
      return login === undefined ? undefined : { id: login.id, harness: login.harness, owned: login.owned !== false };
    },
    read: async id => {
      const held = gate;
      if (held !== undefined) await held;
      return readings.get(id);
    },
    liveFerrets: async (id, except) => {
      asked.push({ id, except });
      return live.has(id) ? live.get(id) : 0;
    },
    refresh:
      options.refresh ??
      (id =>
        new Promise<RenewOutcome>(resolve => {
          refreshes.push(id);
          releases.set(id, (outcome = 'advanced') => resolve(outcome));
        })),
    store: { load: async () => ({}), save: async () => undefined },
    changed: id => changed.push(id),
    warn: (message, fields) => {
      warns.push(`${message} ${JSON.stringify(fields ?? {})}`);
    },
    ...options.override,
  };
  const leases = new RefreshLeases(clock);
  const health = new LoginHealth(ports, { clock, leases });
  const codex = (ago: number, left: number): HealthReading => ({
    observation: { kind: 'alive' },
    lastRefreshAt: clock.nowMs() - ago,
    expiresAt: clock.nowMs() + left,
  });
  return {
    clock,
    health,
    leases,
    readings,
    refreshes,
    releases,
    asked,
    warns,
    changed,
    live,
    codex,
    pass: () => health.pass(new AbortController().signal),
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
    /** A Codex login read fresh: nowhere near due. */
    fresh: (id: string) => ({ id, reading: codex(DAY, 7 * DAY) }),
  };
}

const CX: readonly Login[] = [{ id: 'cx', harness: 'codex' }];
const CL: readonly Login[] = [{ id: 'cl', harness: 'claude' }];

describe('renewNow: the refuse paths', () => {
  it('an unknown login is refused as unknown_login, and nothing is read or run', async () => {
    const h = build(CX);
    should(await h.health.renewNow('nope', 'f1')).eql({ outcome: 'refused', why: 'unknown_login' });
    should(h.refreshes).eql([]);
  });

  it('a login whose store Ferretry does not keep is refused as not_owned, and its file is never read', async () => {
    const h = build([{ id: 'host', harness: 'codex', owned: false }]);
    h.readings.set('host', h.codex(DAY, 7 * DAY));
    should(await h.health.renewNow('host', 'f1')).eql({ outcome: 'refused', why: 'not_owned' });
    should(h.refreshes).eql([]);
    should(h.health.peek('host')).be.undefined();
  });

  it('a lookup that throws, or never answers, is refused as busy: nothing is run on a login nobody could name', async () => {
    const throws = build(CX, {
      override: {
        find: async () => {
          throw new Error('catalog');
        },
      },
    });
    should(await throws.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    const hangs = build(CX, { override: { find: () => new Promise(() => undefined) } });
    const answer = hangs.health.renewNow('cx', 'f1');
    await tick();
    await hangs.clock.advance(PORT_DEADLINE_MS);
    should(await answer).eql({ outcome: 'refused', why: 'busy' });
  });

  it('a file that says the login ended answers ended: nothing is renewed, and Ferrets is told once', async () => {
    const marks: string[] = [];
    const h = build(CX, {
      override: {
        marks: {
          ended: async (id, signIn, reason) => {
            marks.push(`ended:${id}:${String(signIn)}:${reason}`);
          },
        },
      },
    });
    h.readings.set('cx', { ...h.codex(9 * DAY, DAY), observation: { kind: 'ended', reason: 'refresh_expired' } });
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'ended' });
    should(h.refreshes).eql([]);
    await tick();
    should(marks).eql(['ended:cx:0:refresh_expired']);
    should(h.asked).eql([]);
  });

  it('a file that cannot be read, or says nothing yet, is refused as busy: it is not guessed alive', async () => {
    const h = build(CX);
    h.readings.set('cx', undefined);
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    h.readings.set('cx', { observation: { kind: 'unknown' } });
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    should(h.refreshes).eql([]);
  });

  it('a read that throws is refused as busy and the door does not throw', async () => {
    const h = build(CX);
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    // the first change (a first-seen login) throws inside the read step
    const throwing = build(CX, {
      override: {
        changed: () => {
          throw new Error('rows');
        },
      },
    });
    throwing.readings.set('cx', throwing.codex(DAY, 7 * DAY));
    should(await throwing.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    should(throwing.refreshes).eql([]);
  });

  it('a second call inside ten minutes is refused as floor, and allowed again after them', async () => {
    const h = build(CX, { refresh: async () => 'advanced' });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'renewed' });
    await h.clock.advance(RENEW_NOW_FLOOR_MS - 1);
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'floor' });
    await h.clock.advance(1);
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'renewed' });
  });

  it('a refresh lease already held on the login is refused as busy', async () => {
    const h = build(CX);
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    const release = h.leases.tryHoldRefresh('cx');
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    release?.();
    should(h.refreshes).eql([]);
  });

  it('a start under way (the launch lease) is refused as busy', async () => {
    const h = build(CX);
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    const release = await h.leases.holdLaunch('cx');
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    release();
    should(h.refreshes).eql([]);
  });

  it('a start that begins while the roster is being asked is refused as busy, and no lease is left behind', async () => {
    let answer: (count: number) => void = () => undefined;
    const h = build(CX, {
      override: {
        liveFerrets: () =>
          new Promise<number>(resolve => {
            answer = resolve;
          }),
      },
    });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    const asked = h.health.renewNow('cx', 'f1');
    await tick();
    const release = await h.leases.holdLaunch('cx');
    answer(0);
    should(await asked).eql({ outcome: 'refused', why: 'busy' });
    release();
    should(h.leases.refreshing('cx')).be.false();
  });

  it('two refreshes already running machine-wide: refused as busy', async () => {
    const h = build([
      { id: 'a', harness: 'codex' },
      { id: 'b', harness: 'codex' },
      { id: 'cx', harness: 'codex' },
    ]);
    h.readings.set('a', h.codex(9 * DAY, DAY));
    h.readings.set('b', h.codex(9 * DAY, DAY));
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    await h.pass();
    should(h.refreshes.sort()).eql(['a', 'b']);
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    should(h.refreshes).have.length(2);
  });

  it('a refresh already running on the same login (the loop started it) is refused as busy', async () => {
    const h = build(CX);
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    should(h.refreshes).eql(['cx']);
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    should(h.refreshes).eql(['cx']);
  });

  it('a reading that began before another renewal ended is not acted on: refused as busy', async () => {
    const h = build(CX);
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    const release = h.hold();
    const asked = h.health.renewNow('cx', 'f1');
    await tick();
    // the loop's refresh ends while the door's read is still held: the door's reading is older than that renewal
    h.releases.get('cx')?.('advanced');
    await tick();
    release();
    should(await asked).eql({ outcome: 'refused', why: 'busy' });
    should(h.refreshes).eql(['cx']);
  });

  it('another ferret on a Codex login is refused as others_live; the reporter is the only one left out', async () => {
    const h = build(CX);
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    h.live.set('cx', 1);
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'others_live' });
    should(h.asked).eql([{ id: 'cx', except: 'f1' }]);
    should(h.refreshes).eql([]);
    // refused for this reason does not use up the floor: the same call goes through once the others are gone
    h.live.set('cx', 0);
    h.releases.clear();
    const answer = h.health.renewNow('cx', 'f1');
    await tick();
    h.releases.get('cx')?.('advanced');
    should(await answer).eql({ outcome: 'renewed' });
  });

  it('a roster that cannot be read (unknown, throwing or never answering) is others_live: fail closed', async () => {
    const unknown = build(CX);
    unknown.readings.set('cx', unknown.codex(DAY, 7 * DAY));
    unknown.live.set('cx', undefined);
    should(await unknown.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'others_live' });
    const throws = build(CX, {
      override: {
        liveFerrets: async () => {
          throw new Error('roster');
        },
      },
    });
    throws.readings.set('cx', throws.codex(DAY, 7 * DAY));
    should(await throws.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'others_live' });
    const hangs = build(CX, { override: { liveFerrets: () => new Promise(() => undefined) } });
    hangs.readings.set('cx', hangs.codex(DAY, 7 * DAY));
    const answer = hangs.health.renewNow('cx', 'f1');
    await tick();
    await hangs.clock.advance(PORT_DEADLINE_MS);
    should(await answer).eql({ outcome: 'refused', why: 'others_live' });
    for (const each of [unknown, throws, hangs]) should(each.refreshes).eql([]);
  });
});

describe('renewNow: Claude has no refresh without a person', () => {
  it('answers needs_you, runs nothing, and marks the renewal record like the loop does (no live-ferret question, no floor)', async () => {
    const h = build(CL);
    h.readings.set('cl', { observation: { kind: 'alive' }, expiresAt: h.clock.nowMs() + 5 * 60 * MIN });
    should(await h.health.renewNow('cl', 'f1')).eql({ outcome: 'needs_you' });
    should(h.refreshes).eql([]);
    should(h.asked).eql([]);
    should(h.health.peek('cl')?.renewal?.last?.result).equal('needs_you');
    should(h.changed).containEql('cl');
    // not used up: asking again answers again
    should(await h.health.renewNow('cl', 'f1')).eql({ outcome: 'needs_you' });
  });

  it('a Claude file with no readable expiry is still needs_you', async () => {
    const h = build(CL);
    h.readings.set('cl', { observation: { kind: 'alive' } });
    should(await h.health.renewNow('cl', 'f1')).eql({ outcome: 'needs_you' });
    should(h.health.peek('cl')?.renewal?.last?.result).equal('needs_you');
  });
});

describe('renewNow: an idle Codex login', () => {
  it('renews at once though it is nowhere near due, and says renewed; the lease is let go', async () => {
    const h = build(CX);
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    const answer = h.health.renewNow('cx', 'f1');
    await tick();
    should(h.refreshes).eql(['cx']);
    should(h.health.refreshing.has('cx')).be.true();
    h.readings.set('cx', {
      observation: { kind: 'alive' },
      lastRefreshAt: h.clock.nowMs(),
      expiresAt: h.clock.nowMs() + 10 * DAY,
    });
    h.releases.get('cx')?.('advanced');
    should(answer).be.a.Promise();
    should(await answer).eql({ outcome: 'renewed' });
    should(h.health.refreshing.has('cx')).be.false();
    should(h.leases.refreshing('cx')).be.false();
    should(h.health.peek('cx')?.renewal?.last?.result).equal('renewed');
    should(h.health.peek('cx')?.renewal?.nextAt).equal(new Date(h.clock.nowMs() + 8 * DAY).toISOString());
    should(RenewNowAnswerSchema.safeParse(await answer).success).be.true();
  });

  it('a refresh that moved nothing answers no_change', async () => {
    const h = build(CX, { refresh: async () => 'unchanged' });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'no_change' });
    should(h.health.peek('cx')?.renewal?.last?.result).equal('no_change');
  });

  it('a refresh that could not run, or was refused while the file still says alive, is refused as busy and named by login only', async () => {
    for (const outcome of ['unavailable', 'refused'] as const) {
      const h = build(CX, { refresh: async () => outcome });
      h.readings.set('cx', h.codex(DAY, 7 * DAY));
      should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
      should(h.health.peek('cx')?.renewal?.last?.result).equal('failed');
      should(h.warns.every(warn => warn.includes('"login":"cx"'))).be.true();
      should(h.warns.length).be.above(0);
    }
  });

  it('a refresh that ends with the file saying the login ended answers ended', async () => {
    const h = build(CX, {
      refresh: async () => {
        h.readings.set('cx', { ...h.codex(9 * DAY, DAY), observation: { kind: 'ended', reason: 'refresh_expired' } });
        return 'refused';
      },
    });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'ended' });
  });

  it('skips the back-off once: a login backed off by a failed loop renewal is renewed now, and the floor then holds', async () => {
    let outcome: RenewOutcome = 'unavailable';
    const h = build(CX, { refresh: async () => outcome });
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.pass();
    await tick();
    should(h.health.peek('cx')?.renewal?.last?.result).equal('failed');
    // the loop will not try again for 5 minutes...
    await h.clock.advance(MIN);
    await h.pass();
    await tick();
    // ...but the door does
    outcome = 'advanced';
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'renewed' });
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'floor' });
  });

  it('counts toward the back-off like a loop renewal: a fruitless one delays the loop by five minutes, and the third in a row by twenty', async () => {
    let calls = 0;
    const h = build(CX, {
      refresh: async () => {
        calls += 1;
        return 'unchanged';
      },
    });
    // the token is already due, so the only thing holding the next renewal back is the back-off
    h.readings.set('cx', h.codex(9 * DAY, DAY));
    await h.health.renewNow('cx', 'f1');
    should(h.health.peek('cx')?.renewal?.nextAt).equal(new Date(h.clock.nowMs() + RENEW_BACKOFF_BASE_MS).toISOString());
    // the loop, with the token still due, waits out the back-off
    await h.clock.advance(MIN);
    await h.pass();
    await tick();
    should(calls).equal(1);
    await h.clock.advance(RENEW_BACKOFF_BASE_MS - MIN);
    await h.pass();
    await tick();
    should(calls).equal(2);
    // the floor has run out by now: the third fruitless one in a row waits twenty minutes
    await h.clock.advance(RENEW_NOW_FLOOR_MS);
    await h.health.renewNow('cx', 'f1');
    should(h.health.peek('cx')?.renewal?.nextAt).equal(
      new Date(h.clock.nowMs() + 4 * RENEW_BACKOFF_BASE_MS).toISOString(),
    );
  });

  it('waits for a read the loop is making, then reads for itself, and runs one refresh', async () => {
    const h = build(CX);
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    const release = h.hold();
    const pass = h.pass();
    await tick();
    const answer = h.health.renewNow('cx', 'f1');
    await tick();
    release();
    await pass;
    await tick();
    should(h.refreshes).eql(['cx']);
    // the refresh runs under the lease and counts toward the machine-wide two
    should(h.leases.refreshing('cx')).be.true();
    should(h.health.refreshing.has('cx')).be.true();
    h.releases.get('cx')?.('advanced');
    should(await answer).eql({ outcome: 'renewed' });
    should(h.refreshes).eql(['cx']);
    should(h.leases.refreshing('cx')).be.false();
    should(HEALTH_INTERVAL_MS).equal(MIN);
  });

  it('a warning or a row change that throws after the refresh neither strands the lease nor reaches the caller', async () => {
    let throwing = false;
    const h = build(CX, {
      refresh: async () => 'refused',
      override: {
        warn: () => {
          if (throwing) throw new Error('log');
        },
      },
    });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    await h.health.renewNow('cx', 'f1');
    throwing = true;
    await h.clock.advance(RENEW_NOW_FLOOR_MS);
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
    should(h.leases.refreshing('cx')).be.false();
    should(h.health.refreshing.has('cx')).be.false();
  });
});

describe('renewNow: no token anywhere', () => {
  it('a refusal carrying a token is never logged, published, held or answered', async () => {
    const h = build(CX, {
      refresh: async () => {
        throw new Error(`refused with ${SECRET}`);
      },
    });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    const answer = await h.health.renewNow('cx', 'f1');
    should(JSON.stringify([answer, h.warns, h.changed, h.health.peek('cx')])).not.containEql(SECRET);
    should(h.warns.length).be.above(0);
  });
});

describe('renewNow review regressions', () => {
  it('keeps the reporter exception for a stable run, including launches completed before the request', async () => {
    const h = build(CX, { refresh: async () => 'advanced' });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    (await h.leases.holdLaunch('cx'))();
    const answer = h.health.renewNow('cx', 'f1');
    (await h.leases.holdLaunch('another-login'))();
    should(await answer).eql({ outcome: 'renewed' });
    should(h.asked).eql([{ id: 'cx', except: 'f1' }]);
  });

  for (const stage of ['load', 'find', 'read'] as const)
    it(`refuses a completed relaunch during the initial ${stage}, before exempting the reporter`, async () => {
      let open: () => void = () => undefined;
      const gate = new Promise<void>(resolve => {
        open = resolve;
      });
      const h = build(CX, {
        refresh: async () => 'advanced',
        override: {
          store: {
            load: async () => {
              if (stage === 'load') await gate;
              return {};
            },
            save: async () => undefined,
          },
          find: async () => {
            if (stage === 'find') await gate;
            return { id: 'cx', harness: 'codex', owned: true };
          },
          read: async () => {
            if (stage === 'read') await gate;
            return { observation: { kind: 'alive' } };
          },
        },
      });
      const answer = h.health.renewNow('cx', 'f1');
      await tick();
      (await h.leases.holdLaunch('cx'))();
      open();
      should(await answer).eql({ outcome: 'refused', why: 'busy' });
      should(h.asked).eql([]);
      should(h.leases.refreshing('cx')).be.false();
    });

  it('refuses a launch requested while the floor save is pending', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      open = resolve;
    });
    const h = build(CX, {
      refresh: async () => 'advanced',
      override: {
        store: {
          load: async () => ({}),
          save: async () => {
            await gate;
          },
        },
      },
    });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    const answer = h.health.renewNow('cx', 'f1');
    await tick();
    const launch = h.leases.holdLaunch('cx');
    open();
    should(await answer).eql({ outcome: 'refused', why: 'busy' });
    (await launch)();
    should(h.leases.refreshing('cx')).be.false();
  });

  it('refuses a launch that begins and ends while the roster is being read', async () => {
    const h = build(CX, {
      override: {
        liveFerrets: async () => {
          const done = await h.leases.holdLaunch('cx');
          done();
          return 0;
        },
      },
    });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    let result: unknown;
    const answer = h.health.renewNow('cx', 'f1').then(value => {
      result = value;
    });
    await tick();
    should(result).eql({ outcome: 'refused', why: 'busy' });
    should(h.refreshes).eql([]);
    await answer;
  });

  for (const count of [1, undefined])
    it(`reports busy when launch history changes during a roster read answering ${String(count)}`, async () => {
      const h = build(CX, {
        override: {
          liveFerrets: async () => {
            (await h.leases.holdLaunch('cx'))();
            return count;
          },
        },
      });
      h.readings.set('cx', h.codex(DAY, 7 * DAY));
      should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'busy' });
      should(h.refreshes).eql([]);
    });

  it('keeps the ten-minute floor across daemon restarts, sign-in and removal', async () => {
    let saved = {};
    const store = {
      load: async () => saved,
      save: async (next: typeof saved) => {
        saved = structuredClone(next);
      },
    };
    const h = build(CX, { refresh: async () => 'unchanged', override: { store } });
    h.readings.set('cx', h.codex(DAY, 7 * DAY));
    should(await h.health.renewNow('cx', 'f1')).eql({ outcome: 'no_change' });
    await h.health.onSignedIn('cx');
    await h.health.onRemoved('cx');
    await h.health.settled();
    const rebooted = build(CX, { refresh: async () => 'unchanged', override: { store } });
    rebooted.readings.set('cx', rebooted.codex(DAY, 7 * DAY));
    should(await rebooted.health.renewNow('cx', 'f1')).eql({ outcome: 'refused', why: 'floor' });
    await rebooted.clock.advance(RENEW_NOW_FLOOR_MS);
    should(await rebooted.health.renewNow('cx', 'f1')).eql({ outcome: 'no_change' });
  });

  it('clears unknown-expiry needs_you on confirmed sign-in', async () => {
    const h = build(CL);
    h.readings.set('cl', { observation: { kind: 'alive' } });
    await h.health.renewNow('cl', 'f1');
    await h.health.onSignedIn('cl');
    should(h.health.peek('cl')?.renewal?.last).be.undefined();
  });

  it('clears unknown-expiry needs_you when a healthy expiry is read', async () => {
    const h = build(CL);
    h.readings.set('cl', { observation: { kind: 'alive' } });
    await h.health.renewNow('cl', 'f1');
    h.readings.set('cl', { observation: { kind: 'alive' }, expiresAt: h.clock.nowMs() + DAY });
    await h.pass();
    should(h.health.peek('cl')?.renewal?.last).be.undefined();
  });

  it('also clears unknown-expiry needs_you on a healthy hint read', async () => {
    const h = build(CL);
    h.readings.set('cl', { observation: { kind: 'alive' } });
    await h.health.renewNow('cl', 'f1');
    await h.clock.advance(MIN);
    h.readings.set('cl', { observation: { kind: 'alive' }, expiresAt: h.clock.nowMs() + DAY });
    h.health.hint('cl');
    await tick();
    should(h.health.peek('cl')?.renewal?.last).be.undefined();
  });
});

describe('renew-now floor persistence failures', () => {
  for (const failure of ['load', 'save', 'stall'] as const)
    it(`fails closed and releases both holds on ${failure}`, async () => {
      const h = build(CX, {
        override: {
          store: {
            load: async () => {
              if (failure === 'load') throw new Error('unreadable');
              return {};
            },
            save: async () => {
              if (failure === 'save') throw new Error('disk');
              if (failure === 'stall') await new Promise(() => undefined);
            },
          },
        },
      });
      h.readings.set('cx', h.codex(DAY, 7 * DAY));
      const answer = h.health.renewNow('cx', 'f1');
      await tick();
      if (failure === 'stall') await h.clock.advance(PORT_DEADLINE_MS);
      should(await answer).eql({ outcome: 'refused', why: 'busy' });
      should(h.refreshes).eql([]);
      should(h.leases.refreshing('cx')).be.false();
      should(h.health.refreshing.size).equal(0);
    });
});
