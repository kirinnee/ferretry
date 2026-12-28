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
import { afterAll, expect, it } from 'bun:test';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Log } from '@ferretry/kernel/contract';
import { settled } from '@ferretry/kernel/testing';
import { fakeLoginChanges, fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { createConfigFiles } from '../../../../../core/kernel/host/config/service.ts';
import { createNodeHostFs } from '../../../../../core/kernel/host/state/host-fs.ts';
import {
  INSTRUCTION_ITEMS,
  MODEL_SET_ITEMS,
  PROFILE_ITEMS,
  ProfileSkillsSource,
  RUNTIME_ITEMS,
  RUNTIMES_CONFIG,
} from '../../../contract/index.ts';
import {
  configThenFleet,
  documentRevision as documentRevisionOf,
  readConfigAccountDocument,
} from '../../../daemon/adapters/account-model-files.ts';
import { writeAllConfigWriter } from '../../../daemon/adapters/config-write-all.ts';
import { runtimesConfigFiles } from '../../../daemon/adapters/runtimes-config-files.ts';
import { unavailableSharedHistory } from '../../../daemon/adapters/shared-history-unavailable.ts';
import { fleetHost } from '../../../daemon/host-assembly.ts';
import { fileFleetSetupDeps } from '../../../daemon/adapters/setup-files.ts';
import type { HostHarnessScan } from '../../../daemon/lib/account/import.ts';
import { mergeImportRecord, planImport } from '../../../daemon/lib/account/import-plan.ts';
import { unavailableCatalogDeps } from '../../../daemon/lib/service/assembly.ts';
import { FleetCatalogService } from '../../../daemon/lib/service/catalog-service.ts';
import { createFleetSetupSubsystem } from '../../../daemon/lib/service/setup-service.ts';
import type { FleetApplyPlan, FleetDocumentWrite } from '../../../daemon/lib/provisioning.ts';
import { cleanupWorlds, type FleetWorld, fleetWorld } from '../../unit/support/fleet-world.ts';
import { KIT_OWNERS, REAL_KITS } from '../../support/real-kits.ts';
import { memoryPins } from '../../support/starters.ts';
import { kernelOver } from '../support/kernel-over.ts';

// After ALL: the three variants run side by side, each in its own world, so a per-test cleanup would remove a neighbour's.
afterAll(cleanupWorlds);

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
const TAMPERED = '{"includeCoAuthoredBy":false,"tampered":true}\n';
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

/** The record an earlier import (which found no skills) left, in the shape `variant` names. */
function recordOf(variant: 'named' | 'forgotten'): string {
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
  const first = mergeImportRecord(planImport([host], { kits: REAL_KITS, digest: text => String(Bun.hash(text)) }));
  if (variant === 'named') return JSON.stringify(first);
  // A forgotten record names no profile.
  return JSON.stringify({ ...first, profiles: undefined });
}

const ITEM = (text: string): string => `${text}\n`;
/** The hand-built machine, as the files that hold it: two profiles (one made by hand), two runtimes, one login. */
const FILES: Readonly<Record<string, string>> = {
  'model-sets/ferretry-claude.yaml': ITEM('models:\n  - claude-opus-5-5\ndefault: claude-opus-5-5'),
  'model-sets/claude-models.yaml': ITEM('models:\n  - claude-opus-5-5\ndefault: claude-opus-5-5'),
  'profiles/ferretry-claude.yaml': ITEM(
    'contents:\n  - modelSets/ferretry-claude\n  - instructions/ferretry-work-alone',
  ),
  'profiles/claude-default.yaml': ITEM('contents:\n  - modelSets/claude-models\n  - instructions/claude-instructions'),
  'runtimes/claude-you.yaml': ITEM('login: claude-you\nprofile: ferretry-claude'),
  'runtimes/claude-default.yaml': ITEM('login: claude-you\nprofile: claude-default'),
};

const silentLog: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLog,
};
const EMPTY_SOURCE = { list: async () => [], read: async () => undefined };

/**
 * Runtimes' configuration over the kernel's REAL configuration service on the world's own disk: the files above are read,
 * the model in effect is assembled from them, and every write goes through the real all-or-none writer, so a change's
 * configuration is what lands in `<fy-home>/config` and the kernel's own bookkeeping, and nothing is filtered out.
 */
