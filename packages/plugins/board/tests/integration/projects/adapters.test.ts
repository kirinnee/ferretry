/**
 * The board's project adapters over their ports (moved here from the retired lanes folder, E18): git through the spawn port,
 * a ferret's project facts from Ferrets, and the projects the board uses through Projects.
 */
import { describe, it } from 'bun:test';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { SpawnOptions, SpawnPort, SpawnResult } from '@ferretry/kernel/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import should from 'should';
import {
  FerretProjectStamps,
  FerretsProjectFacts,
  GitRepositoryProbe,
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
      { path: 'a', remote: 'https://github.com/o/xenon' },
      { path: 'z', remote: 'https://github.com/o/iron' },
    ],
  };
  const api = (settings: unknown) =>
    ({
      find: async (id: string) => (id === FERRETRY_ID ? withRepos : undefined),
      settings: async () => settings,
    }) as unknown as ProjectsApi;

  it('should read the saved order first, then the repos a scan found', async () => {
    const used = new UsedProjects(() => api({ repos: { order: ['o/iron'] } }));
    should(await used.repoOrder(FERRETRY_ID)).eql(['o/iron', 'o/xenon']);
  });

  it('should read the found order when nothing is saved, and nothing for a project Projects does not know', async () => {
    const used = new UsedProjects(() => api(undefined));
    should(await used.repoOrder(FERRETRY_ID)).eql(['o/xenon', 'o/iron']);
    should(await used.repoOrder(DOCS_ID)).eql([]);
  });
});
