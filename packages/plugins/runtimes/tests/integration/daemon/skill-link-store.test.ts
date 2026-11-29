/**
 * Skill links into a Nix store item (home-manager's default layout), over the kernel's real roots. The store root is a
 * synthetic folder injected through the adapter's test-only option; production is always `/nix/store`.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { REAL_KITS as KITS } from '../../support/real-kits.ts';
import { credentialMounts, FleetDisk, sourceMounts } from '../../../daemon/adapters/fleet-disk.ts';
import { HostHarnessScanner } from '../../../daemon/adapters/host-harness-scan.ts';
import { rootHostFiles } from '../../../daemon/adapters/root-host-files.ts';
import { SkillLinks } from '../../../daemon/adapters/skill-link.ts';
import { cleanupWorlds, fleetWorld, type FleetWorld } from '../../unit/support/fleet-world.ts';

const FAKE_SECRET = 'FAKE_SECRET_NOT_REAL';
const HASH_A = 'a'.repeat(32);
const HASH_B = 'b'.repeat(32);
const HASH_C = 'c'.repeat(32);
const worlds: FleetWorld[] = [];

afterEach(async () => {
  // A store item is read-only; make it removable before the world is.
  for (const world of worlds.splice(0)) {
    await Bun.spawn(['chmod', '-R', 'u+rwX', world.parent]).exited;
  }
  await cleanupWorlds();
});

const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

async function setup() {
  const world = await fleetWorld();
  worlds.push(world);
  const store = join(world.parent, 'nix/store');
  const homes = [join(world.person, '.claude'), join(world.person, '.codex')];
  const links = new SkillLinks(world.roots, { userHome: world.person, harnessHomes: homes, storeRoot: store });
  const files = rootHostFiles(sourceMounts(world.roots, world.fleet, homes, links.mounts()));
  const scanner = new HostHarnessScanner({
    kits: () => KITS,
    files,
    userHome: world.person,
    commands: { resolve: () => undefined },
    logins: fakeLogins([]),
    maxDocumentBytes: 4096,
    followSkillLink: (path, context) => links.follow(path, context),
  });
  const disk = new FleetDisk({
    fleet: world.roots.root('fleet'),
    directory: world.fleet,
    sources: sourceMounts(world.roots, world.fleet, homes, links.mounts()),
    credentials: credentialMounts(world.roots, world.fleet),
  });
  return { world, store, files, disk, claude: async () => (await scanner.scan())[0] };
}

/** `chmod -R a-w` of a store item, as the store makes it. */
const seal = async (path: string): Promise<void> => {
  await Bun.spawn(['chmod', '-R', 'a-w', path]).exited;
};

describe('a skill link into a Nix store item', () => {
  it('S1 follows home-manager’s two-hop chain, records the store folder as the source and copies it', async () => {
    const { world, store, files, disk, claude } = await setup();
    const real = join(store, `${HASH_B}-review`);
    await put(join(real, 'SKILL.md'), '# review\n');
    await put(join(real, 'scripts/run.sh'), 'echo run\n');
    const generation = join(store, `${HASH_A}-home-manager-files`);
    await mkdir(join(generation, '.claude/skills'), { recursive: true });
    await symlink(real, join(generation, '.claude/skills/review'));
    await seal(real);
    await mkdir(join(world.person, '.claude/skills'), { recursive: true });
    await symlink(join(generation, '.claude/skills/review'), join(world.person, '.claude/skills/review'));

    const scan = await claude();

    expect(scan?.problems).toEqual([]);
    expect(scan?.skills).toMatchObject([{ item: 'review', source: real }]);
    const destination = join(world.fleet, 'assets/skills/review');
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await disk.copyInto(real, destination, 0o755);
    expect(await files.readText(join(destination, 'scripts/run.sh'))).toBe('echo run\n');
    // The copy is the person's to change though the store's folders are read-only.
    const fleet = world.roots.root('fleet');
    const more = fleet.resolve('assets/skills/review/more');
    if (!more.ok) throw new Error('the copy could not be named');
    await fleet.makeDirectory(more.value);
  });

  it('S2 follows the skills folder itself when it is a link to a store item', async () => {
    const { world, store, claude } = await setup();
    const folder = join(store, `${HASH_C}-skills`);
    await put(join(folder, 'one/SKILL.md'), 'one');
    await put(join(folder, 'two/SKILL.md'), 'two');
    await seal(folder);
    await symlink(folder, join(world.person, '.claude/skills'));

    const scan = await claude();

    expect(scan?.problems).toEqual([]);
    expect(scan?.skills.map(skill => skill.item)).toEqual(['one', 'two']);
  });

  it('S3 a store item whose SKILL.md links out to a private file reads nothing of it', async () => {
    const { world, store, claude } = await setup();
    await put(join(world.person, '.secrets-fake/token.txt'), FAKE_SECRET);
    const real = join(store, `${HASH_B}-escape`);
    await mkdir(real, { recursive: true });
    await symlink(join(world.person, '.secrets-fake/token.txt'), join(real, 'SKILL.md'));
    await seal(real);
    await mkdir(join(world.person, '.claude/skills'), { recursive: true });
    await symlink(real, join(world.person, '.claude/skills/escape'));

    const scan = await claude();

    expect(scan?.skills).toEqual([]);
    expect(scan?.problems).toEqual([expect.stringContaining('regular SKILL.md')]);
    expect(JSON.stringify(scan)).not.toContain(FAKE_SECRET);
  });

  it('S4 refuses a link to the store folder itself or to something that is not a store item', async () => {
    const { world, store, claude } = await setup();
    await put(join(store, 'not-an-item/SKILL.md'), 'x');
    await mkdir(join(world.person, '.claude/skills'), { recursive: true });
    await symlink(store, join(world.person, '.claude/skills/whole'));
    await symlink(join(store, 'not-an-item'), join(world.person, '.claude/skills/loose'));

    const scan = await claude();

    expect(scan?.skills).toEqual([]);
    expect(scan?.problems).toHaveLength(2);
    expect(scan?.problems.join('\n')).toContain('not into one of its items');
  });

  it('S5 refuses a store folder that is not readable by everyone', async () => {
    const { world, store, claude } = await setup();
    const real = join(store, `${HASH_A}-private`);
    await put(join(real, 'SKILL.md'), 'x');
    await chmod(real, 0o700);
    await mkdir(join(world.person, '.claude/skills'), { recursive: true });
    await symlink(real, join(world.person, '.claude/skills/private'));

    const scan = await claude();

    expect(scan?.skills).toEqual([]);
    expect(scan?.problems.join('\n')).toContain('not readable by everyone');
  });
});
