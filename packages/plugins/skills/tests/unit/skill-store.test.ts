/**
 * Skills' own installed store (`installed/<name>/`, the home of today's `<fleet>/assets/skills/<name>/`, F-0184) and
 * the shared folder it mints for a launch: written only through Skills' state port, shared only from there, and
 * linked into a ferret home by the harness side. Real state, real roots, a real disk.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { materializeSkills } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { ensureInternalRootBases, rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { SKILLS_INSTALLED_STATE } from '../../contract/index.ts';
import { skillParts } from '../../daemon/lib/launch-parts.ts';
import {
  installRefusal,
  InstalledSkillChanged,
  InstalledSkillConflict,
  InstalledSkillExists,
  InstalledSkillRefused,
  MAX_INSTALLED_FILE_BYTES,
  SkillStore,
  usableSkillName,
} from '../../daemon/lib/skill-store.ts';
import skillsDaemon from '../../daemon/index.ts';
import manifest from '../../manifest.ts';

const F1 = 'f1' as FerretId;
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function fixture() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-skill-store-`));
  parents.push(parent);
  const home = `${parent}/home`;
  await mkdir(`${home}/state/skills`, { recursive: true, mode: 0o700 });
  const hostFs = state.createNodeHostFs();
  const port = state.createStatePort({ home, pluginId: 'skills', files: [SKILLS_INSTALLED_STATE], fs: hostFs });
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: 'claude-code' }, ['agent-homes']);
  const shares: string[] = [];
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
  const store = new SkillStore(port, {
    share: async source => {
      shares.push(`${source.state.name}/${source.name}`);
      return await skillsRoots.share(source);
    },
  });
  return {
    port,
    skillsRoots,
    store,
    shares,
    installed: `${home}/state/skills/installed`,
    ferretHome: claude.root('agent-homes', { ferret: F1, subfolder: F1 }),
    ferretDisk: `${home}/state/claude-code/agent-homes/${F1}`,
  };
}

const SKILL = [
  { path: 'SKILL.md', content: '---\nname: review\n---\nreview\n' },
  { path: 'scripts/run.sh', content: 'run\n' },
];

describe('F-0184 the installed store is Skills’ own state tree', () => {
  test('F-0184 install writes every file under installed/<name>/ through the state port, and replaces what was there', async () => {
    const f = await fixture();
    await f.store.install('review', SKILL);
    expect(await readFile(join(f.installed, 'review', 'scripts', 'run.sh'), 'utf8')).toBe('run\n');
    await f.store.install('review', [{ path: 'SKILL.md', content: 'v2\n' }]);
    expect(await readFile(join(f.installed, 'review', 'SKILL.md'), 'utf8')).toBe('v2\n');
    expect(
      await lstat(join(f.installed, 'review', 'scripts')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  test('F-0184 uninstall removes the folder, and a name that is no folder removes nothing', async () => {
    const f = await fixture();
    await f.store.install('review', SKILL);
    await f.store.uninstall('..');
    await f.store.uninstall('review');
    expect(await f.store.tree('review')).toBeUndefined();
  });

  test('F-0184 the manifest declares the tree and the permission to share it', () => {
    expect(manifest.data?.state).toContain(SKILLS_INSTALLED_STATE);
    expect(manifest.permissions?.shareTrees).toBe(true);
    expect(SKILLS_INSTALLED_STATE.store).toBe('opaque');
  });
});

describe('F-0184 a skill that cannot be one folder is refused before anything is written', () => {
  const bad: readonly (readonly [string, string, typeof SKILL])[] = [
    ['a name with a separator', 'a/b', SKILL],
    ['a parent name', '..', SKILL],
    ['a hidden name (never the harness’s .system)', '.system', SKILL],
    ['an empty name', '', SKILL],
    ['a path that climbs', 'ok', [...SKILL, { path: '../escape', content: 'x' }]],
    ['an absolute path', 'ok', [...SKILL, { path: '/etc/passwd', content: 'x' }]],
    ['a path with a dot segment', 'ok', [...SKILL, { path: './a', content: 'x' }]],
    ['a path given twice', 'ok', [...SKILL, SKILL[0] as (typeof SKILL)[number]]],
    ['two paths that are one file on a Mac or on Windows', 'ok', [...SKILL, { path: 'skill.MD', content: 'x' }]],
    [
      'a path that is both a file and a folder',
      'ok',
      [...SKILL, { path: 'a', content: 'x' }, { path: 'a/b', content: 'y' }],
    ],
    [
      'a file and a folder that differ in case',
      'ok',
      [...SKILL, { path: 'a/b', content: 'y' }, { path: 'A', content: 'x' }],
    ],
    // The folder side is the one in upper case: the check must split the folded key, not the path as given.
    [
      'a file and a folder that differ in case, the folder in upper case',
      'ok',
      [...SKILL, { path: 'A/b', content: 'y' }, { path: 'a', content: 'x' }],
    ],
    ['no SKILL.md', 'ok', [{ path: 'README.md', content: 'x' }]],
    ['no files', 'ok', []],
    ['a file over the bound', 'ok', [...SKILL, { path: 'big.txt', content: 'x'.repeat(MAX_INSTALLED_FILE_BYTES + 1) }]],
  ];
  for (const [what, name, files] of bad)
    test(`F-0184 ${what}`, async () => {
      const f = await fixture();
      await f.store.install('good', SKILL);
      await expect(f.store.install(name, files)).rejects.toBeInstanceOf(InstalledSkillRefused);
      expect(installRefusal(name, files)).toBeDefined();
      // Refused means untouched: the skill that was there is still there.
      expect(await readFile(join(f.installed, 'good', 'SKILL.md'), 'utf8')).toBe(SKILL[0]?.content ?? '');
    });

  test('F-0184 usableSkillName takes one plain component only', () => {
    expect(['review', 'a.b-c_d', 'A1'].every(usableSkillName)).toBe(true);
    expect(['', '.x', 'a/b', 'a b', '..', 'a..b', 'x'.repeat(65)].some(usableSkillName)).toBe(false);
  });
});

describe('F-0184 only an installed folder is shared', () => {
  test('F-0184 tree shares exactly installed/<name> of its own state, nothing else', async () => {
    const f = await fixture();
    await f.store.install('review', SKILL);
    expect(await f.store.tree('review')).toBeDefined();
    expect(f.shares).toEqual(['installed/review']);
  });

  test('F-0184 a name the store lacks, a bad name, or a file at the name shares nothing', async () => {
    const f = await fixture();
    await mkdir(f.installed, { recursive: true });
    await writeFile(join(f.installed, 'afile'), 'x');
    expect(await f.store.tree('absent')).toBeUndefined();
    expect(await f.store.tree('../x')).toBeUndefined();
    expect(await f.store.tree('afile')).toBeUndefined();
    expect(f.shares).toEqual([]);
  });

  test('F-0184 end to end: installed, selected by an item, shared, and linked into a ferret home the harness reads', async () => {
    const f = await fixture();
    await f.store.install('review', SKILL);
    const parts = await skillParts(
      new Map([['mine', { items: ['review', 'not-installed'] }]]),
      'claude-code',
      name => f.store.tree(name),
      new Set(['mine']),
    );
    expect(parts.map(part => part.kind === 'skill' && part.name)).toEqual(['review']);
    const made = await materializeSkills(f.ferretHome, parts, []);
    expect(made.linked).toEqual(['review']);
    const at = join(f.ferretDisk, 'skills', 'review');
    expect((await lstat(at)).isSymbolicLink()).toBe(true);
    expect(await readFile(join(at, 'SKILL.md'), 'utf8')).toBe(SKILL[0]?.content ?? '');
  });
});

describe('F-0184 the daemon half hands a launch the installed skills it selects', () => {
  test('F-0184 launch.parts yields one shared skill part per installed folder an item names, for the launching harness', async () => {
    const f = await fixture();
    await f.store.install('review', SKILL);
    const items = new Map([['mine', { items: ['review', 'not-installed'], harness: 'claude-code' }]]);
    const half = skillsDaemon.build?.({
      kernel: { state: f.port, roots: f.skillsRoots, config: { collection: () => items } },
      needs: { ferrets: { get: async () => undefined } },
      uses: {
        runtimes: {
          current: () => ({
            layers: async (runtime: string) =>
              runtime === 'broken'
                ? Promise.reject(new Error('a base does not exist'))
                : { runtime, profile: 'p', mcp: [], skills: runtime === 'a' ? ['mine'] : [] },
          }),
        },
        projects: { current: () => undefined },
      },
    } as never);
    const taker = (
      (half as unknown as { hooks: Record<string, unknown> }).hooks['launch.parts'] as unknown as () => readonly {
        item: {
          required?: boolean;
          parts(spec: unknown): Promise<readonly { kind: string; name: string; tree?: unknown }[]>;
        };
      }[]
    )();
    const parts = await taker[0]?.item.parts({ harness: 'claude-code', runtime: 'a' });
    expect(parts?.map(part => part.name)).toEqual(['review']);
    expect(parts?.[0]?.tree).toBeDefined();
    expect(await taker[0]?.item.parts({ harness: 'codex', runtime: 'a' })).toEqual([]);
    // D10: a launch on a runtime whose profile does not name the item, or with no runtime, gets none
    expect(await taker[0]?.item.parts({ harness: 'claude-code', runtime: 'b' })).toEqual([]);
    expect(await taker[0]?.item.parts({ harness: 'claude-code' })).toEqual([]);
    // A profile that cannot be resolved REFUSES the launch (a required source), never an empty skills folder in silence.
    expect(taker[0]?.item.required).toBe(true);
    await expect(taker[0]?.item.parts({ harness: 'claude-code', runtime: 'broken' })).rejects.toThrow(
      'the ferret was not started: the skills runtime broken selects could not be read (a base does not exist)',
    );
  });
});

describe('what a person put in an installed folder is never replaced or removed', () => {
  test('a file added by hand refuses the next install, names its path, and is left where it was', async () => {
    const f = await fixture();
    await f.store.install('review', SKILL);
    await writeFile(join(f.installed, 'review', 'mine.txt'), 'hand');
    const refused = await f.store.install('review', [{ path: 'SKILL.md', content: 'v2\n' }]).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(InstalledSkillConflict);
    expect(refused).toBeInstanceOf(InstalledSkillRefused);
    expect((refused as Error).name).toBe('InstalledSkillConflict');
    expect((refused as Error).message).toBe(
      'review/mine.txt is here but no install of ours wrote it, so the skill was not replaced. Move or remove it, then try again.',
    );
    expect(await readFile(join(f.installed, 'review', 'mine.txt'), 'utf8')).toBe('hand');
    expect(await readFile(join(f.installed, 'review', 'SKILL.md'), 'utf8')).toBe(SKILL[0]?.content ?? '');
  });

  test('a folder no install of ours wrote is a conflict too, and a link in the folder is listed as a link', async () => {
    const f = await fixture();
    await mkdir(join(f.installed, 'hand'), { recursive: true });
    await writeFile(join(f.installed, 'hand', 'SKILL.md'), 'hand');
    await expect(f.store.install('hand', SKILL)).rejects.toBeInstanceOf(InstalledSkillConflict);
    await symlink('SKILL.md', join(f.installed, 'hand', 'link'));
    expect(await f.store.walk('hand')).toEqual([
      { path: 'link', kind: 'symlink' },
      { path: 'SKILL.md', kind: 'file' },
    ]);
  });

  test('uninstall removes what the store wrote and leaves the hand-made file, with its folder', async () => {
    const f = await fixture();
    await f.store.install('review', SKILL);
    await writeFile(join(f.installed, 'review', 'mine.txt'), 'hand');
    await f.store.uninstall('review');
    expect(await readFile(join(f.installed, 'review', 'mine.txt'), 'utf8')).toBe('hand');
    expect(await f.store.walk('review')).toEqual([{ path: 'mine.txt', kind: 'file' }]);
    expect(await f.store.paths('review')).toEqual([]);
  });
});

describe('a look at an installed folder is bounded', () => {
  test('walk lists a thousand entries and then says there are more than a skill holds', async () => {
    const f = await fixture();
    await mkdir(join(f.installed, 'big'), { recursive: true });
    await Promise.all(
      Array.from({ length: 1001 }, (_, index) =>
        writeFile(join(f.installed, 'big', `f${String(index).padStart(4, '0')}`), ''),
      ),
    );
    const found = await f.store.walk('big');
    expect(found).toHaveLength(1001);
    expect(found.at(0)).toEqual({ path: '(more entries than a skill holds)', kind: 'directory' });
    expect(found.filter(entry => entry.kind === 'file')).toHaveLength(1000);
  });

  test('walk counts plain folders it visits, so a skill of thousands of empty folders is bounded too', async () => {
    const f = await fixture();
    await mkdir(join(f.installed, 'wide'), { recursive: true });
    await Promise.all(
      Array.from({ length: 1001 }, (_, index) =>
        mkdir(join(f.installed, 'wide', `d${String(index).padStart(4, '0')}`)),
      ),
    );
    expect(await f.store.walk('wide')).toEqual([{ path: '(more entries than a skill holds)', kind: 'directory' }]);
  });

  test('walk of a name that is no folder name finds nothing', async () => {
    const f = await fixture();
    expect(await f.store.walk('../x')).toEqual([]);
  });
});

describe('the list of what was installed is read as a claim, never trusted', () => {
  const remember = async (f: Awaited<ReturnType<typeof fixture>>, name: string, text: string) => {
    await mkdir(join(f.installed, '_files'), { recursive: true });
    await writeFile(join(f.installed, '_files', name), text);
  };

  test('text that is not JSON, JSON that is not a list, and a missing list all name no paths', async () => {
    const f = await fixture();
    await remember(f, 'broken', '{not json');
    await remember(f, 'object', '{"a":1}');
    expect(await f.store.paths('broken')).toEqual([]);
    expect(await f.store.paths('object')).toEqual([]);
    expect(await f.store.paths('missing')).toEqual([]);
    expect(await f.store.paths('../x')).toEqual([]);
  });

  test('a list keeps the plain skill paths and drops everything that could leave the folder', async () => {
    const f = await fixture();
    await remember(f, 'tampered', JSON.stringify(['SKILL.md', 'a/b.txt', '../escape', '/etc/passwd', 'a//b', 7, null]));
    expect(await f.store.paths('tampered')).toEqual(['SKILL.md', 'a/b.txt']);
  });
});

describe('one installed file is read back as bytes', () => {
  test('a plain file is its bytes, a folder or a missing file or a path that climbs is nothing', async () => {
    const f = await fixture();
    await f.store.install('review', SKILL);
    expect(new TextDecoder().decode(await f.store.read('review', 'scripts/run.sh'))).toBe('run\n');
    expect(await f.store.read('review', 'scripts')).toBeUndefined();
    expect(await f.store.read('review', 'missing.md')).toBeUndefined();
    expect(await f.store.read('review', '../review/SKILL.md')).toBeUndefined();
    expect(await f.store.read('../x', 'SKILL.md')).toBeUndefined();
  });
});

describe('a create-only install never replaces what is already there', () => {
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  type Port = ConstructorParameters<typeof SkillStore>[0];
  const noRoots = { share: () => Promise.reject(new Error('not shared here')) };
  /** The real state port with some calls replaced, so a failure the disk will not make on demand can be made. */
  const storeWith = (f: Fixture, over: Partial<Port>) => new SkillStore({ ...f.port, ...over } as Port, noRoots);

  test('a folder that is not there is made, filled and remembered, so a later install can replace it', async () => {
    const f = await fixture();
    await f.store.install('review', SKILL, { createOnly: true });
    expect(await readFile(join(f.installed, 'review', 'scripts', 'run.sh'), 'utf8')).toBe('run\n');
    expect(await f.store.paths('review')).toEqual(['SKILL.md', 'scripts/run.sh']);
    await f.store.install('review', [{ path: 'SKILL.md', content: 'v2\n' }]);
    expect(await readFile(join(f.installed, 'review', 'SKILL.md'), 'utf8')).toBe('v2\n');
  });

  test('a folder that is already there is left exactly as it is and the install says so', async () => {
    const f = await fixture();
    await mkdir(join(f.installed, 'hand'), { recursive: true });
    await writeFile(join(f.installed, 'hand', 'SKILL.md'), 'hand');
    const refused = await f.store.install('hand', SKILL, { createOnly: true }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(InstalledSkillExists);
    expect(refused).toBeInstanceOf(InstalledSkillRefused);
    expect((refused as Error).name).toBe('InstalledSkillExists');
    expect((refused as Error).message).toBe('hand is already installed here, so it was left as it is.');
    expect(await readFile(join(f.installed, 'hand', 'SKILL.md'), 'utf8')).toBe('hand');
    expect(await f.store.walk('hand')).toEqual([{ path: 'SKILL.md', kind: 'file' }]);
    expect(await f.store.paths('hand')).toEqual([]);
  });

  test('a file or a link at the name is a thing there too, and is left alone', async () => {
    const f = await fixture();
    await mkdir(f.installed, { recursive: true });
    await writeFile(join(f.installed, 'afile'), 'x');
    await expect(f.store.install('afile', SKILL, { createOnly: true })).rejects.toBeInstanceOf(InstalledSkillExists);
    expect(await readFile(join(f.installed, 'afile'), 'utf8')).toBe('x');
  });

  test('a make that fails for another reason is that failure, not "already installed"', async () => {
    const f = await fixture();
    const failure = new Error('disk is full');
    const store = storeWith(f, { createPrivateDirectory: () => Promise.reject(failure) });
    await expect(store.install('review', SKILL, { createOnly: true })).rejects.toBe(failure);
    expect(await f.store.tree('review')).toBeUndefined();
  });

  test('a look at the folder that itself fails is not taken for "already installed" either', async () => {
    const f = await fixture();
    const failure = new Error('cannot make it');
    const store = storeWith(f, {
      createPrivateDirectory: () => Promise.reject(failure),
      stat: () => Promise.reject(new Error('cannot look')),
    });
    await expect(store.install('review', SKILL, { createOnly: true })).rejects.toBe(failure);
  });

  test('a write that fails part-way removes what this install wrote and throws that failure', async () => {
    const f = await fixture();
    const failure = new Error('write failed');
    let writes = 0;
    const store = storeWith(f, {
      write: async (...args) => {
        writes += 1;
        // The index lands, then the first file fails.
        if (writes === 2) throw failure;
        return await f.port.write(...args);
      },
    });
    await expect(store.install('review', SKILL, { createOnly: true })).rejects.toBe(failure);
    expect(await f.store.holds('review')).toBe(false);
    expect(await f.store.paths('review')).toEqual([]);
  });

  test('a clean-up that fails too still throws the first failure', async () => {
    const f = await fixture();
    const failure = new Error('write failed');
    const store = storeWith(f, {
      write: () => Promise.reject(failure),
      read: () => Promise.reject(new Error('read failed')),
    });
    await expect(store.install('review', SKILL, { createOnly: true })).rejects.toBe(failure);
  });
});

