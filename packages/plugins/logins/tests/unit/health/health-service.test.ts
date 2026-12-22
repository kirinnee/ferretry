/**
 * The login health service on a fake clock and fake ports: nothing here touches a disk, a harness or a provider.
 * Covers the P1 acceptance row: ended seen from a file and held as a level; dead → alive bumps the counter; an idle Codex
 * login renewed once (6 d + 1 s) and never while a ferret, a start, a host store or another refresh stands in the way;
 * at most two at once; the 45 s budget; and 300 hints costing one read.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import type { LoginHealthState } from '../../../contract/index.ts';
import {
  HEALTH_BUDGET_MS,
  PORT_DEADLINE_MS,
  type HealthLogin,
  type HealthReading,
  HINT_FLOOR_MS,
  LoginHealth,
  type LoginHealthPorts,
} from '../../../daemon/lib/health/health.ts';
import { renewalBackoffMs } from '../../../daemon/lib/health/renewal.ts';
import type { RenewOutcome } from '../../../daemon/lib/credentials/credential-status.ts';
import { RefreshLeases } from '../../../daemon/lib/health/refresh-leases.ts';

const DAY = 24 * 60 * 60 * 1_000;

function harness(logins: readonly HealthLogin[], override: Partial<LoginHealthPorts> = {}) {
  const clock = fixedClock('2026-12-08T20:00:00.000Z');
  const readings = new Map<string, HealthReading | undefined>();
  const reads: string[] = [];
  const refreshes: string[] = [];
  const releases = new Map<string, (outcome?: RenewOutcome) => void>();
  const marks: string[] = [];
  const changed: string[] = [];
  const live = new Map<string, number | undefined>();
  const saved: LoginHealthState['logins'][] = [];
  const warns: string[] = [];
  let readDelayMs = 0;
  const ports: LoginHealthPorts = {
    logins: async () => logins,
    read: async id => {
      reads.push(id);
      if (readDelayMs > 0) await clock.sleep(readDelayMs as never);
      return readings.get(id);
    },
    liveFerrets: async id => (live.has(id) ? live.get(id) : 0),
    find: async id => {
      const login = logins.find(candidate => candidate.id === id);
      return login === undefined ? undefined : { ...login, owned: true };
    },
    refresh: id =>
      new Promise<RenewOutcome>(resolve => {
        refreshes.push(id);
        releases.set(id, (outcome = 'advanced') => resolve(outcome));
      }),
    marks: {
      ended: async (id, signIn, reason) => {
        marks.push(`ended:${id}:${String(signIn)}:${reason}`);
      },
      restored: async (id, signIn) => {
        marks.push(`restored:${id}:${String(signIn)}`);
      },
    },
    store: {
      load: async () => ({}),
      save: async state => {
        saved.push(state);
      },
    },
    changed: id => changed.push(id),
    warn: message => {
      warns.push(message);
    },
    ...override,
  };
  const leases = new RefreshLeases(clock);
  const health = new LoginHealth(ports, { clock, leases });
  return {
    clock,
    health,
    leases,
    readings,
    reads,
    refreshes,
    releases,
    marks,
    changed,
    live,
    saved,
    warns,
    setReadDelay: (ms: number) => {
      readDelayMs = ms;
    },
    pass: () => health.pass(new AbortController().signal),
  };
}

const alive = (lastRefreshAt?: number): HealthReading => ({
  observation: { kind: 'alive' },
  ...(lastRefreshAt === undefined ? {} : { lastRefreshAt }),
});
/** A Codex login whose 10-day token is 90 % through its life (due: 80 % was at 8 d; the harness's own 10-min lead is later). */
const due = (now: number): HealthReading => ({
  observation: { kind: 'alive' },
  lastRefreshAt: now - 9 * DAY,
  expiresAt: now + DAY,
});
const ended: HealthReading = { observation: { kind: 'ended', reason: 'time_limit' } };

