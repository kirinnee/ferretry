import { describe, expect, it } from 'bun:test';
import {
  canAdd,
  ownedMatches,
  ownedVersion,
  removeLabel,
  rowChips,
  versionChip,
} from '../../../../app/features/registries/registry-row-model.ts';
import { installRecord, ownedRegistry } from '../support/registry-views.ts';

const PATH = '/home/k/.claude/skills/pdf-tools/SKILL.md';
const skillPath = { kind: 'skill', skill: PATH } as const;
const skillName = { kind: 'skill', skill: 'pdf-tools' } as const;
const mcp = (id: string) => ({ kind: 'mcp', mcp: id }) as const;
const mcpItem = { kind: 'mcp', name: 'github', source: { kind: 'mcp', id: 'srv-1', name: 'github' } };

describe('ownedMatches', () => {
  const registry = ownedRegistry();

  it('matches a skill by its exact SKILL.md path', () => {
    expect(ownedMatches([registry], skillPath).map(match => match.item.name)).toEqual(['pdf-tools']);
    expect(ownedMatches([registry], { kind: 'skill', skill: '/elsewhere/pdf-tools/SKILL.md' })).toEqual([]);
    expect(ownedMatches([registry], { kind: 'skill', skill: 'C:\\skills\\pdf-tools\\SKILL.md' })).toEqual([]);
  });

  it('matches a skill known only by name, by that name', () => {
    expect(ownedMatches([registry], skillName)).toHaveLength(1);
    expect(ownedMatches([registry], { kind: 'skill', skill: 'other' })).toEqual([]);
  });

  it('matches a server by its id and never mixes kinds', () => {
    const withMcp = ownedRegistry({}, mcpItem);
    expect(ownedMatches([withMcp], mcp('srv-1'))).toHaveLength(1);
    expect(ownedMatches([withMcp], mcp('srv-2'))).toEqual([]);
    expect(ownedMatches([registry], mcp('srv-1'))).toEqual([]);
    expect(ownedMatches([withMcp], skillPath)).toEqual([]);
  });

  it('does not count an item that was withdrawn', () => {
    const gone = ownedRegistry({}, { withdrawnAt: '2026-10-31T09:30:00.000Z' });
    expect(ownedMatches([gone], skillPath)).toEqual([]);
  });
});

describe('ownedVersion', () => {
  const one = ownedRegistry();

  it('reports the newest version any registry holds', () => {
    expect(ownedVersion([])).toBeNull();
    const bumped = ownedRegistry(
      { id: `cat_${'d'.repeat(22)}` },
      {
        versions: [
          { version: 7, digest: `sha256:${'ab'.repeat(32)}`, size: 1, publishedAt: '2026-10-31T09:00:00.000Z' },
        ],
      },
    );
    expect(ownedVersion(ownedMatches([one], skillPath))).toBe(2);
    expect(ownedVersion(ownedMatches([one, bumped], skillPath))).toBe(7);
    expect(ownedVersion(ownedMatches([bumped, one], skillPath))).toBe(7);
  });
});

describe('rowChips, canAdd, removeLabel', () => {
  it('shows the receipt removed in Settings as removed', () => {
    expect(rowChips([{ ...installRecord(), removed: true }], []).from?.text).toBe('Removed in Settings › Plugins');
  });
  it('writes v3 for a version', () => {
    expect(versionChip(3)).toBe('v3');
  });

  it('shows where an installed item came from and its pinned version, and no owned version', () => {
    const chips = rowChips([installRecord()], ownedMatches([ownedRegistry()], skillPath));
    expect(chips.version).toBeNull();
    expect(chips.from?.text).toMatch(/^from studio-box · v\d+$/);
    expect(chips.from?.title).toContain('From Team skills (studio-box), pinned to version');
  });

  it('shows the owned version for what a registry of this machine holds, and nothing otherwise', () => {
    expect(rowChips([], ownedMatches([ownedRegistry()], skillPath))).toEqual({ version: 'v2', from: null });
    expect(rowChips([], [])).toEqual({ version: null, from: null });
  });

  it('offers Add only where nothing was installed from someone', () => {
    expect(canAdd([])).toBe(true);
    expect(canAdd([installRecord()])).toBe(false);
  });

  it('names the registry on Uninstall only when several installs exist', () => {
    expect(removeLabel(installRecord(), false)).toBe('Uninstall');
    expect(removeLabel(installRecord(), true)).toBe('Uninstall (from Team skills)');
  });
});

it('leaves tool sources out of the skill and MCP row model', async () => {
  const { sharedItemFor } = await import('../../../../app/features/registries/registry-row-model.ts');
  const source = {
    kind: 'tool' as const,
    name: 'cloud',
    package: {
      source: {
        type: 'public' as const,
        url: 'https://example.invalid/tool',
        namespace: 'example/tool',
        revision: '1',
        signedByPerson: false as const,
      },
      pin: { digest: `sha256:${'0'.repeat(64)}`, size: 1, publishedAt: '2026-10-31T09:00:00.000Z' },
      license: 'MIT',
      parts: [{ id: 'tools', kind: 'tool', name: 'Cloud', payload: {} }],
    },
  };
  expect(ownedMatches([ownedRegistry()], source)).toEqual([]);
  expect(sharedItemFor([], source)).toBeUndefined();
});
