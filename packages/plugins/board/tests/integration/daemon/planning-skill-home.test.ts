/**
 * The planning skill reaches a ferret's home: real state, real roots, a real disk. A launch of either harness gets
 * `skills/ferretry-planning/SKILL.md` holding the shipped text, and a launch of an unrecorded harness gets nothing.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { materializeSkills, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { nodeFs } from '../../../../../core/kernel/host/adapters/node-fs.ts';
import { ensureInternalRootBases, rootsPortFor } from '../../../../../core/kernel/host/roots.ts';
import { PlanningSkillTree } from '../../../daemon/adapters/planning-skill-tree.ts';
import { planningLaunchSource } from '../../../daemon/lib/work/planning-skill/parts.ts';
import { PLANNING_SKILL_TEXT } from '../../../daemon/lib/work/planning-skill/text.ts';
import manifest from '../../../manifest.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world(harnessPlugin: string, ferret: FerretId) {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-planning-skill-`));
  parents.push(parent);
  const home = `${parent}/home`;
  await mkdir(`${home}/state/board`, { recursive: true, mode: 0o700 });
  const file = manifest.data.state.find(entry => entry.name === 'planning-skill');
  if (file === undefined) throw new Error('Board declares no planning-skill state');
  const port = state.createStatePort({ home, pluginId: 'board', files: [file], fs: state.createNodeHostFs() });
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: harnessPlugin }, ['agent-homes']);
  const board = rootsPortFor(fs, { home, plugin: 'board', worktrees: `${home}-w` }, [], () => undefined, {
    shareTrees: manifest.permissions?.shareTrees === true,
    stateFiles: manifest.data.state,
    onStop: () => {},
  });
  const harness = rootsPortFor(
    fs,
    { home, plugin: harnessPlugin, worktrees: `${home}-w` },
    ['agent-homes'],
    () => undefined,
  );
  const homes = harness.root('agent-homes');
  const at = homes.resolve(ferret);
  if (!at.ok) throw new Error(at.error);
  await homes.ensurePrivateDirectory(at.value);
  const tree = new PlanningSkillTree(port, board, file);
  return {
    source: planningLaunchSource({ tree: async () => await tree.tree(), warn: () => undefined }),
    ferretHome: harness.root('agent-homes', { ferret, subfolder: ferret }),
    skill: join(home, 'state', harnessPlugin, 'agent-homes', ferret, 'skills', 'ferretry-planning', 'SKILL.md'),
  };
}

const specOf = (ferret: FerretId, harness: string) =>
  ({ ferret, harness }) as unknown as Omit<LaunchSpec, 'parts' | 'credential' | 'credentialFiles'>;

for (const [harness, plugin] of [
  ['claude-code', 'claude-code'],
  ['codex', 'codex'],
] as const) {
  test(`a ${harness} launch holds skills/ferretry-planning/SKILL.md with the shipped text, and the instruction line`, async () => {
    const ferret = 'f1' as FerretId;
    const w = await world(plugin, ferret);

    const parts = await w.source.parts(specOf(ferret, harness));
    const made = await materializeSkills(w.ferretHome, parts, []);

    expect(parts.map(part => part.kind)).toEqual(['skill', 'instruction']);
    expect(made.linked.concat(made.copied)).toEqual(['ferretry-planning']);
    expect(await readFile(w.skill, 'utf8')).toBe(PLANNING_SKILL_TEXT);

    // The next launch finds the stored text current and hands the same folder over again.
    const again = await materializeSkills(w.ferretHome, await w.source.parts(specOf(ferret, harness)), []);
    expect(again.linked.concat(again.copied)).toEqual(['ferretry-planning']);
    expect(await readFile(w.skill, 'utf8')).toBe(PLANNING_SKILL_TEXT);
  });
}

test('an unrecorded harness gets no part and nothing is written for it', async () => {
  const ferret = 'f2' as FerretId;
  const w = await world('claude-code', ferret);

  expect(await w.source.parts(specOf(ferret, 'unknown-harness'))).toEqual([]);
});