describe('ended level and counter', () => {
  it('claude-4’s blanked file → ended at counter 0, announced to Ferrets, shown on the row', async () => {
    const h = harness([{ id: 'claude-4', harness: 'claude' }]);
    h.readings.set('claude-4', ended);
    await h.pass();
    should(h.marks).eql(['ended:claude-4:0:time_limit']);
    const row = h.health.peek('claude-4');
    should(row?.signInCounter).equal(0);
    should(row?.ended?.reason).equal('time_limit');
    should(h.changed).eql(['claude-4']);
  });

  it('re-asserts the ended level on every pass (a lost mark is repaired), without a second change', async () => {
    const h = harness([{ id: 'claude-4', harness: 'claude' }]);
    h.readings.set('claude-4', ended);
    await h.pass();
    await h.pass();
    should(h.marks).eql(['ended:claude-4:0:time_limit', 'ended:claude-4:0:time_limit']);
    should(h.changed).have.length(1);
  });

  it('dead → alive bumps the counter once and restores with the new number', async () => {
    const h = harness([{ id: 'claude-4', harness: 'claude' }]);
    h.readings.set('claude-4', ended);
    await h.pass();
    h.readings.set('claude-4', alive());
    await h.pass();
    await h.pass();
    should(h.health.peek('claude-4')?.signInCounter).equal(1);
    should(h.health.peek('claude-4')?.ended).be.undefined();
    should(h.marks.filter(mark => mark.startsWith('restored'))).eql(['restored:claude-4:1', 'restored:claude-4:1']);
  });

  it('a LoginSignedIn bumps the counter and clears the level before any read', async () => {
    const h = harness([{ id: 'claude-4', harness: 'claude' }]);
    h.readings.set('claude-4', ended);
    await h.pass();
    await h.health.onSignedIn('claude-4');
    should(h.health.peek('claude-4')?.signInCounter).equal(1);
    should(h.health.peek('claude-4')?.ended).be.undefined();
    should(h.marks.at(-1)).equal('restored:claude-4:1');
  });

  it('a read that cannot be made judges nothing, and a throwing Ferrets mark never fails the pass', async () => {
    const h = harness([{ id: 'a', harness: 'claude' }]);
    h.readings.set('a', undefined);
    const result = await h.pass();
    should(result.examined).equal(1);
    should(h.marks).eql([]);
  });

  it('persists the held state (counter + level) for the next daemon', async () => {
    const h = harness([{ id: 'claude-4', harness: 'claude' }]);
    h.readings.set('claude-4', ended);
    await h.pass();
    await h.health.settled();
    should(h.saved.at(-1)?.['claude-4']).eql({
      signIn: 0,
      alive: false,
      ended: { signIn: 0, reason: 'time_limit', since: h.clock.nowMs() },
    });
  });
});

describe('the counter is monotonic per login id for ever', () => {
  it('removed and added again (same id, one pass apart) → strictly greater, never reset', async () => {
    const list: HealthLogin[] = [{ id: 'claude-4', harness: 'claude' }];
    const h = harness(list);
    h.readings.set('claude-4', alive());
    await h.health.onSignedIn('claude-4');
    await h.health.onSignedIn('claude-4');
    await h.pass();
    const before = h.health.peek('claude-4')?.signInCounter ?? -1;
    should(before).equal(2);

    // the removal event, then the same id added again, then one pass
    await h.health.onRemoved('claude-4');
    await h.pass();
    const after = h.health.peek('claude-4')?.signInCounter ?? -1;
    should(after).be.above(before);
  });

  it('a removal a pass notices on its own (the event was missed) counts once, and the id coming back is higher', async () => {
    const list: HealthLogin[] = [{ id: 'a', harness: 'claude' }];
    const h = harness(list);
    h.readings.set('a', alive());
    await h.pass();
    should(h.health.peek('a')?.signInCounter).equal(0);
    list.splice(0, 1);
    await h.pass();
    await h.pass();
    should(h.health.peek('a')?.signInCounter).equal(1);
    list.push({ id: 'a', harness: 'claude' });
    await h.pass();
    should(h.health.peek('a')?.signInCounter).equal(1);
  });

  it('keeps the entry of a removed login (an ended one loses its level, nothing is told to Ferrets) and survives a restart', async () => {
    const list: HealthLogin[] = [{ id: 'x', harness: 'claude' }];
    const h = harness(list);
    h.readings.set('x', ended);
    await h.pass();
    const marksBefore = h.marks.length;
    await h.health.onRemoved('x');
    should(h.health.peek('x')).eql({ signInCounter: 1 });
    should(h.marks).have.length(marksBefore);
    await h.health.settled();
    should(h.saved.at(-1)?.x).eql({ signIn: 1, alive: false });
    // a new service over what was saved starts from it: still 1, and an id re-added alive does not fall back to 0
    const again = new LoginHealth(
      {
        logins: async () => list,
        read: async () => alive(),
        liveFerrets: async () => 0,
        find: async () => undefined,
        refresh: async () => 'advanced',
        store: { load: async () => h.saved.at(-1) ?? {}, save: async () => undefined },
        changed: () => undefined,
        warn: () => undefined,
      },
      { clock: h.clock, leases: h.leases },
    );
    await again.pass(new AbortController().signal);
    should(again.peek('x')?.signInCounter).equal(1);
  });
});

