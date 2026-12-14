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
      // The shared display rule names a machine-made runtime the way every other picker does.
      'Machine default (Claude · signed in on this machine)',
      'Claude · signed in on this machine',
      'dsh-deepseek',
      'codex-default',
    ]);
    expect(choices.map(choice => choice.value)).toEqual(['', 'claude-opus', 'dsh-deepseek', 'codex-default']);
    expect(choices.filter(choice => choice.disabled === true).map(choice => choice.hint)).toEqual([
      'Not installed',
      'Switched off for now',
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
  const project = { id: '1aa862ca-0000-4000-8000-000000000000', name: 'Nitroso' };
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
