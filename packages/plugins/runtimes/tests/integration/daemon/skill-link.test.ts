/**
 * Skills behind symbolic links, over the kernel's REAL roots and the production host (`fleetHost`), in a synthetic home
 * (every folder here is one this test made; nothing reads a real home). The home-manager layout: `~/.claude/skills/x` is a
 * link to a REAL folder in the person's own checkout (`~/.config/home-manager/skills/x`).
 *
 * A link is followed only as far as a real folder there would have been read: strictly inside the home, never a harness
 * home, a private folder, Ferretry's own folder or a sign-in name; and what is followed is copied, never bound.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { REAL_KITS as KITS } from '../../support/real-kits.ts';
import { HostHarnessScanner } from '../../../daemon/adapters/host-harness-scan.ts';
import { fleetHost } from '../../../daemon/host-assembly.ts';
import { cleanupWorlds, fleetWorld, type FleetWorld } from '../../unit/support/fleet-world.ts';
import { kernelOver } from '../support/kernel-over.ts';

afterEach(cleanupWorlds);

const FAKE_SECRET = 'FAKE_SECRET_NOT_REAL';

const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

/** A skill's real folder in the person's home-manager checkout. */
const hmSkill = (world: FleetWorld, name: string): string => join(world.person, '.config/home-manager/skills', name);
const skillsLink = (world: FleetWorld, name: string): string => join(world.person, '.claude/skills', name);

async function linkedSkill(world: FleetWorld, name: string): Promise<string> {
  const real = hmSkill(world, name);
  await put(join(real, 'SKILL.md'), `# ${name}\n`);
  await put(join(real, 'scripts/run.sh'), 'echo run\n');
  await mkdir(join(world.person, '.claude/skills'), { recursive: true });
  await symlink(real, skillsLink(world, name));
  return real;
}

/** The production host over the world, and the first-run scanner standing on it exactly as `fileFleetSetupDeps` builds it. */
function production(world: FleetWorld) {
  const { host } = fleetHost(kernelOver(world).kernel);
  const links = host.skillLinks;
  const scanner = new HostHarnessScanner({
    kits: () => KITS,
    files: host.files,
    userHome: world.person,
    commands: { resolve: () => undefined },
    logins: fakeLogins([]),
    maxDocumentBytes: 4096,
    ...(links === undefined ? {} : { followSkillLink: (path, context) => links.follow(path, context) }),
  });
  const claude = async () => (await scanner.scan())[0];
  return { host, claude };
}

