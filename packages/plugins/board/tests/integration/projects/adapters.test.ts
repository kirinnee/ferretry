/**
 * The board's project adapters over their ports (moved here from the retired lanes folder, E18): git through the spawn port,
 * a ferret's project facts from Ferrets, and the projects the board uses through Projects.
 */
import { describe, it } from 'bun:test';
import { mkdir, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { DirectoryRefusal, PathsPort, SpawnOptions, SpawnPort, SpawnResult } from '@ferretry/kernel/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import { err, ok } from '@ferretry/std';
import should from 'should';
import {
  FerretProjectStamps,
  FerretsProjectFacts,
  GitRepositoryProbe,
  SureRepositoryProbe,
  UsedProjects,
} from '../../../daemon/adapters/projects/index.ts';
import { DOCS_ID, FERRETRY_ID, project } from '../../unit/projects/support.ts';

// ─── git, through the spawn port ─────────────────────────────────────────────────────────────────────────────────

type Call = { readonly program: string; readonly args: readonly string[] };

const spawnOf = (answer: (call: Call) => Partial<SpawnResult> | Error): Pick<SpawnPort, 'run'> & { calls: Call[] } => {
  const calls: Call[] = [];
  return {
    calls,
    async run(program: string, args: readonly string[], _options?: SpawnOptions): Promise<SpawnResult> {
      const call = { program, args };
      calls.push(call);
      const result = answer(call);
      if (result instanceof Error) throw result;
      return { exitCode: 0, signal: null, stdout: '', stderr: '', ...result };
    },
  };
};

/** The kernel's look at a folder, over the real disk. */
const looks: Pick<PathsPort, 'checkDirectory'> = {
  checkDirectory: async path => {
    const found = await stat(path).catch(() => undefined);
    if (found?.isDirectory() === true) return ok({ realPath: await realpath(path) });
    return err({
      reason: 'not_a_directory',
      message: 'no folder',
      ...(found === undefined ? {} : { present: true as const }),
    });
  },
};

describe('GitRepositoryProbe (git asked for absolute paths, through the spawn port)', () => {
  it('should answer the common directory of a folder inside a repository', async () => {
    const spawn = spawnOf(() => ({ stdout: '/work/ferretry/.git\n' }));

    should(await new GitRepositoryProbe(spawn).commonDirectory('/work/ferretry/src')).equal('/work/ferretry/.git');
    should(spawn.calls[0]).eql({
      program: 'git',
      args: ['-C', '/work/ferretry/src', 'rev-parse', '--path-format=absolute', '--git-common-dir'],
    });
  });

  it('should answer null outside a repository, when git fails or is missing, or answers a relative path', async () => {
    should(await new GitRepositoryProbe(spawnOf(() => ({ exitCode: 128 }))).commonDirectory('/tmp')).equal(null);
    should(await new GitRepositoryProbe(spawnOf(() => ({ stdout: '' }))).commonDirectory('/tmp')).equal(null);
    should(
      await new GitRepositoryProbe(spawnOf(() => new Error('git is not installed'))).commonDirectory('/tmp'),
    ).equal(null);
    should(await new GitRepositoryProbe(spawnOf(() => ({ stdout: '.git\n' }))).commonDirectory('/tmp')).equal(null);
  });

  it('should say for sure, with the real git: a repository, none, or not known', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'fy-probe-')));
    const run = async (args: readonly string[], env: Readonly<Record<string, string>> = {}) => {
      const child = Bun.spawn(['git', ...args], {
        env: { PATH: process.env.PATH ?? '', HOME: root, GIT_CONFIG_NOSYSTEM: '1', ...env },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { exitCode, signal: null, stdout, stderr };
    };
    const probe = new SureRepositoryProbe(
      { run: async (_program, args, options) => await run(args, options?.env as Readonly<Record<string, string>>) },
      looks,
    );
    const said = async (folder: string) => await probe.commonDirectory(join(root, folder)).catch(() => 'not known');
    try {
      await mkdir(join(root, 'plain'));
      await run(['init', '-q', join(root, 'docs')]);
      const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];
      await run(['-C', join(root, 'docs'), ...who, 'commit', '-q', '--allow-empty', '-m', 'one']);
      await run(['-C', join(root, 'docs'), 'worktree', 'add', '-q', join(root, 'tree')]);

      should(await said('plain')).equal(null);
      should(await said('docs')).equal(join(root, 'docs/.git'));
      should(await said('tree')).equal(join(root, 'docs/.git'));
      // A folder that is gone is a plain fact: it is judged by its path.
      should(await said('gone')).equal(null);
      // The repository moves away under its work tree: Git says 'not a git repository: <path>', and that is no answer.
      await rename(join(root, 'docs'), join(root, 'docs-moved'));
      should(await said('tree')).equal('not known');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('should judge a folder by its path only when the look and Git agree that nothing is there', async () => {
    const gone = { exitCode: 128, stderr: "fatal: cannot change to '/work/docs/x': No such file or directory\n" };
    const barred = { exitCode: 128, stderr: "fatal: cannot change to '/work/docs/x': Permission denied\n" };
    const looked = (error: DirectoryRefusal | undefined) => ({
      checkDirectory: async () => (error === undefined ? ok({ realPath: '/work/docs/x' }) : err(error)),
    });
    const nothing: DirectoryRefusal = { reason: 'not_a_directory', message: 'no' };
    const said = async (answer: Partial<SpawnResult>, look: Pick<PathsPort, 'checkDirectory'>) =>
      await new SureRepositoryProbe(
        spawnOf(() => answer),
        look,
      )
        .commonDirectory('/work/docs/x')
        .catch(() => 'not known');

    should(await said(gone, looked(nothing))).equal(null);
    should(await said(barred, looked(nothing))).equal('not known');
    should(await said(gone, looked(undefined))).equal('not known');
    should(await said(gone, looked({ ...nothing, present: true }))).equal('not known');
    should(await said(gone, looked({ reason: 'not_absolute', message: 'no' }))).equal('not known');
    should(
      await said(gone, {
        checkDirectory: async () => {
          throw new Error('the look failed');
        },
      }),
    ).equal('not known');
  });

  it('should not know a repository from a git that is missing, runs out of time or says another thing', async () => {
    const none = (stderr: string) => ({ exitCode: 128, stderr });
    const cases: readonly [Partial<SpawnResult> | Error, string | null][] = [
      [none('fatal: not a git repository (or any of the parent directories): .git\n'), null],
      [
        none('fatal: not a git repository (or any parent up to mount point /)\nStopping at filesystem boundary\n'),
        null,
      ],
      [none('fatal: not a git repository: (null)\n'), 'not known'],
      [none('fatal: not a git repository: /work/docs/.git/worktrees/x\n'), 'not known'],
      [none("fatal: detected dubious ownership in repository at '/work/docs'\n"), 'not known'],
      [none(''), 'not known'],
      [{ exitCode: null }, 'not known'],
      [{ stdout: '.git\n' }, 'not known'],
      [new Error('git is not installed'), 'not known'],
    ];
    for (const [answer, wanted] of cases)
      should(
        await new SureRepositoryProbe(
          spawnOf(() => answer),
          looks,
        )
          .commonDirectory('/work/docs')
          .catch(() => 'not known'),
      ).equal(wanted);
  });

  it('should name a repository by the folder holding its common .git, so a linked worktree names its checkout', async () => {
    const probe = new GitRepositoryProbe(
      spawnOf(() => ({ stdout: '/work/ferretry/.git\n/work/ferretry-wt/feature\n' })),
    );

    should(await probe.locate('/work/ferretry-wt/feature')).eql({
      commonDirectory: '/work/ferretry/.git',
      root: '/work/ferretry',
    });
  });

  it('should name a repository whose common directory is not a .git folder by its working tree', async () => {
    const probe = new GitRepositoryProbe(spawnOf(() => ({ stdout: '/srv/repo.git\n/work/checkout\n' })));

    should(await probe.locate('/work/checkout')).eql({ commonDirectory: '/srv/repo.git', root: '/work/checkout' });
  });

  it('should locate nothing when git answers one line, or a relative one', async () => {
    should(await new GitRepositoryProbe(spawnOf(() => ({ stdout: '/work/x/.git\n' }))).locate('/work/x')).equal(null);
    should(await new GitRepositoryProbe(spawnOf(() => ({ stdout: '.git\n.\n' }))).locate('/work/x')).equal(null);
  });
});

// ─── ferrets ─────────────────────────────────────────────────────────────────────────────────────────────────────

const ferretsOf = (known: Record<string, { folder: string; parent?: string }>): Pick<FerretsApi, 'get'> => ({
  get: async id => (known[id] === undefined ? undefined : ({ id, ...known[id] } as never)),
});

describe('FerretsProjectFacts', () => {
  it('should read a ferret’s folder and parent from Ferrets, and the board it was moved onto', async () => {
    const stamps = new FerretProjectStamps();
    const facts = new FerretsProjectFacts(
      ferretsOf({ koen: { folder: '/work/a', parent: 'lead' }, lead: { folder: '/work' } }),
      stamps,
    );

    should(await facts.read('koen')).eql({ folder: '/work/a', parent: 'lead' });
    await stamps.stamp('koen', FERRETRY_ID);
    should(await facts.read('koen')).eql({ folder: '/work/a', parent: 'lead', projectId: FERRETRY_ID });
    should(await facts.read('nobody')).equal(null);
    should(await facts.parentOf('koen')).equal('lead');
    should(await facts.parentOf('lead')).be.undefined();
    should(await facts.parentOf('nobody')).be.undefined();
  });

  it('should read nothing of a ferret on a linked machine (no folder here) or of one Ferrets cannot read', async () => {
    const facts = new FerretsProjectFacts(
      {
        get: async id => {
          if (id === 'broken') throw new Error('gone');
          return { id, machine: 'h1', machineFolder: 'api' } as never;
        },
      },
      new FerretProjectStamps(),
    );

    should(await facts.read('far')).equal(null);
    should(await facts.read('broken')).equal(null);
    should(await facts.parentOf('broken')).be.undefined();
  });

  it('should keep a stamp on a real board: only an Unfiled ferret moves', async () => {
    const stamps = new FerretProjectStamps();
    await stamps.stamp('koen', 'unfiled');
    await stamps.stamp('koen', FERRETRY_ID);
    await stamps.stamp('koen', '33333333-3333-4333-8333-333333333333');

    should(stamps.of('koen')).equal(FERRETRY_ID);
  });
});

// ─── projects ────────────────────────────────────────────────────────────────────────────────────────────────────

describe('UsedProjects', () => {
  it('should list nothing and refuse to register while Projects is off', async () => {
    const used = new UsedProjects(() => undefined);

    should(await used.projects()).eql([]);
    should(await used.repoOrder(FERRETRY_ID)).eql([]);
    await used.register({ kind: 'confirmed-discovery', path: '/work/x' }).then(
      () => {
        throw new Error('registered with Projects off');
      },
      error => should((error as Error).message).containEql('Projects is off'),
    );
  });

  it('should read and register through Projects when it is on, and throw its refusal', async () => {
    const registered = project(FERRETRY_ID, '/work/ferretry');
    const api = {
      list: async () => [registered],
      register: async (request: { path: string }) =>
        request.path === '/work/ferretry'
          ? { ok: true as const, value: registered }
          : { ok: false as const, error: { code: 'registration_failed' as const, message: 'no such folder' } },
    } as unknown as ProjectsApi;
    const used = new UsedProjects(() => api);

    should(await used.projects()).eql([registered]);
    should(await used.register({ kind: 'confirmed-discovery', path: '/work/ferretry' })).equal(registered);
    await used.register({ kind: 'confirmed-discovery', path: '/nowhere' }).then(
      () => {
        throw new Error('registered a missing folder');
      },
      error => should((error as Error).message).equal('no such folder'),
    );
  });
});

describe('UsedProjects repo order', () => {
  const found = project(FERRETRY_ID, '/work/ferretry');
  const withRepos = {
    ...found,
    repos: [
      { path: 'a', remote: 'https://github.com/o/argon' },
      { path: 'z', remote: 'https://github.com/o/zinc' },
    ],
  };
  const api = (settings: unknown) =>
    ({
      find: async (id: string) => (id === FERRETRY_ID ? withRepos : undefined),
      settings: async () => settings,
    }) as unknown as ProjectsApi;

  it('should read the saved order first, then the repos a scan found', async () => {
    const used = new UsedProjects(() => api({ repos: { order: ['o/zinc'] } }));
    should(await used.repoOrder(FERRETRY_ID)).eql(['o/zinc', 'o/argon']);
  });

  it('should read the found order when nothing is saved, and nothing for a project Projects does not know', async () => {
    const used = new UsedProjects(() => api(undefined));
    should(await used.repoOrder(FERRETRY_ID)).eql(['o/argon', 'o/zinc']);
    should(await used.repoOrder(DOCS_ID)).eql([]);
  });
});
