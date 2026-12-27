import { afterEach, describe, expect, test } from 'bun:test';
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type FencedPath,
  type FerretId,
  type Redaction,
  type RedactionScope,
  WORKTREE_GIT_READS,
} from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { platformRootPinner } from '../../../../../../kernel/host/adapters/pinned/index.ts';
import { bunSpawn } from '../../../../../../kernel/host/adapters/process.ts';
import { restrictSpawn } from '../../../../../../kernel/host/permissions.ts';
import { PinRegistry } from '../../../../../../kernel/host/pins.ts';
import { KernelGitRunner } from '../../../../../daemon/adapters/git/runner.ts';
import { projectFileMember, RunnerSessionGit } from '../../../../../daemon/adapters/session/filesystem/index.ts';
import { KernelSessionRootPinner } from '../../../../../daemon/adapters/session/filesystem/kernel-root-pinner.ts';
import { MAX_FILE_BYTES, SessionFilesystem } from '../../../../../daemon/lib/session/filesystem/index.ts';
import manifest from '../../../../../manifest.ts';
import { FakeSessionGit } from '../../../../unit/daemon/session/filesystem/support.ts';
import { setupGit } from '../../support/repository.ts';

/**
 * Projects' file reader over the REAL kernel `imports` root and a real disk (the safety rows of &F14336): what a person may
 * read below a registered project folder, and what the file browser's own service refuses there. Only Git's answers (but for the
 * last rows, which ask the real Git through the kernel's own gate) and the vault are stand-ins; the pin, the descriptor walk, the link and hard-link checks and the path policy are the real ones.
 */
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

/** The reader as Ferrets hands it to Projects: through the member, so what a test reads is what the port carries. */
const projectFileReader = (deps: Parameters<typeof projectFileMember>[1]) => {
  const member = projectFileMember('projects', deps).readProjectFileAsPerson;
  if (member === undefined) throw new Error('the member is absent for projects');
  return member;
};

const scope: RedactionScope = { text: text => text, cells: grid => grid, lines: lines => lines };
const redaction: Pick<Redaction, 'read'> = { read: async fn => await fn(scope) };

