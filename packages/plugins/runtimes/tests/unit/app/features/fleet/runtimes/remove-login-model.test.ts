import { describe, expect, it } from 'bun:test';
import {
  losesDefault,
  moveTargets,
  removalChange,
  runtimesOnLogin,
  stillFit,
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

describe('moveTargets', () => {
  const all = logins(
    credential({ id: 'gone' }),
    credential({ id: 'off', disabled: { source: 'login' } }),
    credential({ id: 'codex-x', harness: 'codex', harnesses: ['codex'] }),
    credential({ id: 'signed-out', ...withStatus('needs_sign_in') }),
    credential({ id: 'due', ...withStatus('refresh_due') }),
    credential({ id: 'checking', ...withStatus('checking') }),
    credential({ id: 'ready' }),
  );
  const targets = moveTargets(runtime({ name: 'r' }), all, 'gone', login => login.id);

  it('keeps only other, switched-on, READY logins of the same tool', () => {
    expect(targets.map(target => target.id)).toEqual(['ready']);
  });

  it('keeps a choice only while the runtime (by id) is still there and its target is still offered', () => {
    const rows = [runtime({ name: 'a' }), runtime({ name: 'b' })];
    const choices = new Map([
      ['rt-a', { kind: 'move', to: 'ready' } as const],
      ['rt-b', { kind: 'move', to: 'signed-out' } as const],
      ['rt-gone', { kind: 'remove' } as const],
    ]);
    expect([...stillFit(rows, all, 'gone', choices, login => login.id).keys()]).toEqual(['rt-a']);
  });
});

describe('removalChange and losesDefault', () => {
  const rows = [runtime({ name: 'a' }), runtime({ name: 'b' })];
  const choices = new Map([
    ['rt-a', { kind: 'move', to: 'x' } as const],
    ['rt-b', { kind: 'remove' } as const],
  ]);

  it('sends moves, removals and the default in the one change, by the runtimes’ names', () => {
    expect(removalChange('l', rows, choices, 'a')).toEqual({
      kind: 'credential.remove',
      id: 'l',
      switchRuntimes: { a: 'x' },
      removeRuntimes: ['b'],
      defaultRuntime: 'a',
    });
  });

  it('asks for a default only when the removed runtime was it', () => {
    expect(losesDefault({ defaultRuntime: 'b' }, rows, choices)).toBe(true);
    expect(losesDefault({ defaultRuntime: 'a' }, rows, choices)).toBe(false);
    expect(losesDefault({ defaultRuntime: null }, rows, choices)).toBe(false);
  });
});
