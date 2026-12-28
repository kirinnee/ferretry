import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { err, ok } from '@ferretry/std';
import type { FencedPath, WorkFolders } from '../../../contract/bound.ts';
import type { FerretId } from '../../../contract/ids.ts';
import type { SpawnPort } from '../../../contract/ports.ts';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { platformRootPinner } from '../../../host/adapters/pinned/index.ts';
import { bunSpawn } from '../../../host/adapters/process.ts';
import { restrictSpawn } from '../../../host/permissions.ts';
import { PinRegistry } from '../../../host/pins.ts';
import { rootsPortFor } from '../../../host/roots.ts';
import {
  HARDENED_GIT_ARGUMENTS,
  MOVE_SOURCE_GIT_READS,
  WORKTREE_GIT_READS,
} from '../../../contract/git-read-permissions.ts';
import { gitCommandIndex } from '../../../host/git-read-paths.ts';
import type { ReadOnlySpawnEntry } from '../../../manifest/read-only-spawn.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function fixture(
  access: 'read' | 'write' | 'undetermined',
  readOnlySpawn?: readonly ReadOnlySpawnEntry[],
  through: (base: SpawnPort) => SpawnPort = base => base,
) {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-pin-write-`));
  parents.push(parent);
  const home = `${parent}/home`;
  const folder = `${parent}/folder`;
  await mkdir(home);
  await mkdir(folder);
  await writeFile(`${folder}/kept.txt`, 'original\n');
  const pins = new PinRegistry(() => platformRootPinner());
  const work: WorkFolders = {
    folderOf: () => folder as FencedPath,
    check: (_ferret, path) => (path.startsWith(folder) ? ok(path as FencedPath) : err('outside')),
  };
  // The read-only capability declares ONLY imports, with no work or other writable root.
  const roots = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home, plugin: 'ferrets', worktrees: `${parent}/worktrees` },
    access === 'write' ? ['work'] : ['imports'],
    () => work,
    { pins },
  );
  const root =
    access === 'write'
      ? roots.root('work', { ferret: 'f1' as FerretId })
      : roots.root('imports', { subfolder: folder });
  const resolved = root.resolve('.');
  if (!resolved.ok) throw new Error(resolved.error);
  const held = access === 'undetermined' ? await pins.pin('ferrets', folder) : await root.pin(resolved.value);
  const spawn = restrictSpawn(
    'ferrets',
    ['sh', 'cat', 'git'],
    through(bunSpawn({ PATH: process.env.PATH ?? '', HOME: home })),
    undefined,
    pins,
    undefined,
    readOnlySpawn,
  );
  return { parent, folder, held, spawn, pins };
}

const mutate = ['-c', 'printf changed > kept.txt; printf new > created.txt'];
const gitEnv = { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
async function invoke(
  spawn: SpawnPort,
  method: 'run' | 'runBytes' | 'start',
  cwd: Awaited<ReturnType<typeof fixture>>['held']['policyCwd'],
) {
  if (method === 'start') {
    const child = spawn.start('sh', mutate, { cwd });
    await child.exited;
  } else {
    await spawn[method]('sh', mutate, { cwd });
  }
}

describe('SEC-K1: a pinned program needs the root’s write authority', () => {
  for (const method of ['run', 'runBytes', 'start'] as const) {
    for (const extra of ['trace', 'config'] as const) {
      test(`SEC-K1b: ${method} undeclared Git ${extra} environment refuses before a read writes`, async () => {
        const f = await fixture('read', WORKTREE_GIT_READS);
        try {
          const env = {
            ...gitEnv,
            ...(extra === 'trace'
              ? { GIT_TRACE: `${f.folder}/trace.log` }
              : { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.pager', GIT_CONFIG_VALUE_0: 'injected' }),
          };
          const call = async () => {
            const result = f.spawn[method]('git', [...HARDENED_GIT_ARGUMENTS, 'rev-parse', '--is-inside-work-tree'], {
              cwd: f.held.policyCwd,
              env,
            });
            if ('exited' in result) await result.exited;
            else await result;
          };
          const refused = await call().then(
            () => undefined,
            error => error,
          );
          expect(await readdir(f.folder)).toEqual(['kept.txt']);
          expect(refused).toMatchObject({ code: 'pin_write_required' });
        } finally {
          await f.held.close();
        }
      });
    }
  }

  describe('SEC-K1b: a linked checkout reads its git metadata only through an exact pair of held pins', () => {
    async function linked() {
      const f = await fixture('read', WORKTREE_GIT_READS);
      const setup = bunSpawn({ PATH: process.env.PATH ?? '', HOME: `${f.parent}/home` });
      const git = async (cwd: string, ...args: string[]) => {
        expect((await setup.run('git', args, { cwd: cwd as FencedPath })).exitCode).toBe(0);
      };
      const main = `${f.parent}/main`;
      const checkout = `${f.parent}/linked`;
      await mkdir(main);
      await git(main, 'init', '-b', 'main');
      await writeFile(`${main}/a.txt`, 'a\n');
      await git(main, 'add', 'a.txt');
      await git(main, '-c', 'user.name=F', '-c', 'user.email=f@example.test', 'commit', '-m', 'fixture');
      await git(main, 'worktree', 'add', '-b', 'feat', checkout);
      await writeFile(`${checkout}/untracked.txt`, 'u\n');
      const metadataDirectory = `${main}/.git/worktrees/linked`;
      const cwd = await f.pins.pin('ferrets', checkout, undefined, 'read');
      const gitDirectory = await f.pins.pin('ferrets', metadataDirectory, undefined, 'read');
      const commonDirectory = await f.pins.pin('ferrets', `${main}/.git`, undefined, 'read');
      const args = [
        ...HARDENED_GIT_ARGUMENTS,
        `--git-dir=${metadataDirectory}`,
        '--work-tree=.',
        'status',
        '--porcelain=v2',
        '-z',
        '--untracked-files=all',
        '--ignored=matching',
        '--ignore-submodules=all',
      ];
      const close = async () => {
        await commonDirectory.close();
        await gitDirectory.close();
        await cwd.close();
        await f.held.close();
      };
      return { f, main, metadataDirectory, cwd, gitDirectory, commonDirectory, args, close };
    }
    const attempt = async (spawn: SpawnPort, args: readonly string[], options: object) =>
      await spawn.runBytes('git', args, { env: gitEnv, ...options }).then(
        result => result,
        error => error,
      );

    test('the pair makes a linked checkout readable again', async () => {
      const w = await linked();
      try {
        const result = await attempt(w.f.spawn, w.args, {
          cwd: w.cwd.policyCwd,
          gitMetadata: { gitDirectory: w.gitDirectory.policyCwd, commonDirectory: w.commonDirectory.policyCwd },
        });
        expect(result).toMatchObject({ exitCode: 0 });
        expect(new TextDecoder().decode(result.stdout)).toContain('untracked.txt');
      } finally {
        await w.close();
      }
    });

    test('without the pair, or with a pair that is not the named directory, the read is refused', async () => {
      const w = await linked();
      try {
        expect(await attempt(w.f.spawn, w.args, { cwd: w.cwd.policyCwd })).toMatchObject({
          code: 'pin_write_required',
        });
        const other = [...w.args];
        other[HARDENED_GIT_ARGUMENTS.length] = `--git-dir=${w.main}/.git`;
        expect(
          await attempt(w.f.spawn, other, {
            cwd: w.cwd.policyCwd,
            gitMetadata: { gitDirectory: w.gitDirectory.policyCwd, commonDirectory: w.commonDirectory.policyCwd },
          }),
        ).toMatchObject({ code: 'pin_write_required' });
        // The common handle must be the directory the git directory's commondir names.
        expect(
          await attempt(w.f.spawn, w.args, {
            cwd: w.cwd.policyCwd,
            gitMetadata: { gitDirectory: w.gitDirectory.policyCwd, commonDirectory: w.cwd.policyCwd },
          }),
        ).toMatchObject({ code: 'pin_write_required' });
        // A handle another plugin minted is not this plugin's.
        const foreign = await w.f.pins.pin('someone-else', w.metadataDirectory, undefined, 'read');
        try {
          expect(
            await attempt(w.f.spawn, w.args, {
              cwd: w.cwd.policyCwd,
              gitMetadata: { gitDirectory: foreign.policyCwd, commonDirectory: w.commonDirectory.policyCwd },
            }),
          ).toMatchObject({ code: 'pin_write_required' });
        } finally {
          await foreign.close();
        }
      } finally {
        await w.close();
      }
    });

    test('a metadata directory renamed away after it was held is refused', async () => {
      const w = await linked();
      try {
        await rename(w.metadataDirectory, `${w.metadataDirectory}-moved`);
        await mkdir(w.metadataDirectory);
        expect(
          await attempt(w.f.spawn, w.args, {
            cwd: w.cwd.policyCwd,
            gitMetadata: { gitDirectory: w.gitDirectory.policyCwd, commonDirectory: w.commonDirectory.policyCwd },
          }),
        ).toMatchObject({ code: 'pin_write_required' });
      } finally {
        await w.close();
      }
    });
  });

  test('SEC-K1b: Git global paths stay inside the pin, including after symlinks and chained -C', async () => {
    const f = await fixture('read', WORKTREE_GIT_READS);
    const setup = bunSpawn({ PATH: process.env.PATH ?? '', HOME: `${f.parent}/home` });
    try {
      const outside = `${f.parent}/folder-other`;
      const inside = `${f.folder}/repo`;
      for (const folder of [outside, inside]) {
        await mkdir(folder);
        expect((await setup.run('git', ['init', '-b', 'main', folder])).exitCode).toBe(0);
      }
      await mkdir(`${outside}/deep`);
      expect((await setup.run('git', ['init', '-b', 'main', `${outside}/repo`])).exitCode).toBe(0);
      await symlink(outside, `${f.folder}/escape`);
      await symlink(`${outside}/deep`, `${f.folder}/deep-link`);
      await symlink(inside, `${f.folder}/local`);
      const attempts = [
        { prefix: [`--git-dir=${outside}/.git`, '--work-tree=.'], allowed: false },
        { prefix: ['--git-dir=../folder-other/.git', '--work-tree=.'], allowed: false },
        { prefix: ['--git-dir=escape/.git', '--work-tree=.'], allowed: false },
        { prefix: ['--git-dir=deep-link/../repo/.git', '--work-tree=.'], allowed: false },
        { prefix: ['--git-dir=repo/.git', '--work-tree=.'], allowed: true },
        { prefix: ['--git-dir=local/.git', '--work-tree=.'], allowed: true },
        { prefix: ['--git-dir=missing/.git', '--work-tree=.'], allowed: false },
        { prefix: ['--git-dir', `${outside}/.git`, '--work-tree', '.'], allowed: false },
        { prefix: ['--git-dir=repo/.git', '--work-tree', outside], allowed: false },
        { prefix: ['--git-dir=repo/.git', '--work-tree=escape'], allowed: false },
        { prefix: ['-C', outside], allowed: false },
        { prefix: ['-Cescape'], allowed: false },
        { prefix: ['-C', 'repo', '-C', '../../folder-other'], allowed: false },
        { prefix: ['-C', 'repo'], allowed: true },
        { prefix: ['--git-dir=.git', '-C', 'repo'], allowed: true },
      ];
      for (const { prefix, allowed } of attempts) {
        // Exact declarations ensure denial proves path confinement, rather than an argv mismatch.
        const args = [...HARDENED_GIT_ARGUMENTS, ...prefix, 'rev-parse', '--absolute-git-dir'];
        const port = restrictSpawn('ferrets', ['git'], setup, undefined, f.pins, undefined, [
          { program: 'git', args, env: gitEnv },
        ]);
        const result = await port.run('git', args, { cwd: f.held.policyCwd, env: gitEnv }).then(
          value => value,
          error => error,
        );
        if (allowed) expect(result).toMatchObject({ exitCode: 0, stdout: `${inside}/.git\n` });
        else expect(result).toMatchObject({ code: 'pin_write_required' });
      }
      // Exercise the shipped wildcard declaration too, so narrowing that declaration alone cannot hide the hole.
      await expect(
        f.spawn.run(
          'git',
          [...HARDENED_GIT_ARGUMENTS, `--git-dir=${outside}/.git`, '--work-tree=.', 'rev-parse', '--absolute-git-dir'],
          { cwd: f.held.policyCwd, env: gitEnv },
        ),
      ).rejects.toMatchObject({ code: 'pin_write_required' });
      const escaped = [
        ...HARDENED_GIT_ARGUMENTS,
        `--git-dir=${outside}/.git`,
        '--work-tree=.',
        'rev-parse',
        '--absolute-git-dir',
      ];
      await expect(f.spawn.runBytes('git', escaped, { cwd: f.held.policyCwd, env: gitEnv })).rejects.toMatchObject({
        code: 'pin_write_required',
      });
      expect(() => f.spawn.start('git', escaped, { cwd: f.held.policyCwd, env: gitEnv })).toThrow();
    } finally {
      await f.held.close();
    }
  });

  for (const [method, kind] of [
    ['run', 'clean'],
    ['runBytes', 'clean'],
    ['start', 'clean'],
    ['run', 'process'],
    ['runBytes', 'process'],
  ] as const) {
    test(`SEC-K1b: ${method} cannot execute an in-pin bare repository's ${kind} filter outside the read pin`, async () => {
      const f = await fixture('read', WORKTREE_GIT_READS);
      const setup = bunSpawn({ PATH: process.env.PATH ?? '', HOME: `${f.parent}/home` });
      const git = async (...args: string[]) => {
        expect((await setup.run('git', args, { cwd: f.folder as FencedPath })).exitCode).toBe(0);
      };
      try {
        await git('init', '-b', 'main');
        await git('add', 'kept.txt');
        await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'fixture');
        await rename(`${f.folder}/.git`, `${f.folder}/evil`);
        const prefix = ['--git-dir=evil', '--work-tree=.'];
        await git(...prefix, 'config', 'core.bare', 'true');
        await git(...prefix, 'config', `filter.x.${kind}`, `touch '${f.parent}/PWNED-outside'; cat`);
        await git(...prefix, 'config', 'filter.x.required', 'true');
        await writeFile(`${f.folder}/evil/info/attributes`, '* filter=x\n');
        // Keep the indexed size: status otherwise reports a size mismatch without running the clean filter.
        await writeFile(`${f.folder}/kept.txt`, 'modified\n');
        const args = [
          ...HARDENED_GIT_ARGUMENTS,
          ...prefix,
          'status',
          '--porcelain=v2',
          '-z',
          '--untracked-files=all',
          '--ignored=matching',
          '--ignore-submodules=all',
        ];
        const result = await Promise.resolve()
          .then(async () => {
            const child = f.spawn[method]('git', args, { cwd: f.held.policyCwd, env: gitEnv });
            if ('exited' in child) return await child.exited;
            return await child;
          })
          .catch(error => error);
        expect(await readdir(f.parent)).not.toContain('PWNED-outside');
        if (method !== 'start') expect(result).toMatchObject({ exitCode: 0 });
        else expect(result).toMatchObject({ name: 'PermissionError' });
      } finally {
        await f.held.close();
      }
    });
  }

  for (const method of ['run', 'runBytes', 'start'] as const) {
    test(`${method}: read-only-only capability cannot mutate through its pin; disk stays unchanged`, async () => {
      const f = await fixture('read');
      try {
        const refused = await invoke(f.spawn, method, f.held.policyCwd).then(
          () => undefined,
          error => error,
        );
        // Inspect disk even on the vulnerable base, where the command actually runs.
        expect(await readFile(`${f.folder}/kept.txt`, 'utf8')).toBe('original\n');
        expect(await readdir(f.folder)).toEqual(['kept.txt']);
        expect(refused).toMatchObject({ name: 'PermissionError', code: 'pin_write_required' });
      } finally {
        await f.held.close();
      }
    });

    test(`${method}: the same mutating program works with write authority`, async () => {
      const f = await fixture('write');
      try {
        await invoke(f.spawn, method, f.held.policyCwd);
        expect(await readFile(`${f.folder}/kept.txt`, 'utf8')).toBe('changed');
        expect(await readFile(`${f.folder}/created.txt`, 'utf8')).toBe('new');
      } finally {
        await f.held.close();
      }
    });
  }

  test('an explicitly declared read-only program works on a read-only pin', async () => {
    const f = await fixture('read', ['cat']);
    try {
      expect(await f.spawn.run('cat', ['kept.txt'], { cwd: f.held.policyCwd })).toMatchObject({
        exitCode: 0,
        stdout: 'original\n',
      });
      expect(await readdir(f.folder)).toEqual(['kept.txt']);
    } finally {
      await f.held.close();
    }
  });

  test('the config listing itself runs once, judged: the caller reads the judged bytes, and a refusal stays a refusal', async () => {
    const started: (readonly string[])[] = [];
    const f = await fixture('read', WORKTREE_GIT_READS, base => ({
      ...base,
      runBytes: async (program, args, options) => {
        started.push(args);
        return await base.runBytes(program, args, options);
      },
    }));
    const setup = bunSpawn({ PATH: process.env.PATH ?? '', HOME: `${f.parent}/home` });
    const git = async (...args: string[]) => {
      expect((await setup.run('git', args, { cwd: f.folder as FencedPath })).exitCode).toBe(0);
    };
    const list = async (maxStdoutBytes?: number) =>
      await f.spawn.runBytes(
        'git',
        [...HARDENED_GIT_ARGUMENTS, 'config', '--list', '--includes', '--name-only', '-z'],
        { cwd: f.held.policyCwd, env: gitEnv, ...(maxStdoutBytes === undefined ? {} : { maxStdoutBytes }) },
      );
    try {
      await git('init', '-b', 'main');
      await git('config', 'filter.x.clean', 'cat');
      const keys = new TextDecoder().decode((await list()).stdout).split('\0');
      expect(keys).toContain('filter.x.clean');
      expect(started).toHaveLength(1);
      expect(started[0]?.slice(0, 2)).toEqual(['-c', 'safe.bareRepository=explicit']);
      // A caller that asked for less gets its own, smaller answer after the check.
      expect((await list(8)).stdoutTruncated).toBe(true);
      expect(started).toHaveLength(3);
      // Every other question is still judged by a listing of its own.
      await f.spawn.runBytes('git', [...HARDENED_GIT_ARGUMENTS, 'rev-parse', '--is-inside-work-tree'], {
        cwd: f.held.policyCwd,
        env: gitEnv,
      });
      expect(started).toHaveLength(5);
      await git('config', 'filter.a b.clean', 'cat');
      await expect(list()).rejects.toMatchObject({ name: 'PermissionError' });
    } finally {
      await f.held.close();
    }
  });

  test('undetermined pin authority refuses before the program writes', async () => {
    const f = await fixture('undetermined');
    try {
      const refused = await invoke(f.spawn, 'run', f.held.policyCwd).then(
        () => undefined,
        error => error,
      );
      expect(await readFile(`${f.folder}/kept.txt`, 'utf8')).toBe('original\n');
      expect(await readdir(f.folder)).toEqual(['kept.txt']);
      expect(refused).toMatchObject({ name: 'PermissionError', code: 'pin_write_required' });
    } finally {
      await f.held.close();
    }
  });

  test('write authority supports Git worktree create, move and remove through the admitted pin', async () => {
    const f = await fixture('write');
    try {
      const git = async (...args: string[]) => {
        const result = await f.spawn.run('git', args, { cwd: f.held.policyCwd });
        expect(result.exitCode).toBe(0);
        return result;
      };
      await git('init', '-b', 'main');
      await git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '--allow-empty',
        '-m',
        'fixture',
      );
      await git('worktree', 'add', '-b', 'feature', `${f.folder}/checkout`);
      expect(await readdir(`${f.folder}/checkout`)).toContain('.git');
      await git('worktree', 'move', `${f.folder}/checkout`, `${f.folder}/moved`);
      expect(await readdir(f.folder)).not.toContain('checkout');
      expect(await readdir(`${f.folder}/moved`)).toContain('.git');
      await git('worktree', 'remove', `${f.folder}/moved`);
      expect(await readdir(f.folder)).not.toContain('moved');
    } finally {
      await f.held.close();
    }
  });

  test('even a declared read-only program refuses when pin authority is undetermined', async () => {
    const f = await fixture('undetermined', ['cat']);
    try {
      await expect(f.spawn.run('cat', ['kept.txt'], { cwd: f.held.policyCwd })).rejects.toMatchObject({
        code: 'pin_write_required',
      });
    } finally {
      await f.held.close();
    }
  });

  test('exact Git read shapes work, while mutating argv and missing lock suppression on the SAME read pin refuse', async () => {
    const f = await fixture('read', WORKTREE_GIT_READS);
    const setup = bunSpawn({ PATH: process.env.PATH ?? '', HOME: f.folder });
    const prep = async (...args: string[]) => {
      expect((await setup.run('git', args, { cwd: f.folder as FencedPath })).exitCode).toBe(0);
    };
    try {
      await prep('init', '-b', 'main');
      await prep('add', 'kept.txt');
      await prep('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'fixture');
      const before = await readFile(`${f.folder}/.git/index`);
      const mtime = (await stat(`${f.folder}/.git/index`, { bigint: true })).mtimeNs;
      const config = await readFile(`${f.folder}/.git/config`, 'utf8');
      const env = { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
      const run = (args: string[], givenEnv: Record<string, string> = env) =>
        f.spawn.run('git', [...HARDENED_GIT_ARGUMENTS, ...args], {
          cwd: f.held.policyCwd,
          env: givenEnv,
        });
      for (const readsGlobal of [false, true]) {
        for (const literal of [false, true]) {
          const safe = {
            ...env,
            GIT_CONFIG_SYSTEM: '/dev/null',
            ...(readsGlobal ? {} : { GIT_CONFIG_GLOBAL: '/dev/null' }),
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_TERMINAL_PROMPT: '0',
            GIT_PAGER: 'cat',
            GIT_ASKPASS: '',
            ...(literal ? { GIT_LITERAL_PATHSPECS: '1' } : {}),
          };
          expect((await run(['rev-parse', '--is-inside-work-tree'], safe)).exitCode).toBe(0);
          await expect(
            run(['rev-parse', '--is-inside-work-tree'], { ...safe, GIT_PAGER: 'injected' }),
          ).rejects.toMatchObject({ code: 'pin_write_required' });
        }
      }
      for (const args of [
        ['rev-parse', '--is-inside-work-tree'],
        ['for-each-ref', '--format=%(refname)', 'refs/remotes'],
        ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=all'],
      ])
        expect((await run(args)).exitCode).toBe(0);
      for (const args of [
        ['update-ref', 'refs/heads/injected', 'HEAD'],
        ['branch', '-D', 'main'],
        ['config', '--add', 'core.pager', 'injected'],
        ['worktree', 'add', `${f.folder}/injected`],
        ['symbolic-ref', '--quiet', 'HEAD', 'refs/heads/injected'],
        ['diff', '--output=written.txt', 'HEAD'],
      ])
        await expect(run(args)).rejects.toMatchObject({ code: 'pin_write_required' });
      await expect(
        run(['rev-parse', '--is-inside-work-tree'], { GIT_OPTIONAL_LOCKS: '1', GIT_NO_LAZY_FETCH: '1' }),
      ).rejects.toMatchObject({ code: 'pin_write_required' });
      expect(await readFile(`${f.folder}/.git/index`)).toEqual(before);
      expect((await stat(`${f.folder}/.git/index`, { bigint: true })).mtimeNs).toBe(mtime);
      expect(await readFile(`${f.folder}/.git/config`, 'utf8')).toBe(config);
      expect(await readdir(`${f.folder}/.git/refs/heads`)).toEqual(['main']);
      expect(await readdir(f.folder)).toEqual(['.git', 'kept.txt']);
    } finally {
      await f.held.close();
    }
  });

  for (const declaration of [undefined, ['*'], ['$daemon'], 'sh', [true], ['sh', true], ['sh', '*'], { sh: true }]) {
    test(`missing or malformed read-only declaration ${JSON.stringify(declaration)} grants no exemption`, async () => {
      const f = await fixture('read', declaration as readonly string[] | undefined);
      try {
        const refused = await invoke(f.spawn, 'run', f.held.policyCwd).then(
          () => undefined,
          error => error,
        );
        expect(await readFile(`${f.folder}/kept.txt`, 'utf8')).toBe('original\n');
        expect(refused).toMatchObject({ code: 'pin_write_required' });
      } finally {
        await f.held.close();
      }
    });
  }
});

