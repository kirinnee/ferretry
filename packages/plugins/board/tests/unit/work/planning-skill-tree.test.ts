import { describe, expect, test } from 'bun:test';
import type { SharedTree, StateFileDef } from '@ferretry/kernel/contract';
import { PlanningSkillTree } from '../../../daemon/adapters/planning-skill-tree.ts';
import { PLANNING_SKILL_TEXT } from '../../../daemon/lib/work/planning-skill/text.ts';

const FILE = { name: 'planning-skill' } as unknown as StateFileDef;
const TREE = { shared: 'ferretry-planning' } as unknown as SharedTree;
const PATH = 'ferretry-planning/SKILL.md';

function fake(initial?: string | Uint8Array | 'throws') {
  const files = new Map<string, string | Uint8Array>();
  if (initial !== undefined && initial !== 'throws') files.set(PATH, initial);
  const writes: string[] = [];
  const shared: { state: StateFileDef; name: string }[] = [];
  return {
    writes,
    shared,
    files,
    state: {
      read: async (_file: StateFileDef, name?: string) => {
        if (initial === 'throws') throw new Error('unreadable');
        const value = files.get(name ?? '');
        return value === undefined ? { ok: false } : { ok: true, value };
      },
      write: async (_file: StateFileDef, value: unknown, name?: string) => {
        writes.push(name ?? '');
        files.set(name ?? '', value as string);
      },
    } as never,
    roots: {
      share: async (source: { state: StateFileDef; name: string }) => {
        shared.push(source);
        return TREE;
      },
    },
  };
}

describe('the planning skill folder in Board’s own state', () => {
  test('a missing file is written with the shipped text, then shared by name', async () => {
    const f = fake();
    const tree = await new PlanningSkillTree(f.state, f.roots, FILE).tree();
    expect(tree).toBe(TREE);
    expect(f.files.get(PATH)).toBe(PLANNING_SKILL_TEXT);
    expect(f.shared).toEqual([{ state: FILE, name: 'ferretry-planning' }]);
  });
  test('a current file is not written again', async () => {
    const f = fake(PLANNING_SKILL_TEXT);
    await new PlanningSkillTree(f.state, f.roots, FILE).tree();
    expect(f.writes).toEqual([]);
  });
  test('a current file held as bytes is current too', async () => {
    const f = fake(new TextEncoder().encode(PLANNING_SKILL_TEXT));
    await new PlanningSkillTree(f.state, f.roots, FILE).publish();
    expect(f.writes).toEqual([]);
  });
  test('last release’s text is replaced by this one', async () => {
    const f = fake('old text');
    await new PlanningSkillTree(f.state, f.roots, FILE).publish();
    expect(f.writes).toEqual([PATH]);
    expect(f.files.get(PATH)).toBe(PLANNING_SKILL_TEXT);
  });
  test('a read that fails is not hidden: the launch says so and starts without the skill', async () => {
    const f = fake('throws');
    await expect(new PlanningSkillTree(f.state, f.roots, FILE, 'text').tree()).rejects.toThrow('unreadable');
    expect(f.writes).toEqual([]);
  });
  test('a value that is neither text nor bytes counts as different', async () => {
    const f = fake();
    f.files.set(PATH, 5 as never);
    await new PlanningSkillTree(f.state, f.roots, FILE).publish();
    expect(f.files.get(PATH)).toBe(PLANNING_SKILL_TEXT);
  });
});
