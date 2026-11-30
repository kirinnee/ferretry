/**
 * A repeat `runtime link claude` on a machine that is already set up, through the REAL setup service over a synthetic home
 * shaped like a lived-in one: a hand-made profile and runtime, an earlier import that took no skills, skills linked in the
 * home-manager layout, and a "synced" folder that holds no SKILL.md. Everything lives in the world's own temp folder.
 *
 * `--only skills`: the plan holds the skills and the skills layer on each profile in use, and nothing else, even when the host
 * holds a NEW setting; the fleet is applied by the REAL file provisioner, so the tree before and after is compared. The Gate's
 * audit log is not Runtimes' state and is not under this tree.
 *
 * Skills' own door is stood in for by a recording writer (the real one is proved in Skills' own tests, which keep the
 * copy-never-bind and refusal rules); what is proved here is what Runtimes decides and hands over.
 */
import { afterEach, expect, it } from 'bun:test';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fakeLoginChanges, fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { documentRevision as documentRevisionOf } from '../../../daemon/adapters/account-model-files.ts';
import { unavailableSharedHistory } from '../../../daemon/adapters/shared-history-unavailable.ts';
import { fleetHost } from '../../../daemon/host-assembly.ts';
import { fileFleetSetupDeps } from '../../../daemon/adapters/setup-files.ts';
import type { HostHarnessScan } from '../../../daemon/lib/account/import.ts';
import { mergeImport, mergeImportRecord, planImport } from '../../../daemon/lib/account/import-plan.ts';
import type { AccountModel } from '../../../daemon/lib/account/schema.ts';
import { unavailableCatalogDeps } from '../../../daemon/lib/service/assembly.ts';
import { FleetCatalogService } from '../../../daemon/lib/service/catalog-service.ts';
import { createFleetSetupSubsystem } from '../../../daemon/lib/service/setup-service.ts';
import type { FleetApplyPlan, FleetDocumentWrite } from '../../../daemon/lib/provisioning.ts';
import { configReading } from '../../unit/support/config-reading.ts';
import { cleanupWorlds, fleetWorld } from '../../unit/support/fleet-world.ts';
import { REAL_KITS } from '../../support/real-kits.ts';
import { kernelOver } from '../support/kernel-over.ts';

afterEach(cleanupWorlds);

