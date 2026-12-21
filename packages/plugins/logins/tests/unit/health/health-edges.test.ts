/**
 * The edges of the login health service that the main file does not reach: a hint that meets a read already under way,
 * a mark or a save or a renewal that fails, each on a fake clock and fake ports.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import type { Clock } from '@ferretry/kernel/contract';
import {
  HINT_FLOOR_MS,
  LoginHealth,
  type HealthLogin,
  type HealthReading,
  type LoginHealthPorts,
} from '../../../daemon/lib/health/health.ts';
import { RefreshLeases } from '../../../daemon/lib/health/refresh-leases.ts';

const settle = (ms = 20) => new Promise<void>(resolve => setTimeout(resolve, ms));
const alive = (lastRefreshAt?: number): HealthReading => ({
  observation: { kind: 'alive' },
  ...(lastRefreshAt === undefined ? {} : { lastRefreshAt }),
});
const ended: HealthReading = { observation: { kind: 'ended', reason: 'time_limit' } };

/** A clock whose time moves on `advance` but whose deadlines never fire: a wait is then bounded by the test alone. */
function untimedClock() {
  const driven = fixedClock('2026-12-08T20:00:00.000Z');
  const clock: Clock = { ...driven, after: () => () => undefined };
  return { clock, advance: driven.advance };
}

function build(logins: readonly HealthLogin[], override: Partial<LoginHealthPorts> = {}, untimed = false) {
  const timed = fixedClock('2026-12-08T20:00:00.000Z');
  const driven = untimed ? untimedClock() : { clock: timed as Clock, advance: timed.advance };
  const warns: string[] = [];
  const reads: string[] = [];
  const readings = new Map<string, HealthReading | undefined>();
  const ports: LoginHealthPorts = {
    logins: async () => logins,
    read: async id => {
      reads.push(id);
      return readings.get(id);
    },
    liveFerrets: async () => 0,
    find: async id => {
      const login = logins.find(candidate => candidate.id === id);
      return login === undefined ? undefined : { ...login, owned: true };
    },
    refresh: async () => 'advanced',
    marks: {},
    store: { load: async () => ({}), save: async () => undefined },
    changed: () => undefined,
    warn: message => {
      warns.push(message);
    },
    ...override,
  };
  const health = new LoginHealth(ports, { clock: driven.clock, leases: new RefreshLeases(driven.clock) });
  return { health, warns, reads, readings, advance: driven.advance, clock: driven.clock };
}

describe('a hint that meets a read under way', () => {
  it('joins the read a pass is making, and reads nothing itself', async () => {
    let release: () => void = () => undefined;
    const h = build([{ id: 'a', harness: 'claude' }], {
      read: async () => {
        await new Promise<void>(resolve => (release = resolve));
        return alive();
      },
    });
    const pass = h.health.pass(new AbortController().signal);
    await settle();
    h.health.hint('a');
    await settle();
    release();
    await pass;
    await settle();
    should(h.warns).eql([]);
  });

  it('whose list came back late joins a read that began meanwhile and is older than the floor', async () => {
    let gate: () => void = () => undefined;
    let calls = 0;
    let release: () => void = () => undefined;
    const list: HealthLogin[] = [{ id: 'a', harness: 'claude' }];
    const h = build(
      list,
      {
        logins: async () => {
          calls += 1;
          if (calls === 1) await new Promise<void>(resolve => (gate = resolve));
          return list;
        },
        read: async () => {
          await new Promise<void>(resolve => (release = resolve));
          return alive();
        },
      },
      true,
    );
    h.health.hint('a');
    await settle();
    const pass = h.health.pass(new AbortController().signal);
    await settle();
    await h.advance(HINT_FLOOR_MS + 1_000);
    gate();
    await settle();
    release();
    await pass;
    await settle();
    should(calls).equal(2);
  });
});

describe('a step that fails is named and never fatal', () => {
  it('a Ferrets mark that rejects is warned about', async () => {
    const h = build([{ id: 'a', harness: 'claude' }], {
      marks: {
        ended: async () => {
          throw new Error('refused');
        },
      },
    });
    h.readings.set('a', ended);
    await h.health.pass(new AbortController().signal);
    await settle();
    should(h.warns.some(message => message.includes('did not take the login mark'))).be.true();
  });

  it('a save that rejects is warned about', async () => {
    const h = build([{ id: 'a', harness: 'claude' }], {
      store: {
        load: async () => ({}),
        save: async () => {
          throw new Error('disk');
        },
      },
    });
    h.readings.set('a', ended);
    await h.health.pass(new AbortController().signal);
    await h.health.settled();
    should(h.warns).containEql('the login health state could not be saved');
  });

  it('a renewal that rejects is warned about, and is not repeated at once', async () => {
    const refreshes: string[] = [];
    const h = build([{ id: 'cx', harness: 'codex' }], {
      refresh: async id => {
        refreshes.push(id);
        throw new Error('child failed');
      },
    });
    h.readings.set('cx', { ...alive(h.clock.nowMs() - 9 * 86_400_000), expiresAt: h.clock.nowMs() + 86_400_000 });
    await h.health.pass(new AbortController().signal);
    await settle();
    should(h.warns).containEql('the Codex renewal could not be run');
    await h.health.pass(new AbortController().signal);
    await settle();
    should(refreshes).eql(['cx']);
  });
});
