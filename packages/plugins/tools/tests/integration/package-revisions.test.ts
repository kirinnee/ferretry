/** Complete package revisions on real disk: a restart selects only the atomic project file's bytes. */
import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { StatePackageFiles } from '../../daemon/adapters/state-package-files.ts';
import { type ProjectToolsFile, ProjectToolsFileSchema } from '../../contract/index.ts';
import { ID_A, NOW, manifest, skill } from '../unit/support.ts';
import { installApproval } from '../../daemon/lib/need-install.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'fy-package-revisions-'));
  roots.push(root);
  const files = new Map<string, ProjectToolsFile>();
  const held = new Set<string>();
  const path = (def: StateFileDef, name = '') => join(root, def.name, name);
  const port = {
    read: async (def: StateFileDef, name?: string) => ({
      ok: true as const,
      value: await readFile(path(def, name), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      }),
    }),
    write: async (def: StateFileDef, value: string, name?: string) => {
      const at = path(def, name);
      await mkdir(dirname(at), { recursive: true });
      await writeFile(`${at}.next`, value);
      await rename(`${at}.next`, at);
    },
    remove: async (def: StateFileDef, name?: string) => await rm(path(def, name), { force: true }),
    list: async (def: StateFileDef, name?: string) =>
      await readdir(path(def, name)).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      }),
    stat: async (def: StateFileDef, name?: string) => {
      const found = await stat(path(def, name)).catch(error => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      return found === undefined
        ? undefined
        : { kind: found.isDirectory() ? ('directory' as const) : ('file' as const), modifiedMs: found.mtimeMs };
    },
    removeEmptyDirectory: async (def: StateFileDef, name?: string) => await rmdir(path(def, name)),
  };
  const reboot = (withInstalls = true) =>
    new StatePackageFiles(
      port as never,
      { share: async (request: { name: string }) => ({ name: request.name }) } as never,
      withInstalls ? { all: () => files, held: project => held.has(project) } : undefined,
    );
  const writeProject = async (revision?: string) => {
    const file = ProjectToolsFileSchema.parse({
      tools: {
        aws: {
          ...(revision === undefined ? {} : { packageRevision: revision }),
          installs: { work: { secrets: {}, signIn: 'ok', addedAt: NOW } },
        },
      },
    });
    await writeFile(join(root, 'project.json'), JSON.stringify(file));
    files.set(ID_A, file);
  };
  return { root, files, held, port, reboot, writeProject, store: reboot() };
}
const newer = () => ({
  manifest: manifest({
    title: 'AWS version 2',
    flake: { ref: `github:example/aws-login/${'a'.repeat(40)}`, lock: `sha256-${'B'.repeat(43)}=` },
  }),
  skill: [{ path: 'SKILL.md', content: '# Version 2\n' }],
});

for (const committed of [false, true])
  test(`boot ${committed ? 'after' : 'before'} the selecting write reads whole manifest and skill`, async () => {
    const w = await fixture();
    await w.store.put(manifest(), skill());
    await w.writeProject();
    const next = newer();
    const revision = await w.store.stageReplacement(ID_A, next.manifest, next.skill);
    expect((await w.store.read('aws'))!.package).toEqual(manifest());
    expect(await w.store.skill('aws')).toEqual(skill());
    if (committed) await w.writeProject(revision);
    // A new adapter, over the same persisted bytes, needs no recovery config write.
    const restarted = w.reboot();
    expect((await restarted.read('aws'))!.package).toEqual(committed ? next.manifest : manifest());
    expect(await restarted.skill('aws')).toEqual(committed ? next.skill : skill());
    const tree = (await restarted.tree('aws')) as unknown as { name: string };
    expect(await readFile(join(w.root, 'skills', tree.name, 'SKILL.md'), 'utf8')).toBe(
      committed ? next.skill[0]!.content : skill()[0]!.content,
    );
    const project = await readFile(join(w.root, 'project.json'), 'utf8');
    await restarted.settleReplacement('aws');
    expect(await readFile(join(w.root, 'project.json'), 'utf8')).toBe(project);
    expect(await restarted.replacementProject('aws')).toBeUndefined();
    await restarted.sweepRevisions('aws');
    expect(await readdir(join(w.root, 'packages/aws/versions'))).toHaveLength(committed ? 1 : 0);
    await restarted.remove('aws');
    expect(await restarted.list()).toEqual([]);
    expect(await restarted.read('aws')).toBeUndefined();
  });

