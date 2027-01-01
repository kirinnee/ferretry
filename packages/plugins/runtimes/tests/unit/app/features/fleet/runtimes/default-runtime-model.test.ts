import { describe, expect, it } from 'bun:test';
import { type Instant, InstantSchema } from '@ferretry/std';
import {
  defaultOptionLabel,
  isDefaultRuntime,
  keepDefaultLabel,
  runtimeStateWords,
} from '../../../../../../app/features/fleet/runtimes/default-runtime-model.ts';
import { QUOTA_KEY_REFUSED_NOTE } from '@ferretry/plugin-logins/contract';
import { credential, machine, runtime } from '../account-support.ts';
import { credentialsOf } from './support-b.ts';

const at = (value: string): Instant => InstantSchema.parse(value);

describe('runtimeStateWords', () => {
  it('says the login word of a runtime that is fine', () => {
    const ferretry = runtime({ name: 'a', credential: { id: 'x', store: 'ferretry', status: 'ready' } });
    expect(runtimeStateWords(ferretry, machine())).toBe('ready');
    expect(
      runtimeStateWords(
        runtime({ name: 'a', credential: { id: 'x', store: 'host', status: 'refresh_due' } }),
        machine(),
      ),
    ).toBe('resting');
    // Codex keeps its own words for a due login
    expect(
      runtimeStateWords(
        runtime({ name: 'a', harness: 'codex', credential: { id: 'x', store: 'ferretry', status: 'refresh_due' } }),
        machine(),
      ),
    ).toBe('refresh due');
    expect(runtimeStateWords(runtime({ name: 'a', credential: { id: 'x', store: 'host' } }), machine())).toBe(
      'checking',
    );
  });

  it('never calls a terminal sign-in Ferretry cannot see ready', () => {
    expect(runtimeStateWords(runtime({ name: 'a' }), machine())).toBe('uses the sign-in on this machine');
    expect(
      runtimeStateWords(
        runtime({ name: 'a', credential: { id: 'x', store: 'host', status: 'needs_sign_in' } }),
        machine(),
      ),
    ).toBe('needs sign-in');
  });

  it('says a login that is a key needs a key', () => {
    const glm = runtime({ name: 'a', credential: { id: 'x', store: 'environment', status: 'needs_sign_in' } });
    expect(runtimeStateWords(glm, machine())).toBe('needs a key');
  });

  it('says a key the provider refused is refused, never ready', () => {
    const glm = runtime({ name: 'a', credential: { id: 'glm', store: 'environment', status: 'ready' } });
    const usage = (note: string) => ({
      fiveHour: {},
      weekly: {},
      provider: {
        source: 'zai-coding-plan',
        via: 'unknown',
        windows: [],
        exhausted: false,
        unverified: false,
        note,
        at: '2026-10-13T07:59:00.000Z',
      },
    });
    const loginWith = (note: string) =>
      credentialsOf(credential({ id: 'glm', store: 'environment', usage: usage(note) })).logins[0];
    expect(runtimeStateWords(glm, machine(), loginWith(QUOTA_KEY_REFUSED_NOTE))).toBe('key refused');
    expect(runtimeStateWords(glm, machine(), loginWith('The provider did not answer.'))).toBe('ready');
  });

  it('says a switch-off first, with the day it ends when there is one', () => {
    const off = runtime({ name: 'a', disabled: { source: 'login' } });
    const until = runtime({ name: 'a', disabled: { source: 'runtime', until: at('2026-11-04T00:00:00.000Z') } });
    expect(runtimeStateWords(off, machine())).toBe('switched off');
    expect(runtimeStateWords(until, machine())).toBe('switched off until 4 Nov 2026');
  });

  it('says a missing CLI before the login word, and reads a machine that has not answered as installed', () => {
    const codex = runtime({ name: 'a', harness: 'codex' });
    const noCodex = machine({ tools: [{ harness: 'codex', label: 'Codex', installed: false }] });
    expect(runtimeStateWords(codex, noCodex)).toBe('Codex not installed');
    expect(runtimeStateWords(codex, null)).toBe('uses the sign-in on this machine');
  });
});

describe('the control’s words', () => {
  it('names the runtime and its harness, and says what is kept', () => {
    const agent = runtime({ name: 'agent' });
    expect(defaultOptionLabel({ name: 'GLM work', harness: 'OpenCode', login: 'GLM / Z.ai' })).toBe(
      'GLM work (OpenCode)',
    );
    expect(isDefaultRuntime(machine({ defaultRuntime: 'agent' }), agent)).toBe(true);
    expect(isDefaultRuntime(machine({ defaultRuntime: 'other' }), agent)).toBe(false);
    expect(isDefaultRuntime(null, agent)).toBe(false);
    expect(keepDefaultLabel('agent')).toBe('Keep agent');
    expect(keepDefaultLabel(null)).toBe('Keep automatic');
  });
});
