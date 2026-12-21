import { describe, it } from 'bun:test';
import type { RaiseInput, RaiseMeta } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { SpawnOptions, SpawnPort, SpawnResult, StateFileDef } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import should from 'should';
import {
  type BoardFile,
  BoardFiles,
  BoardSwitchFiles,
  AsksLaneProposals,
  FerretProjectStamps,
  FerretsProjectFacts,
  GitProjectFacts,
  GitRepositoryProbe,
  LaneSetFiles,
  UsedProjects,
} from '../../../daemon/adapters/lanes/index.ts';
import {
  acceptedProposal,
  LANE_ASK_WITHDRAWN,
  LANE_PROPOSAL_SOURCE,
  LaneProposalAcceptance,
  laneProposalReference,
  LaneSetService,
  UNFILED_PROJECT_NAME,
} from '../../../daemon/lib/lanes/index.ts';
import manifest from '../../../manifest.ts';
import { DOCS_ID, FERRETRY_ID, project } from '../../unit/lanes/support.ts';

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

describe('GitProjectFacts', () => {
  const facts = (tags: string, repository = true) =>
    new GitProjectFacts(
      spawnOf(call =>
        call.args.includes('tag')
          ? { stdout: tags }
          : { stdout: repository ? '/w/.git\n' : '', exitCode: repository ? 0 : 128 },
      ),
    );

  it('should say a folder outside a repository has none', async () => {
    should(await facts('v1\n', false).inspect('/w')).eql({ hasRepository: false, hasReleaseTags: false });
  });

  it('should say a repository with a v* tag ships releases, and one without does not', async () => {
    should(await facts('v1.2.0\n').inspect('/w')).eql({ hasRepository: true, hasReleaseTags: true });
    should(await facts('').inspect('/w')).eql({ hasRepository: true, hasReleaseTags: false });
  });

  it('should read a failed tag listing as no tags', async () => {
    const failing = new GitProjectFacts(
      spawnOf(call => (call.args.includes('tag') ? new Error('boom') : { stdout: '/w/.git\n' })),
    );

    should(await failing.inspect('/w')).eql({ hasRepository: true, hasReleaseTags: false });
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

// ─── asks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The board's view of a stub Asks that remembers what it was asked to raise. */
const recordingAsks = () => {
  const store = new StubAsksV2Store();
  const view = store.view('board');
  const raised: { readonly input: RaiseInput; readonly meta: RaiseMeta }[] = [];
  const asks = {
    raise: async (input: RaiseInput, meta: RaiseMeta) => {
      raised.push({ input, meta });
      return await view.raise(input, meta);
    },
    find: view.find.bind(view),
    close: view.close.bind(view),
  };
  return { store, asks, raised };
};

const FILE = manifest.data.state.find(file => file.name === 'boards') as StateFileDef<string, BoardFile>;
const OWNER = { kind: 'owner' } as const;

const board = () => {
  const folder = new MemoryStateFolder();
  const files = new BoardFiles(folder.port([FILE]), FILE);
  const { store, asks, raised } = recordingAsks();
  const moves: Array<Readonly<Record<string, string>>> = [];
  const service = new LaneSetService(
    new LaneSetFiles(files),
    new UsedProjects(
      () =>
        ({
          list: async () => [project(FERRETRY_ID, '/work/ferretry')],
          find: async () => undefined,
        }) as unknown as ProjectsApi,
    ),
    { projectOf: async () => FERRETRY_ID },
    new AsksLaneProposals(asks),
    {
      relocate: async (_project, relocation) => {
        moves.push(relocation);
      },
    },
  );
  return { folder, files, asks, store, raised, service, moves, switches: new BoardSwitchFiles(files) };
};

describe('lane proposals through Asks, over the stored board file', () => {
  it('should raise one choice ask for the proposing ferret, keyed by project and version', async () => {
    const { raised, service } = board();

    const change = await service.apply(
      FERRETRY_ID,
      { action: 'propose', template: 'quick', renames: {} },
      { kind: 'ferret', name: 'koen', ferretId: 'koen' },
    );

    should(change.ok && change.value.ask).equal('raised');
    should(raised).have.length(1);
    const [{ input, meta }] = raised as [(typeof raised)[number]];
    should(meta.raiseKey).equal(`board.${laneProposalReference(FERRETRY_ID, 1)}`);
    should(input.kind).equal('choice');
    should(input.from).equal('koen');
    should(input.about).eql({ kind: 'ferret', ref: 'koen' });
    should(input.raisedBy).equal('daemon');
    should(input.options?.map(option => option.label)).eql(['Edit', 'Accept']);
  });

  it('should raise the same proposal once however often it is asked', async () => {
    const { asks, store } = board();
    const raise = new AsksLaneProposals(asks);
    const task = {
      subject: 's',
      title: 't',
      kind: 'choice' as const,
      options: [
        { label: 'Edit', description: 'e' },
        { label: 'Accept', description: 'a' },
      ],
      why: 'w',
      howToResolve: 'h',
    };

    await raise.raise('koen', laneProposalReference(FERRETRY_ID, 1), task);
    await raise.raise('koen', laneProposalReference(FERRETRY_ID, 1), task);

    should(store.asks.size).equal(1);
  });

  it('should carry the recommendation as the ask’s context', async () => {
    const { asks, raised } = board();

    await new AsksLaneProposals(asks).raise('koen', laneProposalReference(FERRETRY_ID, 2), {
      subject: 's',
      title: 't',
      kind: 'choice',
      options: [
        { label: 'Edit', description: 'e' },
        { label: 'Accept', description: 'a' },
      ],
      why: 'w',
      recommendation: { decision: 'Edit', why: 'read it first' },
      howToResolve: 'h',
    });

    should(raised[0]?.input.context).equal('Recommended: Edit. read it first');
  });

  it('should confirm the lanes when the owner’s Accept comes back, and not before', async () => {
    const { service, raised, files } = board();
    await service.apply(
      FERRETRY_ID,
      { action: 'propose', template: 'quick', renames: {} },
      { kind: 'ferret', name: 'koen', ferretId: 'koen' },
    );
    const acceptance = new LaneProposalAcceptance(service);
    const lanes = new LaneSetFiles(files);
    should((await lanes.read(FERRETRY_ID))?.confirmedBy).equal(null);

    await acceptance.answered({
      source: LANE_PROPOSAL_SOURCE,
      entry: (raised[0]?.meta.raiseKey ?? '').replace(/^board\./u, ''),
      effect: 'choose',
      choice: 'Edit',
    });
    should((await lanes.read(FERRETRY_ID))?.confirmedBy).equal(null);
    await acceptance.answered({
      source: LANE_PROPOSAL_SOURCE,
      entry: (raised[0]?.meta.raiseKey ?? '').replace(/^board\./u, ''),
      effect: 'choose',
      choice: 'Accept',
    });

    should((await lanes.read(FERRETRY_ID))?.confirmedBy).equal('owner');
    should(
      acceptedProposal({
        source: LANE_PROPOSAL_SOURCE,
        entry: (raised[0]?.meta.raiseKey ?? '').replace(/^board\./u, ''),
        effect: 'choose',
        choice: 'Accept',
      }),
    ).eql({
      projectId: FERRETRY_ID,
      version: 1,
    });
  });

  it('should close the ask of a proposal the owner replaced by editing the lanes', async () => {
    const { service, store } = board();
    await service.apply(
      FERRETRY_ID,
      { action: 'propose', template: 'quick', renames: {} },
      { kind: 'ferret', name: 'koen', ferretId: 'koen' },
    );
    // The owner confirms the live set; a ferret then waits behind it with a change, which the owner replaces.
    await service.apply(FERRETRY_ID, { action: 'confirm', version: 1 }, OWNER);
    const ferret = { kind: 'ferret', name: 'koen', ferretId: 'koen' } as const;
    const stored = (await service.laneSet(FERRETRY_ID))!;
    await service.apply(
      FERRETRY_ID,
      {
        action: 'edit',
        version: stored.version,
        layout: { lanes: stored.lanes.map(lane => ({ ...lane, name: `${lane.name}!` })), variants: stored.variants },
        relocate: {},
      } as never,
      ferret,
    );
    const waiting = (await service.laneSet(FERRETRY_ID))?.pending;
    should(waiting).not.be.undefined();

    await service.apply(
      FERRETRY_ID,
      {
        action: 'edit',
        version: stored.version,
        layout: { lanes: stored.lanes, variants: stored.variants },
        relocate: {},
      } as never,
      OWNER,
    );

    should([...store.asks.values()].map(held => held.full.state)).containEql('dismissed');
    should(LANE_ASK_WITHDRAWN.dropped).containEql('proposal is gone');
  });

  it('should list the Unfiled board first and name it', async () => {
    const { service } = board();

    const projects = await service.projects();

    should(projects[0]?.id).equal('unfiled');
    should(projects[0]?.name).equal(UNFILED_PROJECT_NAME);
    should(projects[1]?.id).equal(FERRETRY_ID);
  });
});