describe('a stamped folder is replaced only while it still holds what the import wrote', () => {
  const STAMPED = [
    { path: 'SKILL.md', content: '---\nname: review\n---\nreview\n' },
    { path: 'b/two.md', content: 'two' },
    { path: 'a.md', content: 'one' },
  ];
  const unchanged = { stamp: true, onlyIfUnchangedSinceImport: true } as const;

  async function stamped() {
    const f = await fixture();
    await f.store.install('review', STAMPED, { createOnly: true, stamp: true });
    return f;
  }

  test('a create-only install can stamp the folder, and the stamp says it is unchanged', async () => {
    const f = await stamped();
    expect(await f.store.unchangedSinceImport('review')).toBe(true);
  });

  test('a replacing install of an untouched folder goes ahead and stamps what it wrote', async () => {
    const f = await stamped();
    await f.store.install('review', [{ path: 'SKILL.md', content: 'v2\n' }], unchanged);
    expect(await readFile(join(f.installed, 'review', 'SKILL.md'), 'utf8')).toBe('v2\n');
    expect(await f.store.walk('review')).toEqual([{ path: 'SKILL.md', kind: 'file' }]);
    expect(await f.store.unchangedSinceImport('review')).toBe(true);
  });

  test('the same files in a different order stamp the same folder (the digest is in path order)', async () => {
    const f = await stamped();
    await f.store.install('review', [...STAMPED].reverse(), unchanged);
    expect(await f.store.unchangedSinceImport('review')).toBe(true);
  });

  test('a file edited since the import refuses the replacement with InstalledSkillChanged and writes nothing', async () => {
    const f = await stamped();
    await writeFile(join(f.installed, 'review', 'a.md'), 'edited by hand');
    const refused = await f.store.install('review', [{ path: 'SKILL.md', content: 'v2\n' }], unchanged).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(InstalledSkillChanged);
    expect(refused).toBeInstanceOf(InstalledSkillRefused);
    expect((refused as Error).name).toBe('InstalledSkillChanged');
    expect((refused as Error).message).toBe('review was changed after the import wrote it, so it was left as it is.');
    expect(await readFile(join(f.installed, 'review', 'a.md'), 'utf8')).toBe('edited by hand');
    expect(await readFile(join(f.installed, 'review', 'SKILL.md'), 'utf8')).toBe('---\nname: review\n---\nreview\n');
    expect(await f.store.paths('review')).toEqual(['SKILL.md', 'b/two.md', 'a.md']);
  });

  test('a file added, a file deleted or a link in place of a file is a change too', async () => {
    const added = await stamped();
    await writeFile(join(added.installed, 'review', 'extra.md'), 'x');
    expect(await added.store.unchangedSinceImport('review')).toBe(false);

    const deleted = await stamped();
    await rm(join(deleted.installed, 'review', 'a.md'));
    expect(await deleted.store.unchangedSinceImport('review')).toBe(false);

    const linked = await stamped();
    await rm(join(linked.installed, 'review', 'a.md'));
    await symlink(join(linked.installed, 'review', 'SKILL.md'), join(linked.installed, 'review', 'a.md'));
    expect(await linked.store.unchangedSinceImport('review')).toBe(false);
  });

  test('a file that cannot be read back is a change (the folder is not what the import wrote)', async () => {
    const f = await stamped();
    const store = new SkillStore(
      { ...f.port, stat: () => Promise.reject(new Error('stat failed')) } as ConstructorParameters<
        typeof SkillStore
      >[0],
      { share: () => Promise.reject(new Error('no share')) },
    );
    expect(await store.unchangedSinceImport('review')).toBe(false);
  });

  test('a folder the import never stamped, an emptied one and a name that is no folder are not unchanged', async () => {
    const f = await fixture();
    await f.store.install('plain', SKILL, { createOnly: true });
    expect(await f.store.unchangedSinceImport('plain')).toBe(false);
    expect(await f.store.unchangedSinceImport('missing')).toBe(false);
    expect(await f.store.unchangedSinceImport('..')).toBe(false);
    await f.port.write(SKILLS_INSTALLED_STATE, 'digest', '_written/empty');
    expect(await f.store.unchangedSinceImport('empty')).toBe(false);
  });

  test('a stamp that cannot be read is no stamp, and a stamp held as bytes is read as its text', async () => {
    const f = await stamped();
    const failing = new SkillStore(
      { ...f.port, read: () => Promise.reject(new Error('read failed')) } as ConstructorParameters<
        typeof SkillStore
      >[0],
      { share: () => Promise.reject(new Error('no share')) },
    );
    expect(await failing.unchangedSinceImport('review')).toBe(false);

    const asBytes = new SkillStore(
      {
        ...f.port,
        read: async (...args: Parameters<typeof f.port.read>) => {
          const read = await f.port.read(...args);
          return read.ok && typeof read.value === 'string' && args[1]?.startsWith('_written/') === true
            ? { ...read, value: new TextEncoder().encode(read.value) }
            : read;
        },
      } as ConstructorParameters<typeof SkillStore>[0],
      { share: () => Promise.reject(new Error('no share')) },
    );
    expect(await asBytes.unchangedSinceImport('review')).toBe(true);
  });

  test('removing the whole skill forgets its stamp too', async () => {
    const f = await stamped();
    await f.store.uninstall('review');
    expect(await f.store.unchangedSinceImport('review')).toBe(false);
  });
});
