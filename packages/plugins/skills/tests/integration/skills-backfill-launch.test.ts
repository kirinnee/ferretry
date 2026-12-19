/**
 * What a repeat `runtime link` hands to Skills (eleven skills as one item, the way the first import hands them) lands in
 * Skills' own installed store as COPIES, and a launch whose profile selects the item puts all eleven into the ferret's home.
 * Real state, real roots, a real disk; every name is synthetic.
 */
import { afterEach, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { materializeSkills } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { ensureInternalRootBases, rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { SKILLS_INSTALLED_STATE } from '../../contract/index.ts';
import { skillsImportPut } from '../../daemon/features/host-import/index.ts';
import { skillParts } from '../../daemon/lib/launch-parts.ts';
import { SkillStore } from '../../daemon/lib/skill-store.ts';
import manifest from '../../manifest.ts';

const F1 = 'f1' as FerretId;
const NAMES = [
  'brief',
  'checklist',
  'deploy-notes',
  'diagram',
  'faq',
  'glossary',
  'handoff',
  'journal',
  'outline',
  'recap',
  'triage',
];
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-skills-backfill-`));
  parents.push(parent);
  const home = `${parent}/home`;
  await mkdir(`${home}/state/skills`, { recursive: true, mode: 0o700 });
  const port = state.createStatePort({
    home,
    pluginId: 'skills',
    files: [SKILLS_INSTALLED_STATE],
    fs: state.createNodeHostFs(),
  });
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: 'claude-code' }, ['agent-homes']);
  const skillsRoots = rootsPortFor(fs, { home, plugin: 'skills', worktrees: `${home}-w` }, [], () => undefined, {
    shareTrees: manifest.permissions?.shareTrees === true,
    stateFiles: manifest.data?.state ?? [],
    onStop: () => {},
  });
  const claude = rootsPortFor(
    fs,
    { home, plugin: 'claude-code', worktrees: `${home}-w` },
    ['agent-homes'],
    () => undefined,
  );
  const homes = claude.root('agent-homes');
  const at = homes.resolve(F1);
  if (!at.ok) throw new Error(at.error);
  await homes.ensurePrivateDirectory(at.value);
  const store = new SkillStore(port, { share: async source => await skillsRoots.share(source) });
  const items = new Set<string>();
  const put = skillsImportPut({
    has: name => items.has(name),
    etag: async name => (items.has(name) ? 'e1' : 'absent'),
    create: async name => {
      items.add(name);
      return { kind: 'written', etag: 'e1' };
    },
    replace: async () => ({ kind: 'written', etag: 'e1' }),
    store,
  });
  return {
    put,
    store,
    items,
    installed: `${home}/state/skills/installed`,
    ferretHome: claude.root('agent-homes', { ferret: F1, subfolder: F1 }),
    ferretDisk: `${home}/state/claude-code/agent-homes/${F1}`,
  };
}

const handed = NAMES.map(name => ({
  path: `${name}/SKILL.md`,
  content: `---\nname: ${name}\n---\nSynthetic ${name}.\n`,
}));
const document = `${JSON.stringify({ items: NAMES, harness: 'claude' }, null, 2)}\n`;

test('eleven handed skills are installed as copies, and a launch that selects the item links all eleven into the home', async () => {
  const w = await world();

  const answer = await w.put('claude-skills', document, handed);

  expect(answer).toMatchObject({ ok: true, created: NAMES });
  for (const name of NAMES) {
    expect(await w.store.holds(name)).toBe(true);
    // A copy, never a link to wherever the host kept it.
    expect((await lstat(join(w.installed, name))).isDirectory()).toBe(true);
  }
  const parts = await skillParts(
    new Map([['claude-skills', { items: NAMES, harness: 'claude-code' }]]),
    'claude-code',
    name => w.store.tree(name),
    new Set(['claude-skills']),
  );
  expect(parts.map(part => part.kind === 'skill' && part.name)).toEqual(NAMES);
  const made = await materializeSkills(w.ferretHome, parts, []);
  expect(made.linked).toEqual(NAMES);
  expect((await readdir(join(w.ferretDisk, 'skills'))).toSorted()).toEqual(NAMES);
});

test('a profile that does not select the item gets none of them, and handing the item over again changes nothing', async () => {
  const w = await world();
  await w.put('claude-skills', document, handed);

  const again = await w.put('claude-skills', document, handed);

  expect(again).toMatchObject({ ok: false });
  const none = await skillParts(
    new Map([['claude-skills', { items: NAMES, harness: 'claude-code' }]]),
    'claude-code',
    name => w.store.tree(name),
    new Set(),
  );
  expect(none).toEqual([]);
  expect((await materializeSkills(w.ferretHome, none, [])).linked).toEqual([]);
});