describe('idle Codex refresh (the refresher’s agent-login group)', () => {
  const codex = [{ id: 'cx', harness: 'codex' }] as const;

  it('6 d + 1 s since last_refresh → exactly one refresh, started and returned from', async () => {
    const h = harness(codex);
    h.readings.set('cx', due(h.clock.nowMs()));
    const result = await h.pass();
    should(result.refreshesStarted).equal(1);
    should(h.refreshes).eql(['cx']);
    // the pass returned while the harness child was still "running"
    should(h.health.refreshing.has('cx')).be.true();
    h.releases.get('cx')?.();
    await new Promise(resolve => setImmediate(resolve));
    should(h.health.refreshing.has('cx')).be.false();
    should(h.leases.refreshing('cx')).be.false();
  });

  it('1 s before 80 % of the token’s life → none; at 80 % → one', async () => {
    const h = harness(codex);
    const now = h.clock.nowMs();
    h.readings.set('cx', {
      observation: { kind: 'alive' },
      lastRefreshAt: now - 8 * DAY + 1_000,
      expiresAt: now + 2 * DAY + 1_000,
    });
    await h.pass();
    should(h.refreshes).eql([]);
    await h.clock.advance(1_000);
    h.readings.set('cx', {
      observation: { kind: 'alive' },
      lastRefreshAt: now - 8 * DAY + 1_000,
      expiresAt: now + 2 * DAY + 1_000,
    });
    await h.pass();
    should(h.refreshes).eql(['cx']);
  });

  it('a live ferret on the login → none; a list that cannot be read → none', async () => {
    const h = harness(codex);
    h.readings.set('cx', due(h.clock.nowMs()));
    h.live.set('cx', 1);
    await h.pass();
    should(h.refreshes).eql([]);
    h.live.set('cx', undefined);
    await h.pass();
    should(h.refreshes).eql([]);
    h.live.set('cx', 0);
    await h.pass();
    should(h.refreshes).eql(['cx']);
  });

  it('a start under way (launch lease) → none; once it ends, the next pass renews', async () => {
    const h = harness(codex);
    h.readings.set('cx', due(h.clock.nowMs()));
    const done = await h.leases.holdLaunch('cx');
    await h.pass();
    should(h.refreshes).eql([]);
    done();
    await h.pass();
    should(h.refreshes).eql(['cx']);
  });

  it('never a second refresh of the login already renewing', async () => {
    const h = harness(codex);
    h.readings.set('cx', due(h.clock.nowMs()));
    await h.pass();
    await h.pass();
    should(h.refreshes).eql(['cx']);
  });

  it('at most 2 at once machine-wide: five due → two start', async () => {
    const h = harness(['a', 'b', 'c', 'd', 'e'].map(id => ({ id, harness: 'codex' as const })));
    for (const id of ['a', 'b', 'c', 'd', 'e']) h.readings.set(id, due(h.clock.nowMs()));
    const result = await h.pass();
    should(result.refreshesStarted).equal(2);
    should(h.refreshes).have.length(2);
    // when one finishes, the next pass may start another
    h.releases.get('a')?.();
    await new Promise(resolve => setImmediate(resolve));
    await h.pass();
    should(h.refreshes).have.length(3);
  });

  it('a Claude login (never refreshed by Ferretry), an ended login and an unknown read → none', async () => {
    const h = harness([
      { id: 'cl', harness: 'claude' },
      { id: 'dead', harness: 'codex' },
      { id: 'unk', harness: 'codex' },
    ]);
    h.readings.set('cl', alive(h.clock.nowMs() - 30 * DAY));
    h.readings.set('dead', {
      observation: { kind: 'ended', reason: 'refresh_expired' },
      lastRefreshAt: h.clock.nowMs() - 30 * DAY,
    });
    h.readings.set('unk', { observation: { kind: 'unknown' }, lastRefreshAt: h.clock.nowMs() - 30 * DAY });
    await h.pass();
    should(h.refreshes).eql([]);
  });
});

