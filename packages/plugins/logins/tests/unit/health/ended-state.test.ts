/** The ended LEVEL and the sign-in counter: pure transitions, every effect keyed by `signIn`. */
import { describe, it } from 'bun:test';
import should from 'should';
import { observe, signedIn } from '../../../daemon/lib/health/ended-state.ts';

describe('observe', () => {
  it('a first alive read holds counter 0 and says nothing', () => {
    const step = observe(undefined, { kind: 'alive' }, 10);
    should(step.entry).eql({ signIn: 0, alive: true });
    should(step.effect).be.undefined();
    should(step.changed).be.true();
  });

  it('an ended read sets the level at the current counter and states it', () => {
    const step = observe({ signIn: 2, alive: true }, { kind: 'ended', reason: 'time_limit' }, 99);
    should(step.entry).eql({ signIn: 2, alive: false, ended: { signIn: 2, reason: 'time_limit', since: 99 } });
    should(step.effect).eql({ kind: 'ended', signIn: 2, reason: 'time_limit' });
  });

  it('an ended login read ended again keeps its original `since` and states it again (a level, re-asserted)', () => {
    const held = { signIn: 2, alive: false, ended: { signIn: 2, reason: 'time_limit' as const, since: 99 } };
    const step = observe(held, { kind: 'ended', reason: 'time_limit' }, 5_000);
    should(step.entry).eql(held);
    should(step.changed).be.false();
    should(step.effect).eql({ kind: 'ended', signIn: 2, reason: 'time_limit' });
  });

  it('dead → alive bumps the counter, clears the level and says restored with the NEW number', () => {
    const held = { signIn: 2, alive: false, ended: { signIn: 2, reason: 'time_limit' as const, since: 99 } };
    const step = observe(held, { kind: 'alive' }, 6_000);
    should(step.entry).eql({ signIn: 3, alive: true });
    should(step.effect).eql({ kind: 'restored', signIn: 3 });
    // and a second alive read is not another bump
    const again = observe(step.entry, { kind: 'alive' }, 7_000);
    should(again.entry.signIn).equal(3);
    should(again.changed).be.false();
  });

  it('an alive login with a counter above 0 re-states restored each time (a lost restore is repaired)', () => {
    should(observe({ signIn: 3, alive: true }, { kind: 'alive' }, 1).effect).eql({ kind: 'restored', signIn: 3 });
  });

  it('an unknown read changes nothing, and still re-states an ended level', () => {
    const held = { signIn: 1, alive: false, ended: { signIn: 1, reason: 'revoked' as const, since: 4 } };
    const step = observe(held, { kind: 'unknown' }, 100);
    should(step.entry).eql(held);
    should(step.effect).eql({ kind: 'ended', signIn: 1, reason: 'revoked' });
    should(observe({ signIn: 1, alive: true }, { kind: 'unknown' }, 100).effect).be.undefined();
  });
});

describe('signedIn', () => {
  it('bumps the counter and, when the login was ended, says restored with the new number', () => {
    const held = { signIn: 4, alive: false, ended: { signIn: 4, reason: 'time_limit' as const, since: 1 } };
    const step = signedIn(held);
    should(step.entry).eql({ signIn: 5, alive: true });
    should(step.effect).eql({ kind: 'restored', signIn: 5 });
  });

  it('bumps without an effect when the login was not ended, and a read after it is not a second bump', () => {
    const step = signedIn({ signIn: 0, alive: true });
    should(step.entry.signIn).equal(1);
    should(step.effect).be.undefined();
    should(observe(step.entry, { kind: 'alive' }, 1).entry.signIn).equal(1);
  });

  it('a read that finds the new sign-in dead ends it at the NEW number', () => {
    const step = signedIn({ signIn: 4, alive: false, ended: { signIn: 4, reason: 'time_limit', since: 1 } });
    const next = observe(step.entry, { kind: 'ended', reason: 'rejected' }, 50);
    should(next.entry.ended).eql({ signIn: 5, reason: 'rejected', since: 50 });
  });
});
