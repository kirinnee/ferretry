/** Production renewal chain on fake I/O: the lease outlives the child, never a stalled read. */
import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import { LoginHealth } from '../../../daemon/lib/health/health.ts';
import { RefreshLeases } from '../../../daemon/lib/health/refresh-leases.ts';
import { FleetCredentialsService } from '../../../daemon/lib/credentials/credentials-service.ts';
import {
  CredentialStatusService,
  InMemoryCredentialStatusStore,
  type CredentialStatusPorts,
  type LocalCredentialFacts,
} from '../../../daemon/lib/credentials/credential-status.ts';
import { codexTokenRefresh } from '../../../daemon/adapters/credentials/token-refresh.ts';

const tick = async () => {
  for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
};
const never = <T>(): Promise<T> => new Promise(() => undefined);

function setup(
  stall:
    | 'catalog'
    | 'before'
    | 'poll'
    | 'after'
    | 'head'
    | 'headWrite'
    | 'view'
    | 'write'
    | 'kill'
    | 'host'
    | 'unavailable',
) {
  const clock = fixedClock('2026-12-21T20:00:00Z');
  const leases = new RefreshLeases(clock);
  let reads = 0;
  let spawned = 0;
  let kills = 0;
  let end: () => void = () => undefined;
  let unstall: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {
    unstall = resolve;
  });
  const facts: LocalCredentialFacts = {
    shape: { kind: 'decided', reading: { state: 'valid' } },
    codex: { state: 'tokens', hasAccess: true, hasRefresh: true, lastRefreshAt: clock.nowMs() },
  };
  const stream = () => new ReadableStream<Uint8Array>({ start: controller => controller.close() });
  const adapter = codexTokenRefresh(
    {
      start: () => {
        spawned++;
        return {
          stdout: stream(),
          stderr: stream(),
          write: () => {
            if (stall === 'write') throw new Error('pipe');
          },
          kill: () => {
            kills++;
            if (stall === 'kill') throw new Error('kill failed');
          },
          exited: new Promise<number>(resolve => {
            end = () => resolve(0);
          }),
        };
      },
    } as never,
    clock,
  );
  const heads = new InMemoryCredentialStatusStore();
  const status = new CredentialStatusService({
    local: async () => {
      reads++;
      if ((stall === 'before' && reads === 1) || (stall === 'poll' && reads === 2) || (stall === 'after' && reads >= 3))
        await gate;
      return facts;
    },
    passiveUsage: async () => (stall === 'view' ? await never() : undefined),
    activeUsage: async () => {
      throw new Error('automatic renewals must not read usage');
    },
    heads: {
      read: async id => (stall === 'head' ? await never() : await heads.read(id)),
      write: async (id, value) => (stall === 'headWrite' ? await never() : await heads.write(id, value)),
    },
    refresh: adapter,
    now: () => clock.nowMs(),
    usageIntervalMs: 60_000,
  } satisfies CredentialStatusPorts);
  const entry = {
    id: 'cx',
    credential: { store: 'ferretry' },
    resolution: { harness: 'codex', store: 'ferretry', canonicalFile: '/test/cx/auth.json' },
  };
  const credentials = new FleetCredentialsService({
    catalog: {
      entries: async () => {
        if (stall === 'catalog') await gate;
        // The door approved the owned login, but its next catalog read sees an edit.
        const resolution =
          stall === 'host'
            ? { harness: 'codex', store: 'host', canonicalFile: '/test/host/auth.json' }
            : stall === 'unavailable'
              ? { harness: 'codex', store: 'ferretry', unavailable: 'store unavailable' }
              : entry.resolution;
        return { entries: [{ ...entry, resolution }] };
      },
    },
    status,
  } as never);
  const health = new LoginHealth(
    {
      logins: async () => [{ id: 'cx', harness: 'codex' }],
      find: async () => ({ id: 'cx', harness: 'codex', owned: true }),
      read: async () => ({ observation: { kind: 'alive' }, expiresAt: clock.nowMs() + 1_000 }),
      liveFerrets: async () => 0,
      refresh: (...args) => credentials.renewAhead(...args),
      store: { load: async () => ({}), save: async () => undefined },
      changed: () => undefined,
      warn: () => undefined,
    },
    { clock, leases },
  );
  return { clock, leases, health, counts: () => ({ spawned, kills }), end: () => end(), unstall: () => unstall() };
}

