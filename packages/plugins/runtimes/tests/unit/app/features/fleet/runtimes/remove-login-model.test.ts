import { describe, expect, it } from 'bun:test';
import {
  firstChoice,
  losesDefault,
  moveTargets,
  removalChange,
  runtimesOnLogin,
} from '../../../../../../app/features/fleet/runtimes/remove-login-model.ts';
import { credential, runtime, withStatus } from '../account-support.ts';
import { LoginListSchema } from '@ferretry/plugin-logins/contract';

const logins = (...each: ReturnType<typeof credential>[]) =>
  LoginListSchema.parse({ format: 1, machine: 'studio-mac', logins: each }).logins;

describe('runtimesOnLogin', () => {
  it('leaves out a runtime Ferretry made from the login by itself: it goes with it, unasked', () => {
    const [login] = logins(credential({ id: 'a', usedBy: ['mine', 'made'], usedByDerived: ['made'] }));
    const rows = runtimesOnLogin(login as never, [runtime({ name: 'mine' }), runtime({ name: 'made' })]);
    expect(rows.map(row => row.name)).toEqual(['mine']);
  });

  it('is empty for a login only a made runtime uses', () => {
    const [login] = logins(credential({ id: 'a', usedBy: ['made'], usedByDerived: ['made'] }));
    expect(runtimesOnLogin(login as never, [runtime({ name: 'made' })])).toEqual([]);
  });
});

describe('moveTargets and firstChoice', () => {
  const all = logins(
    credential({ id: 'gone' }),
    credential({ id: 'off', disabled: { source: 'login' } }),
    credential({ id: 'codex-x', harness: 'codex', harnesses: ['codex'] }),
    credential({ id: 'signed-out', ...withStatus('needs_sign_in') }),
    credential({ id: 'ready' }),
  );
  const targets = moveTargets(runtime({ name: 'r' }), all, 'gone', login => login.id);

  it('keeps only other, switched-on logins of the same tool, marking one that needs sign-in', () => {
    expect(targets.map(target => [target.id, target.needsSignIn])).toEqual([
      ['signed-out', true],
      ['ready', false],
    ]);
  });

  it('preselects the first READY login, never one that needs sign-in, and nothing when none is ready', () => {
    expect(firstChoice(targets)).toEqual({ kind: 'move', to: 'ready' });
    expect(firstChoice(targets.filter(target => !target.ready))).toBeUndefined();
  });
});

describe('removalChange and losesDefault', () => {
  const rows = [runtime({ name: 'a' }), runtime({ name: 'b' })];
  const choices = new Map([
    ['a', { kind: 'move', to: 'x' } as const],
    ['b', { kind: 'remove' } as const],
  ]);

  it('sends moves, removals and the default in the one change', () => {
    expect(removalChange('l', rows, choices, 'a')).toEqual({
      kind: 'credential.remove',
      id: 'l',
      switchRuntimes: { a: 'x' },
      removeRuntimes: ['b'],
      defaultRuntime: 'a',
    });
  });

  it('asks for a default only when the removed runtime was it', () => {
    expect(losesDefault({ defaultRuntime: 'b' }, choices)).toBe(true);
    expect(losesDefault({ defaultRuntime: 'a' }, choices)).toBe(false);
    expect(losesDefault({ defaultRuntime: null }, choices)).toBe(false);
  });
});