test('held old bytes survive restart and sweep; confirming the owner proposal selects new bytes', async () => {
  const w = await fixture();
  await w.store.put(manifest(), skill());
  await w.writeProject();
  const next = newer();
  const revision = await w.store.stageReplacement(ID_A, next.manifest, next.skill);
  w.held.add(ID_A);
  await w.reboot().settleReplacement('aws');
  await w.store.sweepRevisions('aws');
  expect(await w.reboot().replacementProject('aws')).toBe(ID_A);
  expect((await w.reboot().read('aws'))!.package).toEqual(manifest());
  await w.writeProject(revision);
  w.held.delete(ID_A);
  expect((await w.reboot().read('aws'))!.package).toEqual(next.manifest);
  await w.store.settleReplacement('aws');
  await w.writeProject(); // The person deletes the optional line: the stored package still reads.
  expect((await w.reboot().read('aws'))!.package).toEqual(next.manifest);
  expect(await w.reboot().skill('aws')).toEqual(next.skill);
});

test('old files stay unchanged and an unused archived revision leaves with the existing sweep', async () => {
  const w = await fixture();
  await w.store.put(manifest(), skill());
  await w.writeProject();
  const before = await readFile(join(w.root, 'project.json'), 'utf8');
  expect((await w.reboot().read('aws'))!.package).toEqual(manifest());
  await w.store.sweepRevisions('aws');
  await w.store.sweepRevisions('../invalid');
  expect(await readFile(join(w.root, 'project.json'), 'utf8')).toBe(before);
  const next = newer();
  await w.store.stageReplacement(ID_A, next.manifest, next.skill);
  await w.store.settleReplacement('aws');
  await w.store.sweepRevisions('aws');
  expect(await readdir(join(w.root, 'packages/aws/versions'))).toHaveLength(0);
  const third = { ...manifest(), title: 'A later unused package' };
  await w.store.put(third, skill());
  await w.store.sweepRevisions('aws');
  expect((await w.reboot().read('aws'))!.package).toEqual(third);
  expect(await readdir(join(w.root, 'packages/aws/versions'))).toHaveLength(1);
});

test('a malformed revision head refuses without falling back to other bytes', async () => {
  const w = await fixture();
  await w.store.put(manifest(), skill());
  await writeFile(join(w.root, 'packages/aws/head.json'), JSON.stringify({ current: '../other' }));
  await expect(w.store.read('aws')).rejects.toThrow();
});

for (const failedAt of ['index', 'skill', 'manifest', 'head'] as const)
  test(`an interrupted archive ${failedAt} write leaves old bytes and bounded cleanup intent after restart`, async () => {
    const w = await fixture();
    await w.store.put(manifest(), skill());
    await w.writeProject();
    const next = newer();
    const hash = installApproval(next.manifest, next.skill).packageHash;
    const write = w.port.write;
    w.port.write = async (def, value, name) => {
      const fails =
        failedAt === 'head'
          ? name === 'aws/head.json' && value.includes('pending')
          : name ===
            (failedAt === 'skill'
              ? `.revisions/aws/${hash}/SKILL.md`
              : `aws/versions/${hash}/${failedAt === 'index' ? 'files.json' : 'package.json'}`);
      if (fails) throw new Error('simulated storage failure');
      await write(def, value, name);
    };
    await expect(w.store.stageReplacement(ID_A, next.manifest, next.skill)).rejects.toThrow(
      'simulated storage failure',
    );
    expect((await w.reboot().read('aws'))!.package).toEqual(manifest());
    expect(await w.reboot().skill('aws')).toEqual(skill());
    w.port.write = write;
    await w.reboot().sweepRevisions('aws');
    expect(await w.reboot().read('aws', hash)).toBeUndefined();
    expect(await readdir(join(w.root, 'packages/aws/versions'))).toHaveLength(0);
  });

test('an explicit earlier hash selects its complete bytes and survives sweeping until the person removes that line', async () => {
  const w = await fixture();
  await w.store.put(manifest(), skill());
  await w.writeProject();
  const oldHash = installApproval(manifest(), skill()).packageHash;
  const next = newer();
  const hash = await w.store.stageReplacement(ID_A, next.manifest, next.skill);
  await expect(w.store.stageReplacement(ID_A, next.manifest, next.skill)).rejects.toThrow('pending replacement');
  await w.writeProject(hash);
  await w.store.settleReplacement('aws');
  await w.writeProject(oldHash);
  await w.reboot().sweepRevisions('aws');
  expect((await w.reboot().read('aws', oldHash))!.package).toEqual(manifest());
  expect(await w.reboot().skill('aws', oldHash)).toEqual(skill());
  expect(await w.reboot().tree('aws', oldHash)).toMatchObject({ name: `.revisions/aws/${oldHash}` });
  expect((await w.reboot().read('aws'))!.package).toEqual(next.manifest);
  await w.writeProject();
  await w.reboot().sweepRevisions('aws');
  expect(await w.reboot().read('aws', oldHash)).toBeUndefined();
  expect((await w.reboot().read('aws'))!.package).toEqual(next.manifest);
});

