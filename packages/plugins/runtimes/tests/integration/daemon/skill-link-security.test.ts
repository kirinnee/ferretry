/** Security regressions over real kernel roots; every home and credential-shaped fixture is synthetic. */
import { afterEach, describe, expect, it } from 'bun:test';
import { chmod, lstat, mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { REAL_KITS as KITS } from '../../support/real-kits.ts';
import { HostHarnessScanner } from '../../../daemon/adapters/host-harness-scan.ts';
import { SkillLinks } from '../../../daemon/adapters/skill-link.ts';
import { credentialMounts, FleetDisk, sourceMounts } from '../../../daemon/adapters/fleet-disk.ts';
import { rootHostFiles } from '../../../daemon/adapters/root-host-files.ts';
import { cleanupWorlds, fleetWorld, type FleetWorld } from '../../unit/support/fleet-world.ts';

afterEach(cleanupWorlds);
const put = async (path: string, text = 'synthetic fixture'): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

function setup(world: FleetWorld, configuredHome?: string, storeRoot?: string) {
  const homes = [join(world.person, '.claude'), join(world.person, '.codex')];
  const links = new SkillLinks(world.roots, {
    userHome: world.person,
    harnessHomes: homes,
    ...(storeRoot === undefined ? {} : { storeRoot }),
  });
  const mounts = sourceMounts(world.roots, world.fleet, homes, links.mounts());
  const files = rootHostFiles(mounts);
  const scanner = new HostHarnessScanner({
    kits: () => KITS,
    files,
    userHome: world.person,
    ...(configuredHome === undefined ? {} : { environment: { CODEX_HOME: configuredHome } }),
    commands: { resolve: () => undefined },
    logins: fakeLogins([]),
    maxDocumentBytes: 4096,
    followSkillLink: (...args) => links.follow(...args),
  });
  const disk = new FleetDisk({
    fleet: world.roots.root('fleet'),
    directory: world.fleet,
    sources: mounts,
    credentials: credentialMounts(world.roots, world.fleet),
  });
  return { links, files, disk, claude: async () => (await scanner.scan())[0] };
}

async function link(world: FleetWorld, real: string, name = 'test'): Promise<void> {
  await mkdir(join(world.person, '.claude/skills'), { recursive: true });
  await symlink(real, join(world.person, '.claude/skills', name));
}

describe('linked skill security policy at scan and apply', () => {
  it('follows the home-manager skill inside a git checkout beside private gh config, but refuses both private targets', async () => {
    const world = await fleetWorld();
    const checkout = join(world.person, '.config/home-manager');
    const skill = join(checkout, 'skills/x');
    await mkdir(join(checkout, '.git'), { recursive: true });
    await put(join(skill, 'SKILL.md'), '# x');
    await put(join(world.person, '.config/gh/hosts.yml'));
    await link(world, skill, 'x');
    await link(world, join(world.person, '.config'), 'config');
    await link(world, join(world.person, '.config/gh'), 'gh');
    const { claude, disk, files } = setup(world);
    const scan = await claude();
    expect(scan?.skills).toMatchObject([{ item: 'x', source: skill }]);
    expect(scan?.problems).toHaveLength(2);
    const destination = join(world.fleet, 'assets/skills/x');
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await disk.copyInto(skill, destination, 0o755);
    expect(await files.readText(join(destination, 'SKILL.md'))).toBe('# x');
    await expect(disk.checkLinkTarget(skill, false)).rejects.toThrow(/outside/u);
  });

  for (const [folder, privateFile] of [
    ['.config', 'gh/hosts.yml'],
    ['.local', 'share/keyrings/login.keyring'],
  ] as const) {
    it(`refuses ${folder} even with a root SKILL.md: private ancestors are not skill sources`, async () => {
      const world = await fleetWorld();
      const real = join(world.person, folder);
      await put(join(real, 'SKILL.md'));
      await put(join(real, privateFile));
      if (folder === '.config') await put(join(real, 'gcloud/credentials.db'));
      await link(world, real);
      const { claude } = setup(world);
      const scan = await claude();
      expect(scan?.skills).toEqual([]);
      expect(scan?.problems.join('\n')).toContain('private folder');
    });
  }

  it('refuses a directory without a regular root SKILL.md', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/notes');
    await put(join(real, 'notes.txt'));
    await link(world, real);
    const { claude } = setup(world);
    const scan = await claude();
    expect(scan?.skills).toEqual([]);
    expect(scan?.problems.join('\n')).toContain('regular SKILL.md');
  });

  it('refuses an ancestor of Library/Keychains even when the private directory is not there yet', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'Library');
    await put(join(real, 'SKILL.md'));
    const { links } = setup(world);
    const followed = await links.follow(real);
    expect(followed).toMatchObject({ ok: false, reason: expect.stringContaining('private folder') });
  });

  it('refuses the canonical destination of a private directory alias', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'private-ssh-target');
    await put(join(real, 'SKILL.md'));
    await put(join(real, 'id_fake'), 'INERT_PRIVATE_ALIAS_FIXTURE');
    await symlink(real, join(world.person, '.ssh'));
    await link(world, real);
    const { claude } = setup(world);
    const scan = await claude();
    expect(scan?.skills).toEqual([]);
    expect(scan?.problems.join('\n')).toContain('private folder');
  });

  it('refuses a private gh config directory alias and its ancestor', async () => {
    const world = await fleetWorld();
    const parent = join(world.person, 'checkout/skills/review');
    const real = join(parent, 'github-login');
    await put(join(parent, 'SKILL.md'));
    await put(join(real, 'SKILL.md'));
    await put(join(real, 'hosts.yml'), 'INERT_PRIVATE_ALIAS_FIXTURE');
    await mkdir(join(world.person, '.config'), { recursive: true });
    await symlink(real, join(world.person, '.config/gh'));
    await link(world, real, 'gh');
    await link(world, parent, 'ancestor');
    const scan = await setup(world).claude();
    expect(scan?.skills).toEqual([]);
    expect(scan?.problems.filter(problem => problem.includes('private folder'))).toHaveLength(2);
  });

  it('refuses a private alias whose destination is outside home, in a Nix store item', async () => {
    const world = await fleetWorld();
    const store = join(dirname(world.person), 'nix/store');
    const real = join(store, 'abcdfghijklmnpqrsvwxyz0123456789-ssh');
    await put(join(real, 'SKILL.md'));
    await put(join(real, 'id_fake'), 'INERT_PRIVATE_ALIAS_FIXTURE');
    await symlink(real, join(world.person, '.ssh'));
    await link(world, real);
    const scan = await setup(world, undefined, store).claude();
    expect(scan?.skills).toEqual([]);
    expect(scan?.problems.join('\n')).toContain('private folder');
  });

  it('keeps the spelling exclusion and does not crash when a private alias dangles', async () => {
    const world = await fleetWorld();
    const real = join(world.person, '.ssh/skill');
    await put(join(real, 'SKILL.md'));
    const owner = join(world.person, '.config/home-manager/skills/x');
    await put(join(owner, 'SKILL.md'), '# x');
    await link(world, owner, 'x');
    await link(world, real, 'spelled');
    await symlink(join(world.person, 'missing-gh'), join(world.person, '.config/gh'));
    await symlink(join(world.person, 'missing-aws'), join(world.person, '.aws'));
    const scan = await setup(world).claude();
    expect(scan?.skills).toMatchObject([{ item: 'x', source: owner }]);
    expect(scan?.problems.join('\n')).toContain('private folder');
  });

  it('rechecks a private alias created after scan before copying at apply', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/skills/review');
    await put(join(real, 'SKILL.md'));
    await link(world, real);
    const { claude, disk } = setup(world);
    expect((await claude())?.skills).toHaveLength(1);
    await symlink(real, join(world.person, '.ssh'));
    const destination = join(world.fleet, 'assets/skills/test');
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await expect(disk.copyInto(real, destination, 0o755)).rejects.toThrow(/private folder/u);
  });

  it('refuses a private directory nested inside a skill before reading its ordinary files', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/skills/review');
    await put(join(real, 'SKILL.md'));
    await put(join(real, '.ssh/id_fake'));
    await link(world, real);
    const { claude, files, disk } = setup(world);
    const read = files.readBytes;
    const opened: string[] = [];
    files.readBytes = async (path, limit) => {
      opened.push(path);
      return await read(path, limit);
    };
    const scan = await claude();
    expect(scan?.skills).toEqual([]);
    expect(scan?.problems.join('\n')).toContain('private folder');
    expect(opened.some(path => path.includes('/.ssh/'))).toBe(false);
    const destination = join(world.fleet, 'assets/skills/test');
    await mkdir(dirname(destination), { recursive: true });
    await expect(disk.copyInto(real, destination, 0o755)).rejects.toThrow(/private folder/u);
  });

  it('refuses a configured harness home through its canonical alias, and a skill that contains it', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/skills/review');
    const harness = join(real, 'custom-codex');
    await put(join(real, 'SKILL.md'));
    await put(join(harness, 'SKILL.md'));
    const alias = join(world.person, 'codex-alias');
    await symlink(harness, alias);
    await link(world, real, 'ancestor');
    await link(world, harness, 'harness');
    const scan = await setup(world, alias).claude();
    expect(scan?.skills).toEqual([]);
    expect(scan?.problems.filter(problem => problem.includes("harness's own folder"))).toHaveLength(2);
  });

  for (const folder of [
    '.terraform.d',
    '.oci',
    '.config/doctl',
    '.config/op',
    '.cargo',
    '.config/google-chrome',
    '.mozilla',
    '.docker',
    '.kube',
    '.npmrc',
    '.pypirc',
    '.netrc',
    '.git-credentials',
    '.config/gh',
    '.config/gcloud',
    '.azure',
  ]) {
    it(`refuses the private path ${folder} even when it has a skill marker`, async () => {
      const world = await fleetWorld();
      const real = join(world.person, folder);
      await put(join(real, 'SKILL.md'));
      await link(world, real);
      const scan = await setup(world).claude();
      expect(scan?.skills).toEqual([]);
      expect(scan?.problems.join('\n')).toContain('private folder');
    });
  }

  it('rechecks shape and private descendants at apply after a successful scan', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/skills/review');
    await put(join(real, 'SKILL.md'));
    await link(world, real);
    const { claude, disk } = setup(world);
    expect((await claude())?.skills).toHaveLength(1);
    await put(join(real, '.config/gh/hosts.yml'));
    const destination = join(world.fleet, 'assets/skills/test');
    await mkdir(dirname(destination), { recursive: true });
    await expect(disk.copyInto(real, destination, 0o755)).rejects.toThrow(/private folder/u);
  });

  it('refuses an apply after the skill marker was removed', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/skills/review');
    await put(join(real, 'SKILL.md'));
    await link(world, real);
    const { claude, disk } = setup(world);
    expect((await claude())?.skills).toHaveLength(1);
    await rename(join(real, 'SKILL.md'), join(real, 'notes.md'));
    const destination = join(world.fleet, 'assets/skills/test');
    await mkdir(dirname(destination), { recursive: true });
    await expect(disk.copyInto(real, destination, 0o755)).rejects.toThrow(/regular SKILL.md/u);
  });

  it('rechecks a descendant added after apply preflight, and removes its partial copy', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/skills/review');
    await put(join(real, 'SKILL.md'));
    await link(world, real);
    const { claude, links, files } = setup(world);
    expect((await claude())?.skills).toHaveLength(1);
    const fleet = world.roots.root('fleet');
    const createDirectory = fleet.createDirectory;
    if (createDirectory === undefined) throw new Error('the real kernel must support exclusive directory creation');
    const disk = new FleetDisk({
      fleet: {
        ...fleet,
        createDirectory: async path => {
          const made = await createDirectory(path);
          await put(join(real, '.ssh/id_fake'));
          return made;
        },
      },
      directory: world.fleet,
      sources: sourceMounts(
        world.roots,
        world.fleet,
        [join(world.person, '.claude'), join(world.person, '.codex')],
        links.mounts(),
      ),
    });
    const destination = join(world.fleet, 'assets/skills/test');
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await expect(disk.copyInto(real, destination, 0o755)).rejects.toThrow(/private folder/u);
    expect(await files.lstat(destination)).toBeUndefined();
  });

  it('refuses a followed skill when the host cannot create a new folder exclusively, rather than copying into one it did not make', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/skills/review');
    await put(join(real, 'SKILL.md'));
    await link(world, real);
    const { claude, links } = setup(world);
    expect((await claude())?.skills).toHaveLength(1);
    const { createDirectory: _unsupported, ...withoutCreate } = world.roots.root('fleet');
    const disk = new FleetDisk({
      fleet: withoutCreate,
      directory: world.fleet,
      sources: sourceMounts(
        world.roots,
        world.fleet,
        [join(world.person, '.claude'), join(world.person, '.codex')],
        links.mounts(),
      ),
    });
    const destination = join(world.fleet, 'assets/skills/test');
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });

    await expect(disk.copyInto(real, destination, 0o755)).rejects.toThrow(/cannot create a new skill folder safely/u);
    expect(await lstat(destination).catch(() => undefined)).toBeUndefined();
  });

  const notRoot = process.getuid?.() !== 0;

  it.skipIf(!notRoot)('says a link it cannot resolve could not be resolved, rather than guessing why', async () => {
    const world = await fleetWorld();
    const locked = join(world.person, 'checkout/locked');
    const real = join(locked, 'review');
    await put(join(real, 'SKILL.md'));
    await link(world, real);
    await chmod(locked, 0o000);
    try {
      const { claude } = setup(world);
      const scan = await claude();
      expect(scan?.skills).toEqual([]);
      expect(scan?.problems.join('\n')).toContain('it could not be resolved');
    } finally {
      await chmod(locked, 0o755);
    }
  });

  it.skipIf(!notRoot)(
    'refuses a followed skill when a private folder cannot be checked, rather than assuming it is clear',
    async () => {
      const world = await fleetWorld();
      const real = join(world.person, 'checkout/skills/review');
      await put(join(real, 'SKILL.md'));
      await link(world, real);
      const locked = join(world.person, 'elsewhere/locked');
      await put(join(locked, 'inner/keep'));
      await symlink(join(locked, 'inner'), join(world.person, '.ssh'));
      await chmod(locked, 0o000);
      try {
        const { claude } = setup(world);
        const scan = await claude();
        expect(scan?.skills).toEqual([]);
        expect(scan?.problems.join('\n')).toContain('a private folder or harness home could not be checked');
      } finally {
        await chmod(locked, 0o755);
      }
    },
  );

  it('a linked collection is browse-only and its children still require regular markers', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/skills');
    await put(join(real, 'good/SKILL.md'));
    await put(join(real, 'notes/plain.txt'));
    await symlink(real, join(world.person, '.claude/skills'));
    const { claude, disk, files } = setup(world);
    const scan = await claude();
    expect(scan?.skills.map(skill => skill.item)).toEqual(['good']);
    expect(scan?.problems.join('\n')).toContain('regular SKILL.md');
    await expect(files.readText(join(real, 'notes/plain.txt'))).rejects.toThrow();
    await expect(disk.copyInto(real, join(world.fleet, 'assets/skills/whole'), 0o755)).rejects.toThrow(/outside/u);
  });

  for (const entry of ['store', 'SKILL.md', 'scripts']) {
    it(`rechecks store ${entry} readability at apply`, async () => {
      const world = await fleetWorld();
      const store = join(world.parent, 'nix/store');
      const real = join(store, `${'a'.repeat(32)}-review`);
      await put(join(real, 'SKILL.md'));
      await put(join(real, 'scripts/run.sh'));
      await link(world, real);
      const { claude, disk } = setup(world, undefined, store);
      expect((await claude())?.skills).toHaveLength(1);
      await chmod(entry === 'store' ? store : join(real, entry), entry === 'SKILL.md' ? 0o600 : 0o700);
      const destination = join(world.fleet, 'assets/skills/test');
      await mkdir(dirname(destination), { recursive: true });
      await expect(disk.copyInto(real, destination, 0o755)).rejects.toThrow(/not readable by everyone/u);
    });
  }

  it('refuses an oversized followed file rather than silently truncating the copy', async () => {
    const world = await fleetWorld();
    const real = join(world.person, 'checkout/skills/review');
    await put(join(real, 'SKILL.md'));
    await writeFile(join(real, 'large.bin'), new Uint8Array(8 * 1024 * 1024 + 1));
    await link(world, real);
    const { claude, disk, files } = setup(world);
    expect((await claude())?.skills).toHaveLength(1);
    const destination = join(world.fleet, 'assets/skills/test');
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await expect(disk.copyInto(real, destination, 0o755)).rejects.toThrow(/too large/u);
    expect(await files.lstat(destination)).toBeUndefined();
  });
});
