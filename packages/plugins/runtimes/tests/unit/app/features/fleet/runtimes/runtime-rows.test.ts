import { describe, expect, it } from 'bun:test';
import { QUOTA_KEY_REFUSED_NOTE } from '@ferretry/plugin-logins/contract';
import { missingThing, runtimeRows } from '../../../../../../app/features/fleet/runtimes/runtime-rows.ts';
import { credential, machine, runtime } from '../account-support.ts';
import { credentialsOf } from './support-b.ts';

const logins = credentialsOf(credential({ id: 'claude-personal' })).logins;
const broken = (name: string, reason: string, more: Record<string, unknown> = {}) =>
  runtime({ name, launch: { available: false, reason }, ...more } as never);

describe('missingThing: the one thing between a runtime and a start', () => {
  const noCodex = machine({ tools: [{ harness: 'codex', label: 'Codex', installed: false }] });

  it('is nothing for a runtime that can start, and for a machine that has not answered', () => {
    expect(missingThing(runtime({ name: 'a' }), machine())).toBeNull();
    expect(missingThing(runtime({ name: 'a', harness: 'codex' }), null)).toBeNull();
  });

  it('says the tool is not installed, with Install, before anything else', () => {
    const codex = runtime({
      name: 'a',
      harness: 'codex',
      credential: { id: 'x', store: 'host', status: 'needs_sign_in' },
    });
    expect(missingThing(codex, noCodex)).toEqual({ help: 'install', sentence: 'Not installed' });
  });

  it('says a signed-out login is signed out, with Sign in', () => {
    const out = runtime({ name: 'a', credential: { id: 'x', store: 'host', status: 'needs_sign_in' } });
    expect(missingThing(out, machine())).toEqual({ help: 'sign-in', sentence: 'Signed out' });
  });

  it('says a login that is a key needs a key, with Add key: there is nothing to sign in to', () => {
    const out = runtime({ name: 'a', credential: { id: 'x', store: 'environment', status: 'needs_sign_in' } });
    expect(missingThing(out, machine())).toEqual({ help: 'key', sentence: 'Needs a key' });
  });

  it('says a key the provider refused is refused, with Change key, and lets a real blocker speak first', () => {
    const refused = credential({
      id: 'glm',
      store: 'environment',
      usage: {
        fiveHour: {},
        weekly: {},
        provider: {
          source: 'zai-coding-plan',
          via: 'unknown',
          windows: [],
          exhausted: false,
          unverified: false,
          note: QUOTA_KEY_REFUSED_NOTE,
          at: '2026-10-13T07:59:00.000Z',
        },
      },
    } as never);
    const [login] = credentialsOf(refused).logins;
    expect(missingThing(runtime({ name: 'a' }), machine(), login)).toEqual({
      help: 'new-key',
      sentence: 'Key refused',
    });
    expect(missingThing(broken('a', 'Profile Old does not exist'), machine(), login)?.help).toBe('look');
  });

  it('gives the daemon’s own sentence for anything else, with a link to look', () => {
    expect(missingThing(broken('a', 'Profile Old does not exist'), machine())).toEqual({
      help: 'look',
      sentence: 'Profile Old does not exist',
    });
  });

  it('does not offer to install a tool nobody can run here', () => {
    const odd = runtime({ name: 'odd', harness: 'gemini-cli' });
    expect(missingThing(odd, machine())?.help).toBe('look');
  });
});

describe('runtimeRows: one flat list, in the order a person looks', () => {
  const names = (rows: ReturnType<typeof runtimeRows>) => rows.map(row => row.runtime.name);

  it('puts the default first, then what can start, then what needs one thing, then what is switched off', () => {
    const rows = runtimeRows(
      [
        runtime({ name: 'off', disabled: { source: 'runtime' } }),
        broken('needs', 'Profile Old does not exist'),
        runtime({ name: 'works' }),
        runtime({ name: 'chosen' }),
      ],
      logins,
      machine({ defaultRuntime: 'chosen' }),
    );
    expect(names(rows)).toEqual(['chosen', 'works', 'needs', 'off']);
    expect(rows.map(row => row.isDefault)).toEqual([true, false, false, false]);
    expect(rows[2]?.missing?.help).toBe('look');
    expect(rows[3]?.missing, 'a switched-off runtime is not asked what it lacks').toBeNull();
  });

  it('leaves out a runtime Ferretry made beside one the person set up, unless it is the default', () => {
    const own = runtime({ name: 'own', credential: { id: 'glm', store: 'environment', status: 'ready' } });
    const made = runtime({ name: 'made', credential: { id: 'glm', store: 'environment', status: 'ready' } });
    const glm = [{ ...logins[0], id: 'glm', usedByDerived: ['made'] }] as never;
    expect(names(runtimeRows([own, made], glm, machine({ defaultRuntime: 'own' })))).toEqual(['own']);
    expect(names(runtimeRows([own, made], glm, machine({ defaultRuntime: 'made' })))).toEqual(['made', 'own']);
  });

  it('says each row in the same words everywhere, and draws no row for a machine that has none', () => {
    const rows = runtimeRows([runtime({ name: 'a', label: 'Mine' })], logins, null);
    expect(rows[0]?.words.name).toBe('Mine');
    expect(rows[0]?.isDefault).toBe(false);
    expect(runtimeRows([], logins, null)).toEqual([]);
  });
});
