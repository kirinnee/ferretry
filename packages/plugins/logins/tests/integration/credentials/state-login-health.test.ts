import { describe, it } from 'bun:test';
import type { StateRead } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import should from 'should';
import { LoginHealthStateSchema } from '../../../contract/index.ts';
import { StateLoginHealth } from '../../../daemon/adapters/credentials/state-login-health.ts';

function memoryState(options: { readonly failRead?: boolean } = {}) {
  let held: unknown;
  return {
    read: async () => {
      if (options.failRead === true) throw new Error('unreadable');
      return ok(held) as StateRead<never>;
    },
    write: async (_file: unknown, value: unknown) => {
      held = value;
    },
    get held() {
      return held;
    },
  };
}

const LOGINS = {
  'claude-4': {
    signIn: 2,
    alive: false,
    ended: { signIn: 2, reason: 'time_limit' as const, since: 1_786_000_000_000 },
  },
  'claude-2': { signIn: 0, alive: true, renewNowAt: 1_786_000_000_000 },
};

describe('the login health, held in state', () => {
  it('keeps what it is given in the one declared document and reads it back', async () => {
    const state = memoryState();
    const store = new StateLoginHealth(state as never);
    should(await store.load()).deepEqual({});
    await store.save(LOGINS);
    should(state.held).deepEqual({ format: 1, logins: LOGINS });
    should(LoginHealthStateSchema.safeParse(state.held).success).be.true();
    should(await store.load()).deepEqual(LOGINS);
  });

  it('a document that is present but unreadable THROWS (it is never read as none held)', async () => {
    await new StateLoginHealth(memoryState({ failRead: true }) as never).load().then(
      () => should.fail(undefined, undefined, 'should have thrown'),
      error => should((error as Error).message).containEql('unreadable'),
    );
    const damaged = { read: async () => ({ ok: false }) as StateRead<never>, write: async () => undefined };
    await new StateLoginHealth(damaged as never).load().then(
      () => should.fail(undefined, undefined, 'should have thrown'),
      error => should((error as Error).message).containEql('could not be read'),
    );
  });

  it('refuses a document with a word outside the closed set, or a field no one declared', () => {
    should(
      LoginHealthStateSchema.safeParse({
        format: 1,
        logins: { a: { signIn: 0, alive: true, ended: { signIn: 0, reason: 'free text', since: 1 } } },
      }).success,
    ).be.false();
    should(
      LoginHealthStateSchema.safeParse({ format: 1, logins: { a: { signIn: 0, alive: true, token: 'x' } } }).success,
    ).be.false();
  });
});
