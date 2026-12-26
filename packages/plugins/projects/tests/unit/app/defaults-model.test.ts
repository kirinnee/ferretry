import { describe, expect, it } from 'bun:test';
import { RuntimeCatalogSchema } from '@ferretry/plugin-runtimes/contract';
import {
  MACHINE_DEFAULT,
  permissionModeOf,
  permissionWords,
  runtimeChoices,
  strayWords,
  worktreeRootOf,
} from '../../../app/features/project-setup/defaults-model.ts';
import { startFerretHref } from '../../../app/lib/start-href.ts';

const runtime = (name: string, extra: { launch?: object; disabled?: object } = {}) => ({
  id: `rt-${name}`,
  name,
  wrapper: name,
  harness: 'claude-code' as const,
  credential: { id: `login-${name}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: {
    harness: 'claude-code',
    available: { available: true },
    applied: [],
    skipped: [],
    conflicts: [],
    partial: [],
  },
  modelSet: { source: 'harness-default' },
  launch: { available: true },
  sameAs: [],
  ...extra,
});
const catalog = (...rows: ReturnType<typeof runtime>[]) =>
  RuntimeCatalogSchema.parse({ format: 'present', runtimes: rows });

describe('runtimeChoices', () => {
  it('puts the machine default first, then what can start, then what cannot with the daemon’s reason', () => {
    const choices = runtimeChoices(
      catalog(
        runtime('dsh-deepseek', { launch: { available: false, reason: 'Not installed' } }),
        runtime('claude-opus'),
        runtime('codex-default', { disabled: { source: 'runtime', reason: 'Switched off for now' } }),
      ),
      'claude-opus',
      MACHINE_DEFAULT,
    );
    expect(choices.map(choice => choice.label)).toEqual([
      // The one name of a runtime: every other picker says the same, and none says how it signed in.
      'Machine default (Claude)',
      'Claude',
      'dsh-deepseek',
      'codex-default',
    ]);
    expect(choices.map(choice => choice.value)).toEqual(['', 'claude-opus', 'dsh-deepseek', 'codex-default']);
    expect(choices.filter(choice => choice.disabled === true).map(choice => choice.hint)).toEqual([
      'Not installed',
      'Switched off for now',
    ]);
  });

  it('names the second "Claude 2" with the tool beside it when the FIRST of two logins is signed out', () => {
    const logins = [
      { id: 'login-claude-a', harness: 'claude-code', store: 'host' as const, email: 'a@example.test' },
      { id: 'login-claude-b', harness: 'claude-code', store: 'host' as const, email: 'b@example.test' },
    ];
    const choices = runtimeChoices(
      catalog(runtime('claude-a', { launch: { available: false, reason: 'Sign in first.' } }), runtime('claude-b')),
      undefined,
      MACHINE_DEFAULT,
      logins,
    );
    expect(choices.map(choice => [choice.label, choice.hint])).toEqual([
      ['Machine default', undefined],
      ['Claude 2', 'Claude Code · b@example.test'],
      ['Claude', 'Sign in first.'],
    ]);
  });

  it('keeps a saved runtime that no longer exists, greyed, so the box never claims a choice it does not show', () => {
    const choices = runtimeChoices(catalog(runtime('claude-opus')), undefined, 'gone-runtime');
    expect(choices[0]?.label).toBe('Machine default');
    expect(choices.at(-1)).toEqual({
      value: 'gone-runtime',
      label: 'gone-runtime',
      hint: 'No longer exists on this machine',
      disabled: true,
    });
  });
});

describe('permissions line', () => {
  it('reads skip when the file says none, and the mode when it names one', () => {
    expect(permissionModeOf('')).toBe('skip');
    expect(permissionModeOf('binary: claude\n')).toBe('skip');
    expect(permissionModeOf('permissionMode: auto\n')).toBe('auto');
    expect(permissionModeOf('permissionMode: skip\n')).toBe('skip');
    expect(permissionModeOf('permissionMode: yolo\n')).toBeUndefined();
    expect(permissionModeOf('- a list\n')).toBeUndefined();
  });
  it('says it is the machine’s choice', () => {
    expect(permissionWords('skip')).toBe('Ferrets act without asking (this machine’s choice).');
    expect(permissionWords('auto')).toContain('this machine’s choice');
  });
});

describe('worktrees', () => {
  const project = { id: '1aa862ca-0000-4000-8000-000000000000', name: 'Lantern' };
  it('names the project’s folder under the managed root', () => {
    expect(worktreeRootOf('/home/k/.ferretry-worktrees/', project)).toBe(
      '/home/k/.ferretry-worktrees/1aa862ca-0000-4000-8000-000000000000/',
    );
    expect(worktreeRootOf(undefined, project)).toBeUndefined();
  });
  it('counts what it found', () => {
    expect(strayWords(1)).toContain('Found 1 worktree Git lists');
    expect(strayWords(6)).toContain('Found 6 worktrees');
  });
});

describe('startFerretHref', () => {
  it('adds the runtime only when one is named', () => {
    expect(startFerretHref('ws', '/work/a b')).toBe('/d/ws/new?folder=%2Fwork%2Fa%20b');
    expect(startFerretHref('ws', '/work/a', '')).toBe('/d/ws/new?folder=%2Fwork%2Fa');
    expect(startFerretHref('ws', '/work/a', 'claude-opus')).toBe('/d/ws/new?folder=%2Fwork%2Fa&agent=claude-opus');
  });
});