describe('a skill link to a real folder in the person’s home (home-manager out-of-store)', () => {
  it('T1 follows it, records the REAL folder as the source, and the digest follows the bytes', async () => {
    const world = await fleetWorld();
    const real = await linkedSkill(world, 'review');
    const { claude } = production(world);

    const first = await claude();
    expect(first?.problems).toEqual([]);
    expect(first?.skills).toMatchObject([{ item: 'review', source: real }]);

    await writeFile(join(real, 'scripts/run.sh'), 'echo changed\n');
    const second = await claude();
    expect(second?.skills[0]?.digest).not.toBe(first?.skills[0]?.digest);
  });

  it('T2 follows the skills folder itself when it is the link', async () => {
    const world = await fleetWorld();
    const folder = join(world.person, '.config/home-manager/skills');
    await put(join(folder, 'one/SKILL.md'), 'one');
    await put(join(folder, 'two/SKILL.md'), 'two');
    await symlink(folder, join(world.person, '.claude/skills'));
    const { claude } = production(world);

    const scan = await claude();

    expect(scan?.problems).toEqual([]);
    expect(scan?.skills.map(skill => skill.item)).toEqual(['one', 'two']);
  });

  it('T6 copies it into the fleet (bytes, never a bind) from the real folder', async () => {
    const world = await fleetWorld();
    const real = await linkedSkill(world, 'review');
    const { host, claude } = production(world);
    const source = (await claude())?.skills[0]?.source;
    expect(source).toBe(real);

    const destination = join(world.fleet, 'assets', 'skills', 'review');
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await host.disk.copyInto(real, destination, 0o755);

    expect(await host.files.readText(join(destination, 'scripts/run.sh'))).toBe('echo run\n');
    expect((await host.files.lstat(join(destination, 'SKILL.md')))?.kind).toBe('file');
  });

  it('T8 re-checks at apply: a real folder swapped for a link to a private place after the scan is refused, never read', async () => {
    const world = await fleetWorld();
    const real = await linkedSkill(world, 'review');
    await put(join(world.person, '.ssh/id_fake'), FAKE_SECRET);
    await put(join(world.person, '.ssh/SKILL.md'), '# synthetic marker');
    const { host, claude } = production(world);
    await claude();

    await rename(real, `${real}-gone`);
    await symlink(join(world.person, '.ssh'), real);

    const destination = join(world.fleet, 'assets', 'skills', 'review');
    await mkdir(dirname(destination), { recursive: true });
    await expect(host.disk.copyInto(real, destination, 0o755)).rejects.toThrow(/link_escape|outside|leads out/u);
    expect(await host.files.lstat(join(destination, 'id_fake')).catch(() => undefined)).toBeUndefined();
  });

  it('T9 a retarget to another folder with the same names and sizes is a new source and a new digest', async () => {
    const world = await fleetWorld();
    const first = hmSkill(world, 'a');
    const second = hmSkill(world, 'b');
    await put(join(first, 'SKILL.md'), 'aaaa');
    await put(join(second, 'SKILL.md'), 'bbbb');
    const when = new Date('2020-01-01T00:00:00Z');
    await utimes(join(first, 'SKILL.md'), when, when);
    await utimes(join(second, 'SKILL.md'), when, when);
    await mkdir(join(world.person, '.claude/skills'), { recursive: true });
    await symlink(first, skillsLink(world, 'x'));
    const { claude } = production(world);
    const before = (await claude())?.skills[0];

    await rm(skillsLink(world, 'x'));
    await symlink(second, skillsLink(world, 'x'));
    const after = (await claude())?.skills[0];

    expect(before?.source).toBe(first);
    expect(after?.source).toBe(second);
    expect(after?.digest).not.toBe(before?.digest);
  });
});

