/** The login-refresh lease: a refresh skips a start in progress; a start waits (at most 30 s) for a refresh. */
import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import { LAUNCH_WAIT_MS, LaunchWaitTimeout, RefreshLeases } from '../../../daemon/lib/health/refresh-leases.ts';

describe('RefreshLeases', () => {
  it('holds one refresh per login; a second is refused until the first releases (idempotent)', () => {
    const leases = new RefreshLeases(fixedClock());
    const release = leases.tryHoldRefresh('a');
    should(release).be.a.Function();
    should(leases.tryHoldRefresh('a')).be.undefined();
    should(leases.tryHoldRefresh('b')).be.a.Function();
    release?.();
    release?.();
    should(leases.refreshing('a')).be.false();
    should(leases.tryHoldRefresh('a')).be.a.Function();
  });

  it('refuses a refresh while a start holds the login, and lets it through after', async () => {
    const leases = new RefreshLeases(fixedClock());
    const done = await leases.holdLaunch('a');
    should(leases.launching('a')).be.true();
    should(leases.tryHoldRefresh('a')).be.undefined();
    done();
    should(leases.launching('a')).be.false();
    should(leases.tryHoldRefresh('a')).be.a.Function();
  });

  it('a start waits for a running refresh and goes on once it releases', async () => {
    const leases = new RefreshLeases(fixedClock());
    const release = leases.tryHoldRefresh('a') as () => void;
    let started = false;
    const start = leases.holdLaunch('a').then(done => {
      started = true;
      return done;
    });
    await Promise.resolve();
    should(started).be.false();
    release();
    const done = await start;
    should(started).be.true();
    done();
  });

  it('a start waits strictly longer than the refresh child’s own 30 s bound', () => {
    should(LAUNCH_WAIT_MS).be.above(30_000);
  });

  it('a start still facing a running refresh at the end of the wait is REFUSED and holds nothing', async () => {
    const clock = fixedClock();
    const leases = new RefreshLeases(clock);
    leases.tryHoldRefresh('a');
    let outcome: unknown;
    const start = leases.holdLaunch('a').then(
      () => (outcome = 'proceeded'),
      error => (outcome = error),
    );
    await clock.advance(LAUNCH_WAIT_MS - 1);
    await Promise.resolve();
    should(outcome).be.undefined();
    await clock.advance(1);
    await start;
    should(outcome).be.instanceOf(LaunchWaitTimeout);
    should((outcome as Error).message).containEql('was not started');
    should(leases.launching('a')).be.false();
  });
});

describe('RefreshLeases — releasing a start’s hold', () => {
  it('a second release of the same hold changes nothing (the other start keeps the login)', async () => {
    const leases = new RefreshLeases(fixedClock());
    const first = await leases.holdLaunch('a');
    const second = await leases.holdLaunch('a');
    first();
    first();
    should(leases.launching('a')).be.true();
    second();
    should(leases.launching('a')).be.false();
  });
});