describe('end-to-end refresh deadline', () => {
  for (const ownership of ['host', 'unavailable'] as const) {
    it(`refuses a login now resolving to ${ownership} at the unattended renewal boundary`, async () => {
      const h = setup(ownership);
      const answer = h.health.renewNow('cx', 'reporter');
      await tick();
      h.end();
      await h.clock.advance(250);
      await tick();
      should(h.counts().spawned).equal(0);
      should(await answer).eql({ outcome: 'refused', why: 'not_owned' });
      should(h.leases.refreshing('cx')).be.false();
    });

    it(`the loop also refuses a login now resolving to ${ownership}`, async () => {
      const h = setup(ownership);
      await h.health.pass(new AbortController().signal);
      await tick();
      h.end();
      await h.clock.advance(250);
      await tick();
      should(h.counts().spawned).equal(0);
      should(h.leases.refreshing('cx')).be.false();
    });
  }

  for (const stage of ['catalog', 'before'] as const)
    it(`refuses a launch requested during the pre-spawn ${stage} read`, async () => {
      const h = setup(stage);
      const answer = h.health.renewNow('cx', 'reporter');
      await tick();
      const launch = h.leases.holdLaunch('cx');
      h.unstall();
      await tick();
      h.end();
      await h.clock.advance(250);
      await tick();
      should(h.counts().spawned).equal(0);
      should(await answer).eql({ outcome: 'refused', why: 'busy' });
      (await launch)();
      should(h.leases.refreshing('cx')).be.false();
    });

  for (const stage of ['catalog', 'before'] as const)
    it(`prevents a late spawn after a stalled ${stage}`, async () => {
      const h = setup(stage);
      let answered = false;
      const answer = h.health.renewNow('cx', 'reporter').then(value => {
        answered = true;
        return value;
      });
      await tick();
      await h.clock.advance(30_000);
      await tick();
      should(answered).be.true();
      should(await answer).eql({ outcome: 'refused', why: 'busy' });
      should(h.leases.refreshing('cx')).be.false();
      should(h.health.refreshing.size).equal(0);
      h.unstall();
      await tick();
      should(h.counts().spawned).equal(0);
    });

  it('kills a child despite a stalled polling read, retaining both holds until exit is confirmed', async () => {
    const h = setup('poll');
    let answered = false;
    const answer = h.health.renewNow('cx', 'reporter').then(() => {
      answered = true;
    });
    await tick();
    await h.clock.advance(30_000);
    await tick();
    should(h.counts().kills).be.above(0);
    should(h.leases.refreshing('cx')).be.true();
    should(h.health.refreshing.size).equal(1);
    should(answered).be.false();
    h.end();
    await tick();
    should(answered).be.true();
    await answer;
    should(h.leases.refreshing('cx')).be.false();
    should(h.health.refreshing.size).equal(0);
  });

  for (const stage of ['after', 'head', 'headWrite', 'view'] as const)
    it(`bounds ${stage} store work after confirmed child exit`, async () => {
      const h = setup(stage);
      let answered = false;
      const answer = h.health.renewNow('cx', 'reporter').then(() => {
        answered = true;
      });
      await tick();
      h.end();
      await h.clock.advance(250);
      await tick();
      await h.clock.advance(30_000);
      await tick();
      should(answered).be.true();
      await answer;
      should(h.leases.refreshing('cx')).be.false();
      should(h.health.refreshing.size).equal(0);
    });

  it('a throwing child write still retains the lease until confirmed exit', async () => {
    const h = setup('write');
    let answered = false;
    const answer = h.health.renewNow('cx', 'reporter').then(() => {
      answered = true;
    });
    await tick();
    should(h.counts().kills).be.above(0);
    should(h.leases.refreshing('cx')).be.true();
    should(answered).be.false();
    h.end();
    await tick();
    should(answered).be.true();
    await answer;
    should(h.leases.refreshing('cx')).be.false();
  });

  it('a failed kill never releases either hold before confirmed exit', async () => {
    const h = setup('kill');
    let answered = false;
    const answer = h.health.renewNow('cx', 'reporter').then(() => {
      answered = true;
    });
    await tick();
    await h.clock.advance(30_000);
    await tick();
    should(h.counts().kills).be.above(0);
    should(answered).be.false();
    should(h.leases.refreshing('cx')).be.true();
    should(h.health.refreshing.size).equal(1);
    h.end();
    await tick();
    should(answered).be.true();
    await answer;
    should(h.leases.refreshing('cx')).be.false();
    should(h.health.refreshing.size).equal(0);
  });
});