async function realConfig(world: FleetWorld, skills: { current: Record<string, unknown> }) {
  const configDirectory = join(world.home, 'config');
  for (const [relative, text] of Object.entries(FILES)) {
    await mkdir(dirname(join(configDirectory, relative)), { recursive: true });
    await writeFile(join(configDirectory, relative), text);
  }
  const defs = [RUNTIMES_CONFIG, RUNTIME_ITEMS, PROFILE_ITEMS, MODEL_SET_ITEMS, INSTRUCTION_ITEMS];
  const kernel = createConfigFiles({
    home: world.home,
    fs: createNodeHostFs(),
    clock: { nowMs: () => 1_000_000, after: () => () => undefined, every: () => () => undefined } as never,
    log: silentLog,
    binary: 'fy',
    defs: defs.map(def => ({ plugin: 'runtimes', def: def as never })),
    // The caller of these writes is the owner; a change that loosens is still held, as from a device with no passkey proof.
    judge: input => input.agentCall === true,
  });
  await kernel.reload();
  // Files found on the disk with no accepted record wait for the owner: these are the owner's own.
  for (const held of kernel.held()) await kernel.confirm(held.id);
  // A new instructions file is a loosening, held until the owner confirms it: written the way the app writes it.
  await kernel.write('runtimes', INSTRUCTION_ITEMS as never, 'claude-instructions', 'text: words\n', {
    confirmedLoosening: true,
  });
  const evaluator = runtimesConfigFiles({
    pins: memoryPins(),
    config: kernel.port('runtimes'),
    logins: fakeLogins([sampleLogin('claude-you', { store: 'host' })]),
    components: hook => {
      if (hook === ProfileSkillsSource) {
        return { list: async () => Object.keys(skills.current), read: async name => skills.current[name] as never };
      }
      const owner = KIT_OWNERS(hook);
      return owner === 'unavailable' ? EMPTY_SOURCE : owner;
    },
    within: work => work,
  });
  return { configDirectory, evaluator, writer: writeAllConfigWriter(kernel.port('runtimes'), configDirectory) };
}