async function world() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-project-read-`));
  parents.push(parent);
  const home = join(parent, 'home');
  const project = join(home, 'work', 'shop');
  const stateHome = join(parent, 'fy-home');
  const outside = join(parent, 'outside');
  await mkdir(join(project, 'src'), { recursive: true });
  await mkdir(join(stateHome, 'state'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(project, 'src', 'a.txt'), 'hello');
  await writeFile(join(project, 'README.md'), 'readme');
  await writeFile(join(outside, 'x.txt'), 'outside');
  await writeFile(join(stateHome, 'api-token'), 'fy_admin_fixture');
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: stateHome, plugin: 'ferrets', worktrees: `${stateHome}-w` },
    ['imports'],
    () => undefined,
    { pins: new PinRegistry(() => platformRootPinner()) },
  );
  const read = projectFileReader({
    roots,
    git: new FakeSessionGit({}),
    redaction,
    nowMs: () => Date.now(),
    home: () => home,
  });
  /** What a read came to: the served body, or the refusal's status and code. */
  const attempt = async (folder: string, path: string, byFerret?: boolean) => {
    try {
      return { served: (await read(folder, path, byFerret)) as Record<string, unknown> };
    } catch (error) {
      const failure = error as { status?: number; code?: string; message: string };
      return { refused: [failure.status, failure.code] as const };
    }
  };
  return { parent, home, project, stateHome, outside, attempt, roots };
}

describe('a person reads one file below a project folder, over a real disk', () => {
  test('a plain file is served as text with no version and no edit offer', async () => {
    const w = await world();
    const got = await w.attempt(w.project, 'src/a.txt');
    expect(got.served).toBeDefined();
    expect(got.served?.content).toBe('hello');
    expect(got.served?.version).toBeUndefined();
    expect(got.served?.readOnly).toBeUndefined();
  });

  test('a call that a ferret made is refused before anything is opened', async () => {
    const w = await world();
    expect(await w.attempt(w.project, 'src/a.txt', true)).toEqual({ refused: [403, 'person_only'] });
  });

  test('a link that leads out of the folder is refused, whether the leaf or a folder on the way is the link', async () => {
    const w = await world();
    await symlink(join(w.outside, 'x.txt'), join(w.project, 'leak.txt'));
    await symlink(w.outside, join(w.project, 'leakdir'));
    expect((await w.attempt(w.project, 'leak.txt')).served).toBeUndefined();
    expect((await w.attempt(w.project, 'leakdir/x.txt')).served).toBeUndefined();
  });

  test('a folder swapped for a link between the look and the read is refused, and nothing is read', async () => {
    const w = await world();
    expect((await w.attempt(w.project, 'src/a.txt')).served).toBeDefined();
    await rename(w.project, `${w.project}-moved`);
    await symlink(w.outside, w.project);
    await writeFile(join(w.outside, 'a.txt'), 'planted');
    await mkdir(join(w.outside, 'src'));
    await writeFile(join(w.outside, 'src', 'a.txt'), 'planted');
    const got = await w.attempt(w.project, 'src/a.txt');
    expect(got.served).toBeUndefined();
  });

  test('a project that holds Ferretry’s own home: its files give no bytes, and a second name of a state file is refused', async () => {
    const w = await world();
    const inside = join(w.project, 'fy-home');
    await rename(w.stateHome, inside);
    const roots = rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      { home: inside, plugin: 'ferrets', worktrees: `${inside}-w` },
      ['imports'],
      () => undefined,
      { pins: new PinRegistry(() => platformRootPinner()) },
    );
    const read = projectFileReader({
      roots,
      git: new FakeSessionGit({}),
      redaction,
      nowMs: () => Date.now(),
      home: () => w.home,
    });
    await link(join(inside, 'api-token'), join(w.project, 'second-name'));
    const state = await read(w.project, 'fy-home/api-token').then(
      body => ({ served: body }),
      (error: unknown) => ({ refused: (error as { code?: string }).code }),
    );
    const second = await read(w.project, 'second-name').then(
      body => ({ served: body }),
      (error: unknown) => ({ refused: (error as { code?: string }).code }),
    );
    expect(state).not.toHaveProperty('served');
    expect(second).not.toHaveProperty('served');
  });

  test('the denied names (.git, .env) and a path that climbs give no bytes', async () => {
    const w = await world();
    await mkdir(join(w.project, '.git'));
    await writeFile(join(w.project, '.git', 'config'), '[core]');
    await writeFile(join(w.project, '.env'), 'TOKEN=abc');
    for (const path of ['.git/config', '.env', '../outside/x.txt', 'src/../../outside/x.txt']) {
      const got = await w.attempt(w.project, path);
      expect([path, got.served?.content]).toEqual([path, undefined]);
    }
  });

  test('a folder, a missing file and a trailing slash are plain refusals, not a crash', async () => {
    const w = await world();
    for (const path of ['src', 'src/', 'nope.txt']) {
      const got = await w.attempt(w.project, path);
      expect(got.served?.content).toBeUndefined();
      expect(got.refused?.[0]).toBeGreaterThanOrEqual(400);
      expect(got.refused?.[0]).toBeLessThan(500);
    }
  });

  test('a binary file and a file over the size limit answer with a flag and no bytes', async () => {
    const w = await world();
    await writeFile(join(w.project, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255, 254]));
    await writeFile(join(w.project, 'big.txt'), Buffer.alloc(5 * 1024 * 1024, 'a'));
    const binary = await w.attempt(w.project, 'blob.bin');
    const big = await w.attempt(w.project, 'big.txt');
    expect([binary.served?.binary, binary.served?.content, binary.served?.base64]).toEqual([
      true,
      undefined,
      undefined,
    ]);
    expect([big.served?.tooLarge, big.served?.content, big.served?.base64]).toEqual([true, undefined, undefined]);
  });

  test('only the projects plugin has the member; any other plugin finds it absent', async () => {
    const w = await world();
    const deps = {
      roots: rootsPortFor(
        nodeFs(() => crypto.randomUUID()),
        { home: w.stateHome, plugin: 'ferrets', worktrees: `${w.stateHome}-w` },
        ['imports'],
        () => undefined,
        {
          pins: new PinRegistry(() => platformRootPinner()),
        },
      ),
      git: new FakeSessionGit({}),
      redaction,
      nowMs: () => Date.now(),
      home: () => w.home,
    };
    expect(typeof projectFileMember('projects', deps).readProjectFileAsPerson).toBe('function');
    for (const other of ['conversation', 'mcp', 'pulls', 'Projects', 'projects ', '']) {
      expect(projectFileMember(other, deps)).toEqual({});
    }
  });
});

describe('the read is bounded before the bytes are taken', () => {
  test('a file that grows between the look and the read serves what the look measured, never more than the cap', async () => {
    const w = await world();
    const file = join(w.project, 'src', 'a.txt');
    const filesystem = new SessionFilesystem(
      new KernelSessionRootPinner(w.roots.root('imports', { subfolder: w.project, within: dirname(w.project) })),
      new FakeSessionGit({}),
      () => Date.now(),
      w.home,
    );
    const answer = await filesystem
      .readFile(w.project, 'src/a.txt', {
        maxBytes: MAX_FILE_BYTES,
        // The file is judged and open; it now grows to twice the cap, before a byte is read.
        afterValidation: async () => {
          await writeFile(file, 'x'.repeat(2 * MAX_FILE_BYTES));
        },
      })
      .then(
        view => ({ view }),
        (error: unknown) => ({ error: error as { code?: string } }),
      );
    // Either the service saw the change and refused, or it served only what the look measured: never the grown bytes.
    if ('error' in answer) expect(answer.error.code).toBe('not_found');
    else expect((answer.view.content ?? '').length).toBeLessThanOrEqual(5);
  });
});

/**
 * The reader with the REAL Git, started by the kernel's gate with exactly the reads this package's manifest declares; `view` is a ferret's
 * file view of the same folder, held through its `work` root.
 */
async function realGitWorld(readOnlySpawn: Parameters<typeof restrictSpawn>[6] = manifest.permissions.readOnlySpawn) {
  const w = await world();
  const pins = new PinRegistry(() => platformRootPinner());
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: w.stateHome, plugin: 'ferrets', worktrees: `${w.stateHome}-w` },
    ['imports', 'work'],
    () => ({
      folderOf: () => w.project as FencedPath,
      check: (_ferret, path) => (path.startsWith(w.project) ? ok(path as FencedPath) : err('outside')),
    }),
    { pins },
  );
  const spawn = restrictSpawn(
    'ferrets',
    ['git'],
    bunSpawn({ PATH: process.env.PATH ?? '', HOME: w.home }),
    undefined,
    pins,
    undefined,
    readOnlySpawn,
  );
  const git = new RunnerSessionGit(new KernelGitRunner(spawn as ConstructorParameters<typeof KernelGitRunner>[0]), {
    withScratch: async () => {
      throw new Error('one file read makes no diff');
    },
  });
  const read = projectFileReader({ roots, git, redaction, nowMs: () => Date.now(), home: () => w.home });
  const view = new SessionFilesystem(
    new KernelSessionRootPinner(roots.root('work', { ferret: 'f1' as FerretId })),
    git,
    () => Date.now(),
    w.home,
  );
  return { ...w, read, view };
}

async function asRepository(folder: string): Promise<void> {
  await setupGit(folder, 'init', '-b', 'main', '--quiet');
  await writeFile(join(folder, '.gitignore'), '*.log\nbuild/\n');
  await writeFile(join(folder, 'run.log'), 'kept closed');
  await mkdir(join(folder, 'build'));
  await writeFile(join(folder, 'build', 'NOTES.md'), 'kept closed');
}

describe('the real Git, through the reads the manifest declares', () => {
  test('a plain folder and a repository open their files, with and without a commit, from the top and from below', async () => {
    const w = await realGitWorld();
    expect((await w.read(w.project, 'README.md')).content).toBe('readme');
    await asRepository(w.project);
    expect((await w.read(w.project, 'README.md')).content).toBe('readme');
    await setupGit(w.project, 'add', '.');
    await setupGit(w.project, 'commit', '-qm', 'seed');
    expect((await w.read(w.project, 'README.md')).content).toBe('readme');
    expect((await w.read(join(w.project, 'src'), 'a.txt')).content).toBe('hello');
  });

  test('an ignored file stays closed, and the reason says Git ignores it without a line of the ignore file', async () => {
    const w = await realGitWorld();
    await asRepository(w.project);
    const log = await w.read(w.project, 'run.log');
    expect([log.ignored, log.content, log.rule]).toEqual([true, undefined, 'Git ignores it']);
    const inside = await w.read(w.project, 'build/NOTES.md');
    expect([inside.ignored, inside.content]).toEqual([true, undefined]);
  });

  test('with the worktree reads alone every file stays closed: the gate decides, not the reader', async () => {
    const w = await realGitWorld(WORKTREE_GIT_READS);
    const readme = await w.read(w.project, 'README.md');
    expect([readme.ignored, readme.content]).toEqual([true, undefined]);
  });

  /** A project folder that is no repository, above two: `shop` (its own ignores) and `site`, which holds a third inside, `site/lib/kit`. */
  async function aboveTwo() {
    const w = await realGitWorld();
    for (const name of ['shop', 'site', 'site/lib/kit']) {
      const folder = join(w.project, name);
      await mkdir(folder, { recursive: true });
      await asRepository(folder);
      await writeFile(join(folder, 'README.md'), `readme of ${name}`);
      await writeFile(join(folder, 'DIARY.md'), 'kept closed');
      await writeFile(join(folder, '.gitignore'), '*.log\nbuild/\nDIARY.md\n');
    }
    return w;
  }

  test('in a folder above its repositories each one keeps its own ignored files closed, in the project and in a ferret’s view', async () => {
    const w = await aboveTwo();
    for (const name of ['shop', 'site', 'site/lib/kit']) {
      expect((await w.read(w.project, `${name}/README.md`)).content).toBe(`readme of ${name}`);
      expect((await w.view.readFile(w.project, `${name}/README.md`)).content).toBe(`readme of ${name}`);
      for (const closed of ['run.log', 'build/NOTES.md', 'DIARY.md']) {
        const path = `${name}/${closed}`;
        const read = await w.read(w.project, path);
        const seen = await w.view.readFile(w.project, path, { ignoredMarkdown: true });
        expect([path, read.ignored, read.content, read.rule]).toEqual([path, true, undefined, 'Git ignores it']);
        expect([path, seen.ignored, seen.content]).toEqual([path, true, undefined]);
      }
    }
    expect((await w.read(w.project, 'README.md')).content).toBe('readme');
    const listed = await w.view.list(w.project, 'shop');
    expect(listed.entries.filter(entry => entry.ignored === true).map(entry => entry.name)).toEqual([
      'build',
      'DIARY.md',
      'run.log',
    ]);
    await expect(w.view.list(w.project, 'shop/build')).rejects.toMatchObject({ code: 'ignored' });
  });

  test('a repository that another one ignores as a whole stays closed', async () => {
    const w = await aboveTwo();
    await writeFile(join(w.project, 'site', '.gitignore'), 'lib/kit\n');
    expect((await w.read(w.project, 'site/lib/kit/README.md')).content).toBeUndefined();
    expect((await w.read(w.project, 'site/README.md')).content).toBe('readme of site');
  });

  test('a submodule opens its files and keeps its own ignored ones closed', async () => {
    const w = await realGitWorld();
    const source = join(w.outside, 'kit');
    await mkdir(source);
    await asRepository(source);
    await writeFile(join(source, 'a.txt'), 'kit');
    await setupGit(source, 'add', '.');
    await setupGit(source, 'commit', '-qm', 'seed');
    await asRepository(w.project);
    await setupGit(w.project, '-c', 'protocol.file.allow=always', 'submodule', 'add', '--quiet', source, 'vendor/kit');
    await writeFile(join(w.project, 'vendor', 'kit', 'run.log'), 'kept closed');
    expect((await w.read(w.project, 'vendor/kit/a.txt')).content).toBe('kit');
    expect((await w.view.readFile(w.project, 'vendor/kit/a.txt')).content).toBe('kit');
    const closed = await w.read(w.project, 'vendor/kit/run.log');
    expect([closed.ignored, closed.content]).toEqual([true, undefined]);
    // A link into the submodule puts names inside and outside it into one question: both answers are kept.
    await symlink(join('vendor', 'kit', 'a.txt'), join(w.project, 'linked'));
    const listed = await w.view.list(w.project, '');
    expect(listed.entries.filter(entry => entry.ignored === true).map(entry => entry.name)).toEqual([
      'build',
      'run.log',
    ]);
  });

  test('what the outer repository ignores by name stays closed in a repository inside it, too', async () => {
    const w = await realGitWorld();
    await asRepository(w.project);
    await writeFile(join(w.project, '.gitignore'), '*.dump\n');
    const inner = join(w.project, 'inner');
    await mkdir(inner);
    await asRepository(inner);
    await writeFile(join(inner, 'shop.dump'), 'kept closed');
    await writeFile(join(inner, 'a.txt'), 'inner');
    expect((await w.read(w.project, 'inner/a.txt')).content).toBe('inner');
    const read = await w.read(w.project, 'inner/shop.dump');
    const seen = await w.view.readFile(w.project, 'inner/shop.dump');
    expect([read.ignored, read.content, seen.ignored, seen.content]).toEqual([true, undefined, true, undefined]);
  });

  test('a border that cannot be judged keeps its files closed: a .git Git does not know, and one that is a link', async () => {
    const w = await realGitWorld();
    await mkdir(join(w.project, 'src', '.git'));
    const empty = await w.read(w.project, 'src/a.txt');
    expect([empty.ignored, empty.content]).toEqual([true, undefined]);
    await rm(join(w.project, 'src', '.git'), { recursive: true });
    expect((await w.read(w.project, 'src/a.txt')).content).toBe('hello');
    await symlink(w.outside, join(w.project, 'src', '.git'));
    const linked = await w.read(w.project, 'src/a.txt');
    expect([linked.ignored, linked.content]).toEqual([true, undefined]);
  });
});
