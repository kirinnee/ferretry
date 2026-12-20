import { describe, expect, it } from 'bun:test';
import type { SkillEntry } from '../../../../app/lib/machine-skills.ts';
import { publishableSkills } from '../../../../app/features/registries/publish-skills-model.ts';
import { ownedRegistry } from '../support/registry-views.ts';

const entry = (overrides: Partial<SkillEntry> & Pick<SkillEntry, 'name'>): SkillEntry => ({
  description: `What ${overrides.name} does`,
  harness: 'claude',
  scope: 'user',
  path: `/home/k/.claude/skills/${overrides.name}/SKILL.md`,
  runtimes: ['claude-work'],
  ...overrides,
});

describe('publishableSkills', () => {
  const registry = ownedRegistry();

  it('lists each SKILL.md once, sorted by name, saying where it lives and whether this registry holds it', () => {
    const rows = publishableSkills(
      [
        entry({ name: 'zeta' }),
        entry({ name: 'pdf-tools' }),
        entry({ name: 'pdf-tools', runtimes: ['claude-other'] }),
        entry({
          name: 'lint',
          scope: 'project',
          path: '/work/app/.claude/skills/lint/SKILL.md',
          project: { name: 'app', root: '/work/app' },
        }),
        entry({ name: 'babysit', scope: 'ferretry' }),
        entry({ name: 'alone', runtimes: [] }),
      ],
      registry,
      '',
    );
    expect(rows.map(row => [row.name, row.where, row.held])).toEqual([
      ['alone', 'this machine', null],
      ['babysit', 'Ferretry', null],
      ['lint', 'project app', null],
      ['pdf-tools', 'account claude-work', 'In this registry · v2'],
      ['zeta', 'account claude-work', null],
    ]);
  });

  it('says a project without naming one when the entry names no root, and orders same names by path', () => {
    const rows = publishableSkills(
      [
        entry({ name: 'dup', path: '/b/SKILL.md' }),
        entry({ name: 'dup', path: '/a/SKILL.md' }),
        entry({ name: 'loose', scope: 'project', path: '/work/loose/SKILL.md' }),
      ],
      registry,
      '',
    );
    expect(rows.map(row => row.path)).toEqual(['/a/SKILL.md', '/b/SKILL.md', '/work/loose/SKILL.md']);
    expect(rows.at(-1)?.where).toBe('a project');
  });

  it('searches the name, the description and where it lives', () => {
    const entries = [entry({ name: 'pdf-tools' }), entry({ name: 'lint', scope: 'ferretry' })];
    expect(publishableSkills(entries, registry, 'PDF').map(row => row.name)).toEqual(['pdf-tools']);
    expect(publishableSkills(entries, registry, 'what lint').map(row => row.name)).toEqual(['lint']);
    expect(publishableSkills(entries, registry, 'ferretry').map(row => row.name)).toEqual(['lint']);
    expect(publishableSkills(entries, registry, 'nothing like it')).toEqual([]);
  });
});