const SKILLS = [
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
const SKILLS_LAYER = 'skills/claude-skills';
const SYNCED = 'Folder "synced" has no SKILL.md, so it is not a skill and was not imported.';

/** The home-manager layout: real folders (with a SKILL.md, a `.git` above them) that `~/.claude/skills/<name>` links to. */
async function lay(person: string): Promise<void> {
  const root = join(person, '.config/home-manager');
  await mkdir(join(root, '.git'), { recursive: true });
  await mkdir(join(person, '.claude/skills'), { recursive: true });
  for (const name of SKILLS) {
    await mkdir(join(root, 'skills', name), { recursive: true });
    await writeFile(join(root, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\nSynthetic ${name}.\n`);
    await symlink(join(root, 'skills', name), join(person, '.claude/skills', name));
  }
  // A setting the host holds that no earlier import took: an import without `--only skills` WOULD bring it in.
  await writeFile(join(person, '.claude/settings.json'), '{"includeCoAuthoredBy":false}\n');
  for (const inner of ['a', 'b']) {
    await mkdir(join(person, '.claude/skills/synced', inner), { recursive: true });
    await writeFile(join(person, '.claude/skills/synced', inner, 'SKILL.md'), `synthetic ${inner}\n`);
  }
}

/** The machine as an earlier import (which found no skills) and then the person left it. */
function lived(forgetProfile: boolean) {
  const host = {
    harness: 'claude',
    command: '/bin/claude',
    login: { state: 'signed-in' },
    instructions: { kind: 'text', source: '/h/CLAUDE.md', text: '# words\n', bytes: 8 },
    settings: { kind: 'absent', source: '/h/settings.json' },
    skills: [],
    missingCommands: [],
    problems: [],
  } as unknown as HostHarnessScan;
  const first = planImport([host], { kits: REAL_KITS, digest: text => String(Bun.hash(text)) });
  const imported = mergeImport(undefined, first);
  const login = Object.keys(imported.credentials)[0] as string;
  // Not parsed here: the built-in model set and settings the profile names are added when the daemon reads it.
  const model = {
    ...imported,
    profiles: {
      ...imported.profiles,
      'ferretry-claude': {
        layers: ['modelSets/ferretry-claude', 'instructions/ferretry-work-alone', 'settings/ferretry-claude-comfort'],
      },
    },
    runtimes: { ...imported.runtimes, 'claude-you': { credential: login, profile: 'ferretry-claude' } },
  } as unknown as AccountModel;
  const record = mergeImportRecord(first);
  return { model, record: JSON.stringify(forgetProfile ? { ...record, profiles: undefined } : record) };
}

async function files(directory: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const walk = async (path: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
      const at = join(path, entry.name);
      if (entry.isDirectory()) await walk(at);
      else if (entry.isSymbolicLink()) found[at] = 'link';
      else found[at] = await readFile(at, 'utf8');
    }
  };
  await walk(directory);
  return found;
}

const profilesOf = (documents: readonly FleetDocumentWrite[]): Record<string, { layers: string[] }> =>
  JSON.parse(documents.find(document => document.path.endsWith('/model.yaml'))?.content ?? '{}').profiles ?? {};

for (const forgetProfile of [false, true]) {
  it(`a repeat link hands the skills over and adds the skills layer to each profile in use, nothing else (${forgetProfile ? 'record names no profile' : 'record names its profile'})`, async () => {
    const world = await fleetWorld();
    await lay(world.person);
    const { model, record } = lived(forgetProfile);
    const { host } = fleetHost(kernelOver(world).kernel);
    const logins = fakeLogins([]);
    const applied: FleetDocumentWrite[][] = [];
    const real = world.provisioner({ sharedHistory: unavailableSharedHistory });
    const handed: { file: string; text: string; files: readonly { path: string }[] }[] = [];
    let current: AccountModel = model;
    let recordText: string = record;
    let revision = 1;
    const catalog = {
      ...unavailableCatalogDeps(() => 1_000, logins, fakeLoginChanges()),
      kits: () => REAL_KITS,
      layout: {
        stateHome: world.home,
        userHome: world.person,
        fleetDirectory: world.fleet,
        binDirectory: join(world.fleet, 'bin'),
        homesDirectory: join(world.fleet, 'homes'),
        assetsDirectory: join(world.fleet, 'assets'),
        manifestPath: join(world.fleet, 'manifest.json'),
        defaultHomeDirectories: [join(world.person, '.claude'), join(world.person, '.codex')],
      },
      document: async () => configReading(current, `rev-${String(revision)}`),
      readAsset: async (path: string) => (path.endsWith('setup/import.json') ? recordText : undefined),
      documentRevision: async (path: string) => await documentRevisionOf(host.files, path),
      // The ids the first publish kept, as the daemon reads them back: a re-materialise keeps every runtime's home.
      ids: async () => await readFile(join(world.fleet, 'ids.json'), 'utf8').then(JSON.parse, () => undefined),
      locate: (name: string) => (name === 'claude' ? '/bin/claude' : undefined),
      machineName: () => 'synthetic machine',
      claudeStatusline: () => "'fy' statusline",
      provisioner: {
        preview: async () => {
          throw new Error('not used');
        },
        // The configuration documents are only recorded (they live where the kernel's config port writes them); the fleet's
        // own documents and its manifest are written for real, so the tree can be compared.
        apply: async (plan: FleetApplyPlan, documents: readonly FleetDocumentWrite[] = []) => {
          applied.push([...documents]);
          return await real.apply(
            plan,
            documents.filter(document => world.disk.contains(document.path)),
          );
        },
      },
    };
    const ownerConfig = join(world.home, 'config/skills');
    const deps = fileFleetSetupDeps({
      host,
      catalog,
      logins,
      tools: {} as never,
      daemonId: () => 'synthetic-daemon',
      secrets: { list: async () => [], put: async () => undefined },
    });
    const setup = createFleetSetupSubsystem({
      ...deps,
      components: {
        put: async write => {
          handed.push({ file: write.file, text: write.text, files: write.files ?? [] });
          await mkdir(ownerConfig, { recursive: true });
          await writeFile(join(ownerConfig, write.file.replace(/^skills\//u, '')), write.text);
          // What the daemon reads back after the owner wrote: the item is now in effect.
          current = {
            ...current,
            components: {
              ...current.components,
              skills: { ...current.components.skills, [write.name]: JSON.parse(write.text) },
            },
          } as AccountModel;
          return { outcome: 'written', created: [], etags: { [write.name]: 'e1' } };
        },
      },
    });
    const change = { kind: 'setup.import' as const, include: ['claude-code' as const], only: 'skills' as const };
    const snapshot = async () => await files(world.parent);
    const changedBetween = (was: Record<string, string>, now: Record<string, string>): string[] =>
      [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(path => was[path] !== now[path]).toSorted();
    const at = (path: string): string => join(world.parent, path);
    // Seed the published fleet and the record as the lived-in machine holds them, so "unchanged" is a real comparison.
    await mkdir(join(world.fleet, 'setup'), { recursive: true });
    await writeFile(join(world.fleet, 'setup/import.json'), record);
    // The fleet as the machine has published it, from the files it holds now.
    expect(await new FleetCatalogService(catalog as never).publishFromFiles()).toBe('applied');
    applied.length = 0;
    await mkdir(join(world.fleet, 'seed'), { recursive: true });
    await writeFile(join(world.fleet, 'seed/keep.txt'), 'untouched');

    // The scan names what an import would take, and says why the sync folder is not a skill.
    const scan = (await deps.scan())[0];
    expect(scan?.skills.map(skill => skill.item)).toEqual(SKILLS);
    expect(scan?.problems).toEqual([SYNCED]);

    // Without the flag this same link WOULD take the new host setting (and make the runtimes and logins the old way).
    expect(await setup.executors.setup.describe({ ...change, only: undefined })).toMatch(/settings/u);

    // Dry run: the words name the skills and each profile's addition; the tree is exactly as it was.
    const before = await snapshot();
    const description = await setup.executors.setup.describe(change);
    expect(description).toContain(`Skills claude-skills: ${SKILLS.join(', ')}.`);
    expect(description).toContain(`Profile ferretry-claude gains ${SKILLS_LAYER}.`);
    expect(description).not.toContain('claude-default-2');
    expect(description).not.toMatch(/Runtimes:/u);
    // What the host holds beyond the skills is told, not imported.
    expect(description).toMatch(/Not imported \(--only skills\): [^.]*settings\//u);
    expect(description).toContain('Adds 1 part of your setup.');
    expect(await snapshot()).toEqual(before);
    expect(applied).toEqual([]);
    expect(handed).toEqual([]);

    // Apply: the skills go to Skills' door as the first import would hand them (named, with every file), and only the skills
    // layer is added, to each profile a runtime of the harness uses; no runtime, no login.
    await setup.executors.setup.execute(change);
    expect(handed.map(write => write.file)).toEqual(['skills/claude-skills.yaml']);
    expect(JSON.parse(handed[0]?.text ?? '{}').items).toEqual(SKILLS);
    expect(handed[0]?.files.map(file => file.path).toSorted()).toEqual(SKILLS.map(name => `${name}/SKILL.md`));
    const afterFirst = await snapshot();
    // ONLY the owner's skills store, the import record (its skills entry) and the skills layer lines changed: the published
    // fleet manifest, the host's files and every other file are byte-identical.
    expect(changedBetween(before, afterFirst)).toEqual(
      [at('fy-home/config/skills/claude-skills.yaml'), at('fy-home/fleet/setup/import.json')].toSorted(),
    );
    expect(afterFirst[at('fy-home/fleet/manifest.json')]).toBe(before[at('fy-home/fleet/manifest.json')]);
    expect((applied[0] ?? []).filter(item => world.disk.contains(item.path)).map(item => item.path)).toEqual([
      at('fy-home/fleet/setup/import.json'),
    ]);
    const written = applied[0] ?? [];
    const profiles = profilesOf(written);
    const usedBy = new Set(Object.values(model.runtimes).map(runtime => runtime.profile));
    expect([...usedBy].toSorted()).toEqual(['claude-default', 'ferretry-claude']);
    for (const name of usedBy) {
      const layers = profiles[name]?.layers ?? [];
      const was: readonly string[] = model.profiles[name]?.layers ?? [];
      expect(layers.filter(layer => !was.includes(layer))).toEqual([SKILLS_LAYER]);
      expect(was.every(layer => layers.includes(layer))).toBe(true);
    }
    const document = JSON.parse(written.find(item => item.path.endsWith('/model.yaml'))?.content ?? '{}');
    expect(Object.keys(document.runtimes)).toEqual(Object.keys(model.runtimes));
    expect(document.credentials).toEqual(model.credentials);
    expect(Object.keys(document.profiles).toSorted()).toEqual(Object.keys(model.profiles).toSorted());

    // The same thing again adds nothing, and says so.
    // Held as the daemon would read it back: what the first run wrote, with the item the owner now holds.
    current = {
      ...JSON.parse(written.find(item => item.path.endsWith('/model.yaml'))?.content ?? '{}'),
      components: { ...model.components, skills: { 'claude-skills': { items: SKILLS, harness: 'claude' } } },
    } as AccountModel;
    recordText = written.find(item => item.path.endsWith('setup/import.json'))?.content ?? recordText;
    revision += 1;
    const handedBefore = handed.length;
    await expect(setup.executors.setup.describe(change)).rejects.toThrow(/Nothing new to import/u);
    expect(handed).toHaveLength(handedBefore);
    await expect(setup.executors.setup.execute(change)).rejects.toThrow(/Nothing new to import/u);
    expect(handed).toHaveLength(handedBefore);
    expect(await snapshot()).toEqual(afterFirst);
  }, 60_000);
}
