import { describe, it } from 'bun:test';
import should from 'should';
import { loginSignedIn } from '../../daemon/lib/login-signed-in.ts';
import { credential, runtime } from '../support/pack.ts';

const facts = (...credentials: ReturnType<typeof credential>[]) =>
  ({ runtimes: [runtime('claude-a')], credentials }) as unknown as Parameters<typeof loginSignedIn>[0];
const ID = 'claude-a-login';

describe('whether a login is signed in again (settles a "login ended" notice)', () => {
  it('should be true only for a login with a sign-in counter and no ended sign-in', () => {
    should(loginSignedIn(facts(credential(ID, { signInCounter: 3 } as never)), 'claude-a-wrapper')).equal(true);
  });
  it('should be false while the login is ended', () => {
    const ended = { signIn: 2, reason: 'expired', since: '2026-12-22T10:00:00.000Z' };
    should(loginSignedIn(facts(credential(ID, { signInCounter: 2, ended } as never)), 'claude-a-wrapper')).equal(false);
  });
  it('should be unknown for a login with no sign-in counter (a damaged health file), so the notice stands', () => {
    should(loginSignedIn(facts(credential(ID)), 'claude-a-wrapper')).equal(undefined);
  });
  it('should be unknown for a runtime or login the facts do not hold', () => {
    should(loginSignedIn(facts(credential(ID, { signInCounter: 1 } as never)), 'no-such-wrapper')).equal(undefined);
    should(loginSignedIn(facts(), 'claude-a-wrapper')).equal(undefined);
  });
});
