import { describe, expect, it } from 'bun:test';
import {
  bannerLine,
  defaultsSummary,
  githubSummary,
  nameVerdict,
  needsSetup,
  reposLine,
  SECTION_TITLES,
  SETTINGS_SECTIONS,
} from '../../../app/features/project-setup/settings-model.ts';

describe('settings model (B5-19 S11)', () => {
  it('names eight sections, top to bottom, each with a title', () => {
    expect(SETTINGS_SECTIONS).toEqual([
      'name',
      'repos',
      'github',
      'defaults',
      'browser',
      'merging',
      'copy',
      'archive',
      'remove',
    ]);
    for (const id of SETTINGS_SECTIONS) expect(SECTION_TITLES[id]).not.toBe('');
  });

  it('a name is saved trimmed, only when it differs, and never blank', () => {
    expect(nameVerdict('  Beta  ', 'alpha')).toEqual({ name: 'Beta', changed: true, problem: null });
    expect(nameVerdict('alpha', 'alpha')).toEqual({ name: 'alpha', changed: false, problem: null });
    expect(nameVerdict(' alpha ', 'alpha').changed).toBe(false);
    expect(nameVerdict('   ', 'alpha')).toEqual({ name: '', changed: true, problem: 'A project needs a name.' });
  });

  it('a folded section says one honest line about itself', () => {
    expect(reposLine(undefined)).toBe('No repos found yet');
    expect(reposLine(0)).toBe('No repos found yet');
    expect(reposLine(1)).toBe('1 repo');
    expect(reposLine(4)).toBe('4 repos');
    expect(githubSummary(undefined)).toBe('No account linked');
    expect(githubSummary(1)).toBe('1 account linked');
    expect(githubSummary(2)).toBe('2 accounts linked');
    // Unread is not "machine default": it claims neither.
    expect(defaultsSummary(undefined)).toBe('Runtime and worktrees');
    expect(defaultsSummary('')).toBe('Runtime: machine default');
    expect(defaultsSummary('claude-opus')).toBe('Runtime: claude-opus');
  });

  it('a project is unfinished until its file says when the setup was finished', () => {
    expect(needsSetup({})).toBe(true);
    expect(needsSetup({ setup: {} })).toBe(true);
    expect(needsSetup({ defaults: { runtime: 'x' } })).toBe(true);
    expect(needsSetup({ setup: { completedAt: '2026-12-12T10:00:00.000Z' as never } })).toBe(false);
    expect(bannerLine('nitroso')).toBe('Finish setting up nitroso');
  });
});