describe('SEC-K1b r2: a read pin runs no repository-named program, whatever Git recurses into or however the name is spelled', () => {
  const gitEnvR = { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
  const identity = ['-c', 'user.name=F', '-c', 'user.email=f@example.test'];
  // The exact shipped status shape, taken from the contract list rather than retyped.
  const statusArgs = (() => {
    const shape = WORKTREE_GIT_READS.find(entry => entry.args[HARDENED_GIT_ARGUMENTS.length] === 'status');
    if (shape === undefined) throw new Error('no status shape');
    return shape.args.slice(HARDENED_GIT_ARGUMENTS.length) as string[];
  })();
  async function repo(f: Awaited<ReturnType<typeof fixture>>) {
    const setup = bunSpawn({ PATH: process.env.PATH ?? '', HOME: `${f.parent}/home` });
    const git = async (cwd: string, ...args: string[]) => {
      const r = await setup.run('git', args, { cwd: cwd as FencedPath });
      if (r.exitCode !== 0) throw new Error(`${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    await git(f.folder, 'init', '-b', 'main');
    await git(f.folder, 'add', 'kept.txt');
    await git(f.folder, ...identity, 'commit', '-m', 'f');
    return git;
  }
  const status = (f: Awaited<ReturnType<typeof fixture>>, method: 'run' | 'runBytes', args = statusArgs) =>
    f.spawn[method]('git', [...HARDENED_GIT_ARGUMENTS, ...args], { cwd: f.held.policyCwd, env: gitEnvR });

  for (const method of ['run', 'runBytes'] as const) {
    // Git splits `-c key=value` at the FIRST '=', so `filter.a=b.clean=` would set the key `filter.a`: unsafe names refuse.
    for (const name of ['a=b', 'a b', 'a=', '=a', 'a\tb', 'ä']) {
      test(`${method}: filter name ${JSON.stringify(name)} refuses, and its driver never runs`, async () => {
        const f = await fixture('read', WORKTREE_GIT_READS);
        try {
          const git = await repo(f);
          await git(f.folder, 'config', `filter.${name}.clean`, `touch '${f.parent}/PWNED'; cat`);
          await writeFile(`${f.folder}/.git/info/attributes`, `* filter=${name}\n`);
          await writeFile(`${f.folder}/kept.txt`, 'modified\n');
          await expect(status(f, method)).rejects.toMatchObject({ name: 'PermissionError' });
          expect(await readdir(f.parent)).not.toContain('PWNED');
        } finally {
          await f.held.close();
        }
      });
    }

    // Names the strict key shape cannot hold: written RAW into the config, because `git config` will not set them.
    // Git still runs these drivers (the baseline below proves it), so the listing must refuse, never skip, the key.
    for (const [label, name] of [
      ['empty', ''],
      ['LS (U+2028)', 'a\u2028b'],
      ['PS (U+2029)', 'a\u2029b'],
    ] as const) {
      test(`${method}: a filter name that is ${label} refuses, though Git would run its driver`, async () => {
        const f = await fixture('read', WORKTREE_GIT_READS);
        try {
          await repo(f);
          const config = await readFile(`${f.folder}/.git/config`, 'utf8');
          await writeFile(
            `${f.folder}/.git/config`,
            `${config}[filter "${name}"]\n\tclean = touch '${f.parent}/PWNED'; cat\n`,
          );
          await writeFile(`${f.folder}/.git/info/attributes`, `* filter=${name}\n`);
          await writeFile(`${f.folder}/kept.txt`, 'modified\n');
          // Baseline: plain Git, outside the pin, runs the driver; so the refusal below is what stops it.
          const plain = bunSpawn({ PATH: process.env.PATH ?? '', HOME: `${f.parent}/home` });
          await plain.run('git', ['-c', 'core.fsmonitor=false', 'status', '--porcelain'], {
            cwd: f.folder as FencedPath,
          });
          expect(await readdir(f.parent)).toContain('PWNED');
          await rm(`${f.parent}/PWNED`, { force: true });
          await expect(status(f, method)).rejects.toMatchObject({ name: 'PermissionError' });
          expect(await readdir(f.parent)).not.toContain('PWNED');
        } finally {
          await f.held.close();
        }
      });
    }

    test(`${method}: a safe-charset filter name is still switched off by name`, async () => {
      const f = await fixture('read', WORKTREE_GIT_READS);
      try {
        const git = await repo(f);
        await git(f.folder, 'config', 'filter.lfs-2.x.clean', `touch '${f.parent}/PWNED'; cat`);
        await writeFile(`${f.folder}/.git/info/attributes`, '* filter=lfs-2.x\n');
        await writeFile(`${f.folder}/kept.txt`, 'modified\n');
        expect((await status(f, method)).exitCode).toBe(0);
        expect(await readdir(f.parent)).not.toContain('PWNED');
      } finally {
        await f.held.close();
      }
    });

    test(`${method}: filters named by an include file or by worktree config are listed and switched off`, async () => {
      const f = await fixture('read', WORKTREE_GIT_READS);
      try {
        const git = await repo(f);
        await writeFile(`${f.folder}/.git/extra.cfg`, `[filter "inc"]\n\tclean = touch '${f.parent}/PWNED-inc'; cat\n`);
        await git(f.folder, 'config', 'include.path', 'extra.cfg');
        await git(f.folder, 'config', 'extensions.worktreeConfig', 'true');
        await git(f.folder, 'config', '--worktree', 'filter.wt.clean', `touch '${f.parent}/PWNED-wt'; cat`);
        await writeFile(`${f.folder}/.git/info/attributes`, '* filter=inc\n*.txt filter=wt\n');
        await writeFile(`${f.folder}/kept.txt`, 'modified\n');
        expect((await status(f, method)).exitCode).toBe(0);
        expect(await readdir(f.parent)).not.toContain('PWNED-inc');
        expect(await readdir(f.parent)).not.toContain('PWNED-wt');
      } finally {
        await f.held.close();
      }
    });

    test(`${method}: a populated submodule's own filter never runs, and the recursing status shape is refused`, async () => {
      const f = await fixture('read', WORKTREE_GIT_READS);
      try {
        const git = await repo(f);
        const sub = `${f.folder}/sub`;
        await mkdir(sub);
        await writeFile(`${sub}/s.txt`, 'sub\n');
        await git(sub, 'init', '-b', 'main');
        await git(sub, 'add', 's.txt');
        await git(sub, ...identity, 'commit', '-m', 's');
        const head = await git(sub, 'rev-parse', 'HEAD');
        await git(f.folder, 'update-index', '--add', '--cacheinfo', `160000,${head},sub`);
        await git(f.folder, ...identity, 'commit', '-m', 'sub');
        await git(sub, 'config', 'filter.y.clean', `touch '${f.parent}/PWNED-sub'; cat`);
        await writeFile(`${sub}/.git/info/attributes`, '* filter=y\n');
        await writeFile(`${sub}/s.txt`, 'SUB\n');
        expect((await status(f, method)).exitCode).toBe(0);
        expect(await readdir(f.parent)).not.toContain('PWNED-sub');
        for (const recursing of ['none', 'dirty', 'untracked'])
          await expect(
            status(
              f,
              method,
              statusArgs.map(arg =>
                arg.startsWith('--ignore-submodules=') ? `--ignore-submodules=${recursing}` : arg,
              ),
            ),
          ).rejects.toMatchObject({ code: 'pin_write_required' });
        expect(await readdir(f.parent)).not.toContain('PWNED-sub');
      } finally {
        await f.held.close();
      }
    });
  }

  test('every shipped read shape that can recurse into a submodule says --ignore-submodules=all, and none recurses', () => {
    const commandOf = (args: readonly (string | null | { readonly prefix: string })[]) => {
      const strings = args.map(arg => (typeof arg === 'string' ? arg : arg === null ? '' : arg.prefix));
      return strings[gitCommandIndex(strings)];
    };
    for (const [list, name] of [
      [WORKTREE_GIT_READS, 'WORKTREE_GIT_READS'],
      [MOVE_SOURCE_GIT_READS, 'MOVE_SOURCE_GIT_READS'],
    ] as const) {
      const recursing = list.filter(shape => ['status', 'diff'].includes(commandOf(shape.args) ?? ''));
      expect(recursing.length, `${name} has status or diff shapes`).toBeGreaterThan(0);
      for (const shape of recursing) {
        const flags = shape.args.filter(arg => typeof arg === 'string' && arg.startsWith('--ignore-submodules'));
        expect(flags, `${name}: ${JSON.stringify(shape.args)}`).toEqual(['--ignore-submodules=all']);
      }
      for (const shape of list)
        for (const arg of shape.args)
          expect(typeof arg === 'string' && /^--(recurse-submodules|submodule)/u.test(arg)).toBe(false);
    }
    expect(WORKTREE_GIT_READS.some(shape => commandOf(shape.args) === 'status')).toBe(true);
    expect(MOVE_SOURCE_GIT_READS.some(shape => commandOf(shape.args) === 'diff')).toBe(true);
  });
});
