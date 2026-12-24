import { describe, expect, it } from 'bun:test';
import {
  losesDefault,
  moveTargets,
  refusedTargets,
  removalChange,
  runtimesOnLogin,
  stillFit,
} from '../../../../../../app/features/fleet/runtimes/remove-login-model.ts';
import { credential, runtime, withStatus } from '../account-support.ts';
import { LoginListSchema, QUOTA_KEY_REFUSED_NOTE } from '@ferretry/plugin-logins/contract';

/** What a login reads when the company refused its key (the whole reading, as the daemon's list carries it). */
const REFUSED_READING = {
  source: 'zai-coding-plan',
  via: 'unknown',
  windows: [],
  exhausted: false,
  unverified: false,
  note: QUOTA_KEY_REFUSED_NOTE,
  at: '2026-12-24T01:00:00.000Z',
};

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

describe('moveTargets: the same kind only', () => {
  const key = (id: string, preset: string | undefined, extra: Record<string, unknown> = {}) =>
    credential({
      id,
      store: 'environment',
      environment: {
        ...(preset === undefined
          ? {}
          : { preset: { id: preset, label: preset, docs: 'https://example.test/' + preset } }),
        variables: [],
        quotaSource: 'zai-coding-plan',
        missingSecrets: [],
        test: { available: false, reason: 'No test.' },
      },
      ...extra,
    });
  const ids = (from: string, ...all: ReturnType<typeof credential>[]) =>
    moveTargets(runtime({ name: 'r' }), logins(...all), from, login => login.id).map(target => target.id);

  it('a runtime on a sign-in is offered sign-ins, never a key of another company (ready though it is)', () => {
    expect(
      ids('signin', credential({ id: 'signin' }), credential({ id: 'other-signin' }), key('zai-key', 'zai')),
    ).toEqual(['other-signin']);
  });

  it('a runtime on a key is offered only a key made from the same preset, never a sign-in or a key without a preset', () => {
    expect(
      ids(
        'zai-1',
        key('zai-1', 'zai'),
        key('zai-2', 'zai'),
        key('kimi-1', 'kimi'),
        key('bare', undefined),
        credential({ id: 'signin' }),
      ),
    ).toEqual(['zai-2']);
    expect(ids('bare', key('bare', undefined), key('bare-2', undefined))).toEqual([]);
  });

  it('a same-company key the company REFUSED reads ready but is not offered, and is named when nothing else is', () => {
    const refused = key('zai-2', 'zai', { usage: { fiveHour: {}, weekly: {}, provider: REFUSED_READING } });
    expect(ids('zai-1', key('zai-1', 'zai'), refused, key('zai-3', 'zai'))).toEqual(['zai-3']);
    expect(ids('zai-1', key('zai-1', 'zai'), refused)).toEqual([]);
    expect(
      refusedTargets(runtime({ name: 'r' }), logins(key('zai-1', 'zai'), refused), 'zai-1', login => login.id),
    ).toEqual(['zai-2']);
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
