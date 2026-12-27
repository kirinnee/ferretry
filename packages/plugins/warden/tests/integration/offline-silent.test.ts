import { describe, it } from 'bun:test';
import should from 'should';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { REFLEX_NUDGE_MESSAGE, STOP_CHECK_GRACE_MS } from '../../daemon/lib/index.ts';
import { nudged, STUCK, world } from './offline-world.ts';

/**
 * Feature 190 through the real subsystem, over fakes (the world is `offline-world.ts`): the second half of `offline.test.ts`, split off so
 * that no file takes more than 20 s alone: a silent test and what makes an outage, the stop check while the internet is down, and a
 * daemon stopped in the air. The pick-up after a cut is `offline-pickup.test.ts`.
 */

describe('the acts, through the wiring: what each reply of the two hosts does', () => {
  it('should call two silent tests in a row an outage: nothing is typed, pressed or stopped while it lasts, and it ends when a test is answered', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'hang';
    await w.pass(10 * 60, 5_000);
    for (const id of STUCK) should(await nudged(w, id)).be.false();
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
    should((await w.outages()).map(o => o.until)).eql([undefined]);
    w.restore();
    await w.pass(60, 5_000);
    const [outage] = await w.outages();
    should(outage?.until).be.a.Number();
  });

  it('should make the act WAIT after one test that is silent on one host and refused by the other, and let it go exactly once when the second test is answered', async () => {
    // The tick at which the first nudge is due, learned from a world whose network is up all the way.
    const control = world();
    let due = 0;
    for (let t = 5; t <= 900 && !(await nudged(control, 'f3')); t += 5) {
      await control.pass(5, 5_000);
      due = t;
    }
    control.disarm();
    should(due).be.within(30, 900);
    const w = world();
    // The network is up until the test one tick before the act is due, which finds one host silent and the other refused: by the rule that is a silent test too, one service down and one slow.
    await w.pass(due - 35, 5_000);
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'refused';
    await w.pass(30, 5_000);
    // It answers again before the next test. The act is due at that tick: the young silent test holds it, it did NOT go, and
    // one silent test stores no outage.
    w.restore();
    await w.pass(10, 5_000);
    should(await nudged(w, 'f3')).be.false();
    should(await w.outages()).eql([]);
    // The next sweep finds the second test answered: the waiting act goes, once.
    await w.pass(2 * 60, 5_000);
    should((await w.typedTo('f3')).filter(message => message === REFLEX_NUDGE_MESSAGE)).have.length(1);
    should(await w.outages()).eql([]);
  });

  it('should call two tests in a row that are silent on one host and refused by the other an outage: nothing is typed, pressed or stopped while it lasts, and it ends when a test is answered', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'refused';
    await w.pass(10 * 60, 5_000);
    for (const id of STUCK) should(await nudged(w, id)).be.false();
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
    should((await w.outages()).map(o => o.until)).eql([undefined]);
    w.restore();
    await w.pass(60, 5_000);
    const [outage] = await w.outages();
    should(outage?.until).be.a.Number();
  });

  it('should ask each host at most once per 30 s however many ferrets are due at the same tick', async () => {
    const w = world();
    await w.pass(10 * 60);
    // Eight ferrets, one test per 30 s tick at most: never sixteen probes in one tick.
    should(w.requests.length).be.lessThanOrEqual(2 * 20 + 2);
  });
});

describe('the stop check while the internet is down', () => {
  const followedUp = (w: ReturnType<typeof world>): boolean =>
    w.logged.some(line => line.startsWith('fleet.warden_stop_'));

  it('should not look at a failed stop while both hosts are refused, and look at it once the network is back', async () => {
    const w = world();
    w.ferrets.failStops(ferretId('f1'), 1);
    w.cut();
    w.subsystem().stopping('f1', 'stop', w.ferrets.launchOf(ferretId('f1')));
    await w.ferrets.stop(ferretId('f1'), 'polite', 'stopped by owner').catch(() => undefined);
    // Small steps: a probe that is in the air must not see its own deadline pass in one big jump of the fake clock.
    await w.pass(STOP_CHECK_GRACE_MS / 1000 + 60, 5_000);
    const attempted = w.ferrets.stops.length;
    await w.pass(120, 5_000);
    should(w.ferrets.stops).have.length(attempted);
    should(followedUp(w)).be.false();
    w.restore();
    for (let step = 0; step < 12 && !followedUp(w); step += 1) {
      await w.clock.advance(5_000);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    should(followedUp(w)).be.true();
  });
});

describe('a daemon stopped while the test is in the air', () => {
  it('should write no outage after it is disarmed', async () => {
    const w = world();
    w.cut();
    w.disarm();
    await w.pass(10 * 60);
    should(await w.outages()).eql([]);
  });
});