describe('a skill link that leads somewhere a real skill folder could not be read from', () => {
  const hostile = async (world: FleetWorld) => {
    await put(join(world.person, '.ssh/id_fake'), FAKE_SECRET);
    await put(join(world.person, '.ssh/SKILL.md'), '# synthetic marker');
    await put(join(world.person, '.codex/skills/other/SKILL.md'), FAKE_SECRET);
    await put(join(world.person, '.codex/config.toml'), 'model = "x"\n');
    await put(join(world.person, '.config/home-manager/notes/plain.txt'), 'plain');
    await put(join(world.person, '.config/home-manager/skills/signin/auth.json'), FAKE_SECRET);
    await put(join(world.person, '.config/home-manager/skills/auth.json/SKILL.md'), FAKE_SECRET);
    const links: Record<string, string> = {
      'to-ssh': join(world.person, '.ssh'),
      'to-codex-home': join(world.person, '.codex/skills/other'),
      'to-fy-home': world.home,
      'to-etc': '/etc',
      'to-root': '/root',
      'to-home': world.person,
      'to-file': join(world.person, '.config/home-manager/notes/plain.txt'),
      'to-signin-named': join(world.person, '.config/home-manager/skills/auth.json'),
      dangling: join(world.person, 'nothing-here'),
      dotdot: '../../../../..',
      loop: join(world.person, '.claude/skills/loop'),
    };
    await mkdir(join(world.person, '.claude/skills'), { recursive: true });
    await put(join(world.person, '.claude/skills/fine/SKILL.md'), 'fine');
    for (const [name, target] of Object.entries(links)) await symlink(target, skillsLink(world, name));
    return Object.keys(links);
  };

  it('T4 refuses each one with its own sentence, and imports only the real folder', async () => {
    const world = await fleetWorld();
    const names = await hostile(world);
    const { claude } = production(world);

    const scan = await claude();

    expect(scan?.skills.map(skill => skill.item)).toEqual(['fine']);
    for (const name of names) {
      expect(scan?.problems.filter(problem => problem.startsWith(`Skill "${name}" `))).toHaveLength(1);
    }
    const said = (name: string) => scan?.problems.find(problem => problem.startsWith(`Skill "${name}" `)) ?? '';
    expect(said('to-ssh')).toContain('private folder');
    expect(said('to-codex-home')).toContain("harness's own folder");
    expect(said('to-fy-home')).toMatch(/own folder|outside your home/u);
    expect(said('to-etc')).toContain('outside your home folder');
    expect(said('to-home')).toContain('outside your home folder');
    expect(said('to-file')).toContain('does not lead to a folder');
    expect(said('to-signin-named')).toContain('sign-in');
    expect(said('dangling')).toContain('leads to nothing');
    expect(said('loop')).toContain('round in a circle');
    expect(JSON.stringify(scan)).not.toContain(FAKE_SECRET);
  });

  it('T4b a followed folder whose SKILL.md is a link into a private folder never reads it', async () => {
    const world = await fleetWorld();
    await put(join(world.person, '.ssh/id_fake'), FAKE_SECRET);
    const real = hmSkill(world, 'sneaky');
    await mkdir(real, { recursive: true });
    await symlink(join(world.person, '.ssh/id_fake'), join(real, 'SKILL.md'));
    await mkdir(join(world.person, '.claude/skills'), { recursive: true });
    await symlink(real, skillsLink(world, 'sneaky'));
    const { host, claude } = production(world);

    const scan = await claude();

    expect(scan?.skills).toEqual([]);
    expect(scan?.problems.join('\n')).toContain('regular SKILL.md');
    expect(JSON.stringify(scan)).not.toContain(FAKE_SECRET);
    const destination = join(world.fleet, 'assets', 'skills', 'sneaky');
    await mkdir(dirname(destination), { recursive: true });
    await host.disk.copyInto(real, destination, 0o755).catch(() => undefined);
    expect(await host.files.readText(join(destination, 'SKILL.md')).catch(() => undefined)).toBeUndefined();
  });
});

describe('a real skill folder whose FILES are links (home-manager recursive)', () => {
  it('T3 is refused when nothing in it is a real file, never found and empty', async () => {
    const world = await fleetWorld();
    const store = join(world.person, '.config/home-manager/files');
    await put(join(store, 'SKILL.md'), 'body');
    await mkdir(join(world.person, '.claude/skills/perfile'), { recursive: true });
    await symlink(join(store, 'SKILL.md'), join(world.person, '.claude/skills/perfile/SKILL.md'));
    const { claude } = production(world);

    const scan = await claude();

    expect(scan?.skills).toEqual([]);
    expect(scan?.problems).toEqual([expect.stringContaining('Skill "perfile"')]);
    expect(scan?.problems[0]).toContain('made only of links');
  });

  it('T3b is imported with the linked files named as left out when it also holds real files', async () => {
    const world = await fleetWorld();
    await put(join(world.person, '.claude/skills/mixed/SKILL.md'), 'real');
    await put(join(world.person, '.config/home-manager/files/extra.md'), 'extra');
    await symlink(
      join(world.person, '.config/home-manager/files/extra.md'),
      join(world.person, '.claude/skills/mixed/extra.md'),
    );
    const { claude } = production(world);

    const scan = await claude();

    expect(scan?.skills.map(skill => skill.item)).toEqual(['mixed']);
    expect(scan?.problems).toEqual([expect.stringContaining('extra.md')]);
  });
});