for (const variant of ['named', 'forgotten'] as const) {
  it.concurrent(`a repeat link hands the skills over and adds the skills layer to each profile in use, nothing else (record: ${variant})`, async () => {
    const world = await fleetWorld();
    await lay(world.person);
    const record = recordOf(variant);
    const { host } = fleetHost(kernelOver(world).kernel);
    const logins = fakeLogins([sampleLogin('claude-you', { store: 'host' })]);
    const owned: { current: Record<string, unknown> } = { current: {} };
    const { configDirectory, evaluator, writer } = await realConfig(world, owned);
    const real = world.provisioner({ sharedHistory: unavailableSharedHistory });
    const handed: { file: string; text: string; files: readonly { path: string }[] }[] = [];
    const applied: FleetDocumentWrite[][] = [];
    const configWrites: FleetDocumentWrite[][] = [];
    // Every configuration document the real writer is handed, recorded on the way (nothing is dropped).
    const recordingWriter = {
      write: async (documents: readonly FleetDocumentWrite[]) => {
        configWrites.push([...documents]);
        await writer.write(documents);
      },
    };
    const catalog = {
      ...unavailableCatalogDeps(() => 1_000, logins, fakeLoginChanges()),
      configWriter: recordingWriter,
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
      document: async () => await readConfigAccountDocument(evaluator, { configDirectory }, true),
      readAsset: async (path: string) =>
        path.endsWith('setup/import.json') ? await readFile(join(world.fleet, 'setup/import.json'), 'utf8') : undefined,
      documentRevision: async (path: string) => await documentRevisionOf(host.files, path),
      // The ids the first publish kept, as the daemon reads them back: a re-materialise keeps every runtime's home.
      ids: async () => await readFile(join(world.fleet, 'ids.json'), 'utf8').then(JSON.parse, () => undefined),
      locate: (name: string) => (name === 'claude' ? '/bin/claude' : undefined),
      machineName: () => 'synthetic machine',
      claudeStatusline: () => "'fy' statusline",
      // What production composes: the configuration documents through the real writer first, then the fleet by the real
      // provisioner. The documents are only RECORDED on the way (nothing is dropped).
      provisioner: configThenFleet(
        {
          preview: async () => {
            throw new Error('not used');
          },
          apply: async (plan: FleetApplyPlan, documents: readonly FleetDocumentWrite[] = []) => {
            applied.push([...documents]);
            return await real.apply(plan, documents);
          },
        },
        recordingWriter,
        evaluator,
        configDirectory,
        world.disk,
      ),
    };
    const deps = fileFleetSetupDeps({
      host,
      catalog,
      logins,
      tools: {} as never,
      daemonId: () => 'synthetic-daemon',
      secrets: { list: async () => [], put: async () => undefined },
    });
    const ownerConfig = join(world.home, 'config/skills');
    const setup = createFleetSetupSubsystem({
      ...deps,
      components: {
        put: async write => {
          handed.push({ file: write.file, text: write.text, files: write.files ?? [] });
          await mkdir(ownerConfig, { recursive: true });
          await writeFile(join(ownerConfig, write.file.replace(/^skills\//u, '')), write.text);
          // What Skills answers once its file is in effect: the item is now there.
          owned.current[write.name] = JSON.parse(write.text);
          return { outcome: 'written', created: [], etags: { [write.name]: 'e1' } };
        },
      },
    });
    const change = { kind: 'setup.import' as const, include: ['claude-code' as const], only: 'skills' as const };
    const snapshot = async () => await files(world.parent);
    const changedBetween = (was: Record<string, string>, now: Record<string, string>): string[] =>
      [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(path => was[path] !== now[path]).toSorted();
    const at = (path: string): string => join(world.parent, path);
    // Seed the record as the lived-in machine holds it, then publish the fleet from the files it has now, so "unchanged"
    // is a real comparison.
    await mkdir(join(world.fleet, 'setup'), { recursive: true });
    await writeFile(join(world.fleet, 'setup/import.json'), record);
    expect(await new FleetCatalogService(catalog as never).publishFromFiles()).toBe('applied');
    applied.length = 0;
    configWrites.length = 0;
    // A runtime home's published settings that no longer say what its profile would: a skills-only link must leave them alone.
    const tampered = Object.keys(await files(join(world.fleet, 'homes'))).filter(path =>
      path.endsWith('/settings.json'),
    );
    expect(tampered.length).toBeGreaterThan(0);
    for (const path of tampered) await writeFile(path, TAMPERED);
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
    expect(description).toContain(`Profile claude-default gains ${SKILLS_LAYER}.`);
    expect(description).not.toContain('claude-default-2');
    expect(description).not.toMatch(/Runtimes:/u);
    // What the host holds beyond the skills is told, not imported.
    expect(description).toMatch(/Not imported \(--only skills\): [^.]*settings\//u);
    expect(description).toContain('Adds 1 part of your setup.');
    expect(await snapshot()).toEqual(before);
    expect(applied).toEqual([]);
    expect(handed).toEqual([]);

    // Apply: the skills go to Skills' door as the first import would hand them (named, with every file).
    await setup.executors.setup.execute(change);
    expect(handed.map(write => write.file)).toEqual(['skills/claude-skills.yaml']);
    expect(JSON.parse(handed[0]?.text ?? '{}').items).toEqual(SKILLS);
    expect(handed[0]?.files.map(file => file.path).toSorted()).toEqual(SKILLS.map(name => `${name}/SKILL.md`));
    const afterFirst = await snapshot();
    // The WRITE SET, the whole of it, as the tree shows it: Skills' own store and config, the skills layer in each profile in
    // use, the import record, and the kernel's last-good snapshot of each configuration file written (two profiles, one for
    // Skills' own file). Everything else, the fleet manifest included, is byte-identical.
    const changed = changedBetween(before, afterFirst).map(path => path.slice(world.parent.length + 1));
    expect(changed.filter(path => !path.startsWith('fy-home/state/kernel/accepted-config/'))).toEqual(
      [
        'fy-home/config/profiles/claude-default.yaml',
        'fy-home/config/profiles/ferretry-claude.yaml',
        'fy-home/config/skills/claude-skills.yaml',
        'fy-home/fleet/setup/import.json',
      ].toSorted(),
    );
    expect(changed.filter(path => path.startsWith('fy-home/state/kernel/accepted-config/'))).toEqual(
      [
        'fy-home/state/kernel/accepted-config/profiles%2Fclaude-default.yaml.json',
        'fy-home/state/kernel/accepted-config/profiles%2Fferretry-claude.yaml.json',
      ].toSorted(),
    );
    expect(afterFirst[at('fy-home/fleet/manifest.json')]).toBe(before[at('fy-home/fleet/manifest.json')]);
    // What the real writer was handed: the two profile files and nothing else.
    expect(configWrites).toHaveLength(1);
    expect((configWrites[0] ?? []).map(item => item.path.slice(world.home.length + 1)).toSorted()).toEqual([
      'config/profiles/claude-default.yaml',
      'config/profiles/ferretry-claude.yaml',
    ]);
    // No fleet plan at all: the record is replaced on its own (its bytes changed), and nothing is materialised.
    expect(applied).toEqual([]);
    for (const path of tampered) expect(afterFirst[path]).toBe(TAMPERED);
    for (const name of ['claude-default', 'ferretry-claude']) {
      const contents = (
        Bun.YAML.parse(afterFirst[at(`fy-home/config/profiles/${name}.yaml`)] ?? '') as { contents: string[] }
      ).contents;
      const was = (Bun.YAML.parse(FILES[`profiles/${name}.yaml`] ?? '') as { contents: string[] }).contents;
      expect(contents.filter(layer => !was.includes(layer))).toEqual([SKILLS_LAYER]);
      expect(was.every(layer => contents.includes(layer))).toBe(true);
    }
    // No runtime, no login, no profile of its own; the record keeps the shape it had and gains the skills entry.
    expect(
      Object.keys(afterFirst)
        .filter(path => path.includes('/config/runtimes/'))
        .toSorted(),
    ).toEqual(['claude-default', 'claude-you'].map(name => at(`fy-home/config/runtimes/${name}.yaml`)));
    const recorded = JSON.parse(afterFirst[at('fy-home/fleet/setup/import.json')] ?? '{}');
    expect(Object.keys(recorded.components)).toContain(SKILLS_LAYER);

    // The same thing again adds nothing, and says so.
    const handedBefore = handed.length;
    await expect((await settled(setup.executors.setup.describe(change))).promise).rejects.toThrow(
      /Nothing new to import/u,
    );
    await expect((await settled(setup.executors.setup.execute(change))).promise).rejects.toThrow(
      /Nothing new to import/u,
    );
    expect(handed).toHaveLength(handedBefore);
    expect(await snapshot()).toEqual(afterFirst);
  }, 120_000);
}