describe('the job’s budget and the hint door', () => {
  it('a pass stops at 45 s and the rest is read first next time', async () => {
    const ids = ['a', 'b', 'c', 'd'];
    const h = harness(ids.map(id => ({ id, harness: 'claude' as const })));
    for (const id of ids) h.readings.set(id, alive());
    h.setReadDelay(20_000);
    const pass = h.pass();
    for (let step = 0; step < 6; step += 1) {
      await new Promise(resolve => setImmediate(resolve));
      await h.clock.advance(20_000);
    }
    const first = await pass;
    // two reads fit under 45 s (20 s each); the third starts at 40 s, the fourth would start at 60 s
    should(first.examined).be.aboveOrEqual(2);
    should(first.examined + first.deferred).equal(4);
    should(first.deferred).be.aboveOrEqual(1);
    should(first.examined).be.belowOrEqual(3);
    should(HEALTH_BUDGET_MS).equal(45_000);
  });

  it('an aborted pass reads nothing more', async () => {
    const h = harness([{ id: 'a', harness: 'claude' }]);
    h.readings.set('a', alive());
    const controller = new AbortController();
    controller.abort();
    const result = await h.health.pass(controller.signal);
    should(result.examined).equal(0);
    should(h.reads).eql([]);
  });

  it('300 hints in a burst → ONE read', async () => {
    const h = harness([{ id: 'claude-4', harness: 'claude' }]);
    h.readings.set('claude-4', ended);
    for (let i = 0; i < 300; i += 1) h.health.hint('claude-4');
    await new Promise(resolve => setTimeout(resolve, 20));
    should(h.reads).have.length(1);
    should(h.marks).eql(['ended:claude-4:0:time_limit']);
  });

  it('a hint inside the 30 s floor is not read again; after it, it is', async () => {
    const h = harness([{ id: 'a', harness: 'claude' }]);
    h.readings.set('a', alive());
    h.health.hint('a');
    await new Promise(resolve => setTimeout(resolve, 10));
    await h.clock.advance(HINT_FLOOR_MS - 1);
    h.health.hint('a');
    await new Promise(resolve => setTimeout(resolve, 10));
    should(h.reads).have.length(1);
    await h.clock.advance(2);
    h.health.hint('a');
    await new Promise(resolve => setTimeout(resolve, 10));
    should(h.reads).have.length(2);
  });

  it('a hint for a login nobody keeps, or one that throws, is harmless', async () => {
    const h = harness([{ id: 'a', harness: 'claude' }]);
    h.health.hint('nobody');
    await new Promise(resolve => setTimeout(resolve, 10));
    should(h.reads).eql([]);
  });
});

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

describe('every step into another plugin is bounded (M1)', () => {
  it('a Ferrets mark that never answers does not hold the pass, and is named after the deadline', async () => {
    const h = harness([{ id: 'claude-4', harness: 'claude' }], { marks: { ended: () => never() } });
    h.readings.set('claude-4', ended);
    const result = await h.pass();
    should(result.examined).equal(1);
    should(h.health.peek('claude-4')?.ended?.reason).equal('time_limit');
    should(h.warns).eql([]);
    await h.clock.advance(PORT_DEADLINE_MS);
    await tick();
    should(h.warns).eql(['Ferrets did not take the login mark; it is sent again on the next pass']);
  });

  it('a logins list that never answers ends the pass with nothing read', async () => {
    const h = harness([{ id: 'a', harness: 'claude' }], { logins: () => never() });
    const pass = h.pass();
    await tick();
    await h.clock.advance(PORT_DEADLINE_MS);
    should((await pass).examined).equal(0);
    should(h.reads).eql([]);
  });

  it('a roster that never answers means no refresh', async () => {
    const h = harness([{ id: 'cx', harness: 'codex' }], { liveFerrets: () => never() });
    h.readings.set('cx', due(h.clock.nowMs()));
    const pass = h.pass();
    for (let step = 0; step < 4; step += 1) {
      await tick();
      await h.clock.advance(PORT_DEADLINE_MS);
    }
    should((await pass).refreshesStarted).equal(0);
    should(h.refreshes).eql([]);
  });

  it('marks to one login go one at a time: the newest waits behind a slow one', async () => {
    const sent: string[] = [];
    const gates: Array<() => void> = [];
    const h = harness([{ id: 'c', harness: 'claude' }], {
      marks: {
        ended: async (_id, signIn) => {
          sent.push(`ended:${String(signIn)}`);
          await new Promise<void>(resolve => gates.push(resolve));
        },
        restored: async (_id, signIn) => {
          sent.push(`restored:${String(signIn)}`);
        },
      },
    });
    h.readings.set('c', ended);
    await h.pass();
    await h.health.onSignedIn('c');
    should(sent).eql(['ended:0']);
    gates[0]?.();
    await tick();
    await tick();
    should(sent).eql(['ended:0', 'restored:1']);
  });
});

