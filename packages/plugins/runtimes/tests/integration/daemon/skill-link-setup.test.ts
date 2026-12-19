/** The setup import executor, with real host roots and folder reads in a synthetic home. */
import { afterEach, expect, it } from 'bun:test';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fakeLoginChanges, fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { fleetHost } from '../../../daemon/host-assembly.ts';
import { fileFleetSetupDeps } from '../../../daemon/adapters/setup-files.ts';
import { HostHarnessScanner } from '../../../daemon/adapters/host-harness-scan.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { unavailableCatalogDeps } from '../../../daemon/lib/service/assembly.ts';
import { createFleetSetupSubsystem } from '../../../daemon/lib/service/setup-service.ts';
import type { FleetDocumentWrite } from '../../../daemon/lib/provisioning.ts';
import { configReading } from '../../unit/support/config-reading.ts';
import { cleanupWorlds, fleetWorld } from '../../unit/support/fleet-world.ts';
import { REAL_KITS } from '../../support/real-kits.ts';
import { kernelOver } from '../support/kernel-over.ts';

afterEach(cleanupWorlds);

it('r2 imports a followed home-manager skill through setup, naming and omitting an optional linked leaf', async () => {
  const world = await fleetWorld();
  const real = join(world.person, '.config/home-manager/skills/review');
  await mkdir(real, { recursive: true });
  await writeFile(join(real, 'SKILL.md'), '# Review\n');
  await writeFile(join(real, 'notes.md'), 'ordinary notes\n');
  await symlink('notes.md', join(real, 'reference.md'));
  await mkdir(join(world.person, '.claude/skills'), { recursive: true });
  await symlink(real, join(world.person, '.claude/skills/review'));
  const { host } = fleetHost(kernelOver(world).kernel);
  const logins = fakeLogins([]);
  const applied: FleetDocumentWrite[][] = [];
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
    document: async () => configReading(parseAccountModel({ version: 1 }), 'absent', 'none'),
    readAsset: async () => undefined,
    documentRevision: async () => 'absent' as const,
    ids: async () => undefined,
    locate: (name: string) => (name === 'claude' ? '/bin/claude' : undefined),
    machineName: () => 'synthetic machine',
    claudeStatusline: () => "'fy' statusline",
    provisioner: {
      preview: async () => {
        throw new Error('not used');
      },
      apply: async (_plan: unknown, documents: readonly FleetDocumentWrite[] = []) => {
        applied.push([...documents]);
        return {
          accountCount: 1,
          operationCount: documents.length,
          manifestPath: join(world.fleet, 'manifest.json'),
          prunedWrappers: [],
          sharedHistory: [],
        };
      },
    },
  };
  const deps = fileFleetSetupDeps({
    host,
    catalog,
    logins,
    tools: {} as never,
    daemonId: () => 'synthetic-daemon',
    secrets: { list: async () => [], put: async () => undefined },
  });
  const scan = (await deps.scan())[0];
  expect(scan?.skills).toMatchObject([{ item: 'review', source: real }]);
  expect(scan?.problems.join('\n')).toContain('reference.md');
  const setup = createFleetSetupSubsystem(deps);
  const change = { kind: 'setup.import' as const, include: ['claude-code' as const] };
  const description = await setup.executors.setup.describe(change);
  const receipt = await setup.executors.setup.execute(change);
  expect(description).toContain('reference.md');
  expect(receipt).toContain('reference.md');
  expect(applied).toHaveLength(1);
  const skillFiles = applied[0]?.filter(file => file.path.includes('/assets/skills/review/'));
  expect(skillFiles?.map(file => file.path.split('/').at(-1)).toSorted()).toEqual(['SKILL.md', 'notes.md']);
  expect(skillFiles?.find(file => file.path.endsWith('/notes.md'))?.content).toBe('ordinary notes\n');
  // Metadata may name a skipped link, but byte reads still keep the canonical guard.
  await expect(host.files.readBytes(join(real, 'reference.md'), 100)).rejects.toThrow(/changed|leads out/u);
});

it.each(['link', 'directory', 'missing'] as const)(
  'r2 refuses a real skill with a %s marker and regular notes',
  async kind => {
    const world = await fleetWorld();
    const skill = join(world.person, '.claude/skills/linked-marker');
    await mkdir(skill, { recursive: true });
    await writeFile(join(skill, 'notes.md'), 'ordinary notes\n');
    if (kind === 'link') await symlink('notes.md', join(skill, 'SKILL.md'));
    if (kind === 'directory') await mkdir(join(skill, 'SKILL.md'));
    const { host } = fleetHost(kernelOver(world).kernel);
    const links = host.skillLinks;
    const scanner = new HostHarnessScanner({
      kits: () => REAL_KITS,
      files: host.files,
      userHome: world.person,
      commands: { resolve: () => undefined },
      logins: fakeLogins([]),
      maxDocumentBytes: 4096,
      ...(links === undefined ? {} : { followSkillLink: (path, context) => links.follow(path, context) }),
    });
    const scan = (await scanner.scan())[0];
    expect(scan?.skills).toEqual([]);
    expect(scan?.problems).toEqual([
      kind === 'missing'
        ? 'Folder "linked-marker" has no SKILL.md, so it is not a skill and was not imported.'
        : expect.stringMatching(/Skill "linked-marker".*regular SKILL\.md/u),
    ]);
  },
);

it('the production host refuses a skill-shaped Ferretry runtime home', async () => {
  const world = await fleetWorld();
  const runtime = join(world.fleet, 'homes/synthetic-runtime');
  await mkdir(runtime, { recursive: true });
  await writeFile(join(runtime, 'SKILL.md'), '# Synthetic runtime marker');
  await mkdir(join(world.person, '.claude/skills'), { recursive: true });
  const link = join(world.person, '.claude/skills/runtime-alias');
  await symlink(runtime, link);
  const { host } = fleetHost(kernelOver(world).kernel);
  expect(await host.skillLinks?.follow(link)).toMatchObject({
    ok: false,
    reason: expect.stringMatching(/own folder|private/u),
  });
});