test('replacement refuses without project installs or without a previous complete package', async () => {
  const w = await fixture();
  const next = newer();
  await expect(w.reboot(false).stageReplacement(ID_A, next.manifest, next.skill)).rejects.toThrow(
    'needs project installs',
  );
  await expect(w.store.stageReplacement(ID_A, next.manifest, next.skill)).rejects.toThrow('disappeared');
  await w.store.put(manifest(), skill());
  await w.writeProject();
  await w.store.stageReplacement(ID_A, next.manifest, next.skill);
  await expect(w.reboot(false).read('aws')).rejects.toThrow('recovery needs project installs');
});

test('an unreadable head fails closed; a byte-encoded head selects the same complete package', async () => {
  const w = await fixture();
  await w.store.put(manifest(), skill());
  await w.writeProject();
  await w.store.stageReplacement(ID_A, newer().manifest, newer().skill);
  const read = w.port.read;
  w.port.read = async (def, name) => {
    const result = await read(def, name);
    return name === 'aws/head.json' ? ({ ok: true, value: new TextEncoder().encode(result.value) } as never) : result;
  };
  expect((await w.reboot().read('aws'))!.package).toEqual(manifest());
  for (const value of [undefined, 42]) {
    w.port.read = async (def, name) =>
      name === 'aws/head.json' ? ({ ok: true, value } as never) : await read(def, name);
    await expect(w.reboot().read('aws')).rejects.toThrow('stored package head');
  }
});

async function linkedSkill(w: Awaited<ReturnType<typeof fixture>>, link: string) {
  const tree = (await w.store.tree('aws')) as unknown as { name: string };
  const at = join(w.root, link);
  await symlink(join(w.root, 'skills', tree.name), at);
  return at;
}
async function filesBelow(folder: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory())
      files.push(...(await filesBelow(join(folder, entry.name))).map(file => `${entry.name}/${file}`));
    else files.push(entry.name);
  }
  return files.sort();
}

test('one replaced tree stays readable through a running ferret link; the next settled replacement releases it', async () => {
  const w = await fixture();
  await w.store.put(manifest(), skill());
  await w.writeProject();
  const firstLink = await linkedSkill(w, 'first-ferret');
  const second = newer();
  await w.writeProject(await w.store.stageReplacement(ID_A, second.manifest, second.skill));
  await w.store.settleReplacement('aws');
  await w.store.sweepRevisions('aws');
  expect(await readFile(join(firstLink, 'SKILL.md'), 'utf8')).toBe(skill()[0]!.content);
  const secondLink = await linkedSkill(w, 'second-ferret');
  const third = {
    manifest: { ...second.manifest, title: 'Version 3' },
    skill: [{ path: 'SKILL.md', content: '# Version 3\n' }],
  };
  await w.writeProject(await w.store.stageReplacement(ID_A, third.manifest, third.skill));
  await w.store.settleReplacement('aws');
  await w.store.sweepRevisions('aws');
  await expect(readFile(join(firstLink, 'SKILL.md'), 'utf8')).rejects.toThrow('ENOENT');
  expect(await readFile(join(secondLink, 'SKILL.md'), 'utf8')).toBe(second.skill[0]!.content);
  expect(await w.store.skill('aws')).toEqual(third.skill);
  await w.store.remove('aws');
  await expect(readFile(join(secondLink, 'SKILL.md'), 'utf8')).rejects.toThrow('ENOENT');
});

test('a held archive is beside the linked skill tree and cannot be discovered below it', async () => {
  const w = await fixture();
  await w.store.put(manifest(), skill());
  await w.writeProject();
  await w.store.stageReplacement(ID_A, newer().manifest, newer().skill);
  w.held.add(ID_A);
  await w.store.sweepRevisions('aws');
  const link = await linkedSkill(w, 'held-ferret');
  expect(await filesBelow(link)).toEqual(
    skill()
      .map(file => file.path)
      .sort(),
  );
  expect(await readFile(join(link, 'SKILL.md'), 'utf8')).toBe(skill()[0]!.content);
  expect(await readdir(join(w.root, 'skills/.revisions/aws'))).toHaveLength(2);
});