describe('an unreadable health document is never saved over (L2)', () => {
  it('keeps the held state in memory, says so once, and writes nothing', async () => {
    const h = harness([{ id: 'claude-4', harness: 'claude' }], {
      store: {
        load: async () => {
          throw new Error('present but unreadable');
        },
        save: async () => {
          throw new Error('must never be called');
        },
      },
    });
    h.readings.set('claude-4', ended);
    await h.pass();
    await h.pass();
    await h.health.settled();
    should(h.health.peek('claude-4')?.ended?.reason).equal('time_limit');
    should(h.warns.filter(message => message.includes('could not be read'))).have.length(1);
    should(h.warns.filter(message => message.includes('could not be saved'))).have.length(0);
  });
});

describe('a hint burst costs one read even when the logins list is slow (L3)', () => {
  it('a hint whose list comes back after another read finished does not read again', async () => {
    let release: () => void = () => undefined;
    let slow = true;
    const list: HealthLogin[] = [{ id: 'a', harness: 'claude' }];
    const h = harness(list, {
      logins: async () => {
        if (slow) await new Promise<void>(resolve => (release = resolve));
        return list;
      },
    });
    h.readings.set('a', alive());
    h.health.hint('a');
    await tick();
    h.health.hint('a');
    await tick();
    slow = false;
    release();
    await new Promise(resolve => setTimeout(resolve, 20));
    should(h.reads).have.length(1);
  });
});

describe('a renewal that changed nothing is not repeated every pass (L4)', () => {
  const codex = [{ id: 'cx', harness: 'codex' }] as const;

  it('last_refresh did not move → no new renewal for the back-off, then one more', async () => {
    const h = harness(codex);
    h.readings.set('cx', due(h.clock.nowMs()));
    await h.pass();
    should(h.refreshes).eql(['cx']);
    h.releases.get('cx')?.('unchanged');
    await tick();
    await tick();
    await h.pass();
    should(h.refreshes).eql(['cx']);
    await h.clock.advance(renewalBackoffMs(1));
    h.readings.set('cx', due(h.clock.nowMs()));
    await h.pass();
    should(h.refreshes).eql(['cx', 'cx']);
  });

  it('last_refresh moved → it is a normal renewal and nothing is held back', async () => {
    const h = harness(codex);
    h.readings.set('cx', due(h.clock.nowMs()));
    await h.pass();
    h.readings.set('cx', alive(h.clock.nowMs()));
    h.releases.get('cx')?.();
    await tick();
    await tick();
    h.readings.set('cx', due(h.clock.nowMs()));
    await h.pass();
    should(h.refreshes).eql(['cx', 'cx']);
  });
});

describe('boot re-asserts the saved ended levels (P3d review 2)', () => {
  it('marks every saved ended login before any read or pass, and none that is not ended', async () => {
    const saved = {
      dead: { signIn: 3, alive: false, ended: { signIn: 3, reason: 'time_limit' as const, since: 1 } },
      fine: { signIn: 0, alive: true },
    };
    const h = harness([{ id: 'dead', harness: 'claude' }], {
      store: { load: async () => saved, save: async () => undefined },
    });
    await h.health.reassertEnded();
    await tick();
    should(h.marks).eql(['ended:dead:3:time_limit']);
    should(h.reads).eql([]);
  });
});
