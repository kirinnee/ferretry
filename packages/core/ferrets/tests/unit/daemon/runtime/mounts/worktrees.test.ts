import { describe, it } from 'bun:test';
import { ApiError, type ApiResponse, type CallStanding } from '@ferretry/kernel/contract';
import type {
  AdoptWorktreeRequest,
  CreatedWorktree,
  CreateWorktreeRequest,
  ManagedWorktreeView,
  RemovedWorktree,
  RepoWorktreeListResponse,
  WorktreeListResponse,
  WorktreeRemovalDecision,
  WorktreeRemovalRequest,
  MoveProjectWorktreeRequest,
} from '../../../../../contract/index.ts';
import should from 'should';
import actions from '../../../../../manifest/actions/90-worktrees.actions.ts';
import {
  WORKTREE_ROUTE_KEYS,
  type WorktreeRouteKey,
  type WorktreeSubsystem,
  worktreeRoutes,
} from '../../../../../daemon/lib/runtime/mounts/worktrees.ts';
import { WorktreeError, type WorktreeErrorCode } from '../../../../../daemon/lib/worktrees/index.ts';
import { type RequestOf, jsonOf, requestOf } from '../../support/requests.ts';
import { refusalOf } from '../../support/calls.ts';

/** The owner at the machine: ungoverned, so a repository named by path is listed with no passkey (the route gate decides). */
const AT_THE_MACHINE = {
  governance: { governed: false, decide: () => ({ allowed: true, refusal: 'granted' }) },
} as unknown as CallStanding;

const PATH = '/managed/repo/feat-one';

const VIEW: ManagedWorktreeView = {
  path: PATH,
  branch: 'feat/one',
  repositoryRoot: '/work/ferretry',
  commonDirectory: '/work/ferretry/.git',
  relativeCwd: 'packages/cli',
  createdAt: '2026-08-04T00:00:00.000Z',
  initialHead: 'a'.repeat(40),
  branchPreexisted: false,
  ownerActive: false,
  sharedWith: [],
};

const DECISION: WorktreeRemovalDecision = { removable: true, path: PATH, branch: 'feat/one', blockers: [] };

const REMOVED: RemovedWorktree = {
  path: PATH,
  branch: 'feat/one',
  branchRetained: true,
  removedAt: '2026-08-04T02:00:00.000Z',
  branchBlockers: [],
};

/** A subsystem that answers with fixtures and records what the routes asked of it. */
class FakeWorktrees implements WorktreeSubsystem {
  async listTrashed() {
    if (this.failure) throw this.failure;
    return [];
  }
  async restoreWorktree(_path: string): Promise<void> {
    if (this.failure) throw this.failure;
  }
  readonly moves: MoveProjectWorktreeRequest[] = [];
  readonly nestedProjectListings: string[] = [];
  async moveProject(request: MoveProjectWorktreeRequest): Promise<{ from: string; to: string }> {
    this.moves.push(request);
    if (this.failure) throw this.failure;
    return { from: PATH, to: '/managed/project/checkout' };
  }
  readonly adoptions: AdoptWorktreeRequest[] = [];
  async adopt(request: AdoptWorktreeRequest): Promise<CreatedWorktree> {
    this.adoptions.push(request);
    if (this.failure) throw this.failure;
    return { worktree: VIEW, cwd: PATH };
  }
  readonly checks: { path: string; cwd?: string }[] = [];
  readonly removals: WorktreeRemovalRequest[] = [];
  readonly creations: CreateWorktreeRequest[] = [];
  readonly listings: string[] = [];
  readonly projectListings: string[] = [];

  constructor(private readonly failure?: WorktreeError) {}

  async list(): Promise<WorktreeListResponse> {
    if (this.failure) throw this.failure;
    return { worktrees: [VIEW], managedRoot: '/managed' };
  }

  async checkRemoval(path: string, cwd?: string): Promise<WorktreeRemovalDecision> {
    this.checks.push({ path, ...(cwd === undefined ? {} : { cwd }) });
    if (this.failure) throw this.failure;
    return DECISION;
  }

  async remove(input: WorktreeRemovalRequest): Promise<RemovedWorktree> {
    this.removals.push(input);
    if (this.failure) throw this.failure;
    return REMOVED;
  }

  async create(input: CreateWorktreeRequest): Promise<CreatedWorktree> {
    this.creations.push(input);
    if (this.failure) throw this.failure;
    return { worktree: VIEW, cwd: `${PATH}/packages/cli` };
  }

  async listRepo(commonDirectory: string): Promise<RepoWorktreeListResponse> {
    this.listings.push(commonDirectory);
    if (this.failure) throw this.failure;
    return { commonDirectory, worktrees: [], total: 0, truncated: false };
  }

  async listProjectRepo(project: string, commonDirectory?: string): Promise<RepoWorktreeListResponse> {
    this.projectListings.push(project);
    if (commonDirectory !== undefined) this.nestedProjectListings.push(commonDirectory);
    if (this.failure) throw this.failure;
    return { commonDirectory: '/recorded/.git', worktrees: [], total: 0, truncated: false };
  }
}

/** Calls one handler directly; the route spine (operator, capability, no-store) is the kernel's. */
const call = async (
  worktrees: WorktreeSubsystem,
  key: WorktreeRouteKey,
  spec: Omit<RequestOf, 'method' | 'path'> = {},
): Promise<ApiResponse> => {
  const [method = 'GET', path = '/'] = key.split(' ');
  return await worktreeRoutes(worktrees)[key](requestOf({ method, path, standing: AT_THE_MACHINE, ...spec }));
};

/** The ApiError a handler threw, with its message. */
const thrownBy = async (work: Promise<unknown>): Promise<unknown> =>
  await work.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('the managed-worktree mount', () => {
  it('should list retained trash, or an empty list when no checkout is retained', async () => {
    const rows = [
      {
        path: PATH,
        branch: 'feat/one',
        phase: 'held' as const,
        trashedAt: '2026-08-04T00:00:00.000Z',
        expiresAt: '2026-08-11T00:00:00.000Z',
      },
    ];
    const worktrees = Object.assign(new FakeWorktrees(), { listTrashed: async () => rows });
    should(jsonOf(await call(worktrees, 'GET /v1/worktrees/trash'))).eql(rows);
    should(jsonOf(await call(new FakeWorktrees(), 'GET /v1/worktrees/trash'))).eql([]);
  });

  it('should restore the named checkout once and return success only after completion', async () => {
    const restored: string[] = [];
    const worktrees = Object.assign(new FakeWorktrees(), {
      restoreWorktree: async (path: string) => {
        restored.push(path);
      },
    });
    const response = await call(worktrees, 'POST /v1/worktrees/restore', { body: { path: PATH } });
    should(response.status).equal(200);
    should(jsonOf(response)).eql({ restored: true });
    should(restored).eql([PATH]);
    for (const body of [{}, { path: '' }, { path: PATH, force: true }])
      should(await refusalOf(call(worktrees, 'POST /v1/worktrees/restore', { body }))).match({ status: 400 });
    should(restored).eql([PATH]);
  });

  it('should preserve the domain refusal from either retained-trash route', async () => {
    const refuseTrash = async (): Promise<never> => {
      throw new WorktreeError('unsafe_remove', 'the trash identity changed');
    };
    const worktrees = Object.assign(new FakeWorktrees(), { listTrashed: refuseTrash, restoreWorktree: refuseTrash });
    for (const key of ['GET /v1/worktrees/trash', 'POST /v1/worktrees/restore'] as const)
      should(await thrownBy(call(worktrees, key, { body: { path: PATH } }))).match({
        status: 409,
        code: 'unsafe_remove',
        message: 'the trash identity changed',
      });
  });

  it('should parse one reviewed move without accepting client paths, force flags or missing identity', async () => {
    const worktrees = new FakeWorktrees();
    const body = { project: 'p1', worktreeId: 'tracked-1', reviewedIdentity: 'a'.repeat(64) };
    const moved = await call(worktrees, 'POST /v1/worktrees/move', { body });
    should(moved.status).equal(200);
    should(jsonOf(moved)).eql({ from: PATH, to: '/managed/project/checkout' });
    should(worktrees.moves).eql([body]);
    for (const invalid of [
      { ...body, path: PATH },
      { ...body, destination: '/client/path' },
      { ...body, force: true },
      { project: 'p1', worktreeId: 'tracked-1' },
    ]) {
      should((await refusalOf(call(worktrees, 'POST /v1/worktrees/move', { body: invalid })))?.status).equal(400);
    }
    should(worktrees.moves).have.length(1);
    const refused = await thrownBy(
      call(new FakeWorktrees(new WorktreeError('unsafe_move', 'a live ferret arrived')), 'POST /v1/worktrees/move', {
        body,
      }),
    );
    should(refused).match({ status: 409, code: 'unsafe_move', message: 'a live ferret arrived' });
  });

  it('should put moves behind operator and filesystem.configure admission without caching', () => {
    should(actions.routes?.find(route => route.path === '/v1/worktrees/move')).match({
      method: 'POST',
      minimum: 'operator',
      caller: 'any',
      noStore: true,
      capability: { capability: 'filesystem', axis: 'configure' },
    });
  });

  it('should resolve a nested moveProject repository only through the registered project lookup', async () => {
    const worktrees = new FakeWorktrees();
    const response = await call(worktrees, 'GET /v1/worktrees/repo', {
      query: { moveProject: ' p1 ', commonDir: ' /recorded/nested/.git ' },
    });
    should(response.status).equal(200);
    should(worktrees.projectListings).eql(['p1']);
    should(worktrees.nestedProjectListings).eql(['/recorded/nested/.git']);
    should(worktrees.listings).be.empty();
    const invalidQueries: readonly Readonly<Record<string, string>>[] = [
      { moveProject: 'p1' },
      { moveProject: 'p1', commonDir: ' ' },
      { moveProject: 'p1', project: 'p1', commonDir: '/recorded/nested/.git' },
    ];
    for (const query of invalidQueries) {
      should(await refusalOf(call(worktrees, 'GET /v1/worktrees/repo', { query }))).match({
        status: 400,
        code: 'invalid_common_directory',
      });
    }
    const failed = await refusalOf(
      call(new FakeWorktrees(new WorktreeError('invalid_common_directory', 'not recorded')), 'GET /v1/worktrees/repo', {
        query: { moveProject: 'p1', commonDir: '/not-recorded/.git' },
      }),
    );
    should(failed).match({ status: 422, code: 'invalid_common_directory' });
  });
  it('should parse adoption through its strict path-only schema and preserve domain refusals', async () => {
    const worktrees = new FakeWorktrees();
    const response = await call(worktrees, 'POST /v1/worktrees/adopt', { body: { path: PATH } });
    should(response.status).equal(200);
    should(jsonOf(response)).match({ cwd: PATH, worktree: { path: PATH } });
    should(worktrees.adoptions).eql([{ path: PATH }]);
    const invalid = await refusalOf(
      call(worktrees, 'POST /v1/worktrees/adopt', { body: { path: PATH, origin: 'adopted' } }),
    );
    should(invalid?.status).equal(400);
    should(worktrees.adoptions).have.length(1);
    const refused = await refusalOf(
      call(new FakeWorktrees(new WorktreeError('unsafe_remove', 'foreign marker')), 'POST /v1/worktrees/adopt', {
        body: { path: PATH },
      }),
    );
    should(refused).match({ status: 409, code: 'unsafe_remove' });
  });
  it('should put adoption behind operator and filesystem.configure admission', () => {
    const adoption = actions.routes?.find(route => route.path === '/v1/worktrees/adopt');
    should(adoption).match({
      method: 'POST',
      minimum: 'operator',
      caller: 'any',
      noStore: true,
      capability: { capability: 'filesystem', axis: 'configure' },
    });
  });
  it('should key the handlers exactly as the manifest declares them', () => {
    // Act
    const routes = worktreeRoutes(new FakeWorktrees());

    // Assert
    should(Object.keys(routes)).eql([...WORKTREE_ROUTE_KEYS]);
    should(Object.keys(routes)).eql([
      'GET /v1/worktrees/trash',
      'POST /v1/worktrees/restore',
      'POST /v1/worktrees/move',
      'POST /v1/worktrees/adopt',
      'GET /v1/worktrees/removal',
      'GET /v1/worktrees/repo',
      'POST /v1/worktrees/remove',
      'GET /v1/worktrees',
      'POST /v1/worktrees',
    ]);
  });

  it('should serve the list', async () => {
    // Act
    const response = await call(new FakeWorktrees(), 'GET /v1/worktrees');

    // Assert
    should(response.status).equal(200);
    should(jsonOf(response)).match({ managedRoot: '/managed' });
  });

  it('should read the checkout and the caller directory from the query string', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const response = await call(worktrees, 'GET /v1/worktrees/removal', {
      query: { path: ` ${PATH} `, cwd: ' /work/ferretry ' },
    });

    // Assert
    should(response.status).equal(200);
    should(worktrees.checks).eql([{ path: PATH, cwd: '/work/ferretry' }]);
  });

  it('should treat a blank caller directory as none rather than as an empty claim', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    await call(worktrees, 'GET /v1/worktrees/removal', { query: { path: PATH, cwd: '   ' } });

    // Assert
    should(worktrees.checks).eql([{ path: PATH }]);
  });

  it('should refuse a check that names no checkout', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const blank = await refusalOf(call(worktrees, 'GET /v1/worktrees/removal', { query: { path: '  ' } }));
    const absent = await refusalOf(call(worktrees, 'GET /v1/worktrees/removal'));

    // Assert
    should([blank?.status, absent?.status]).eql([400, 400]);
    should(blank).match({ code: 'invalid_path' });
    should(worktrees.checks).be.empty();
  });

  it('should list a repository named by its common directory in the query string', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const response = await call(worktrees, 'GET /v1/worktrees/repo', {
      query: { commonDir: ' /work/ferretry/.git ' },
      standing: AT_THE_MACHINE,
    });

    // Assert
    should(response.status).equal(200);
    should(jsonOf(response)).match({ commonDirectory: '/work/ferretry/.git', total: 0, truncated: false });
    should(worktrees.listings).eql(['/work/ferretry/.git']);
  });

  it('should list a repository named by a project id, and take no directory beside it', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const response = await call(worktrees, 'GET /v1/worktrees/repo', { query: { project: ' p1 ' } });
    const both = await refusalOf(
      call(worktrees, 'GET /v1/worktrees/repo', { query: { project: 'p1', commonDir: '/etc/.git' } }),
    );

    // Assert
    should(response.status).equal(200);
    should(worktrees.projectListings).eql(['p1']);
    should(both).match({ status: 400, code: 'invalid_common_directory' });
    should(worktrees.listings).be.empty();
  });

  it('should refuse a repository listing that names no common directory, before asking anyone', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const blank = await refusalOf(call(worktrees, 'GET /v1/worktrees/repo', { query: { commonDir: '  ' } }));
    const absent = await refusalOf(call(worktrees, 'GET /v1/worktrees/repo'));

    // Assert
    should([blank?.status, absent?.status]).eql([400, 400]);
    should(blank).match({ code: 'invalid_common_directory' });
    should(worktrees.listings).be.empty();
  });

  it('should answer a common directory the domain refused as a 422 with its own code', async () => {
    // Arrange
    const failure = new WorktreeError('invalid_common_directory', 'commonDir must be an absolute path');

    // Act
    const refused = await refusalOf(
      call(new FakeWorktrees(failure), 'GET /v1/worktrees/repo', {
        query: { commonDir: 'x' },
        standing: AT_THE_MACHINE,
      }),
    );

    // Assert
    should(refused).match({ status: 422, code: 'invalid_common_directory' });
  });

  it('should carry every class of consent through to the removal', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const response = await call(worktrees, 'POST /v1/worktrees/remove', {
      body: {
        path: PATH,
        overrides: ['discard_worktree_changes'],
        deleteBranch: true,
        confirmations: ['delete_unmerged_branch'],
        currentWorkingDirectory: '/work/ferretry',
      },
    });

    // Assert
    should(response.status).equal(200);
    should(worktrees.removals[0]).match({
      overrides: ['discard_worktree_changes'],
      deleteBranch: true,
      confirmations: ['delete_unmerged_branch'],
      currentWorkingDirectory: '/work/ferretry',
    });
  });

  it('should refuse a removal body that invents a blanket force', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const refusal = await refusalOf(
      call(worktrees, 'POST /v1/worktrees/remove', {
        body: { path: PATH, overrides: [], deleteBranch: false, confirmations: [], force: true },
      }),
    );

    // Assert
    should(refusal?.status).equal(400);
    should(worktrees.removals).be.empty();
  });

  it('should fork from a body and answer with the directory to start work in', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const response = await call(worktrees, 'POST /v1/worktrees', {
      body: { sourcePath: '/work/ferretry', branch: 'feat/one', base: { kind: 'head' } },
    });

    // Assert
    should(response.status).equal(200);
    should(jsonOf(response)).match({ cwd: `${PATH}/packages/cli` });
    should(worktrees.creations[0]).match({ base: { kind: 'head' } });
  });

  it('should refuse a fork whose base is not one the contract defines', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const refusal = await refusalOf(
      call(worktrees, 'POST /v1/worktrees', {
        body: { sourcePath: '/work/ferretry', branch: 'feat/one', base: { kind: 'yesterday' } },
      }),
    );

    // Assert
    should(refusal?.status).equal(400);
    should(worktrees.creations).be.empty();
  });

  it('should refuse a relative fork source before the subsystem can touch filesystem or Git', async () => {
    // Arrange
    const worktrees = new FakeWorktrees();

    // Act
    const refusal = await refusalOf(
      call(worktrees, 'POST /v1/worktrees', { body: { sourcePath: 'packages/cli', branch: 'feat/one' } }),
    );

    // Assert
    should(refusal?.status).equal(400);
    should(worktrees.creations).be.empty();
  });

  it('should give each refusal its own status, so a client knows the next step', async () => {
    // Arrange
    const expected: ReadonlyArray<readonly [WorktreeErrorCode, number]> = [
      ['unknown_worktree', 404],
      ['unsafe_remove', 409],
      ['no_managed_root', 409],
      ['branch_in_use', 409],
      ['destination_exists', 409],
      ['unsafe_checkout_filter', 409],
      ['not_git_repository', 422],
      ['invalid_branch', 422],
      ['invalid_session_id', 422],
      ['invalid_group', 422],
      ['invalid_common_directory', 422],
      ['linked_checkout', 422],
      ['ambiguous_remote_branch', 422],
      ['unresolved_base', 422],
      ['registry_damaged', 500],
      ['verification_failed', 500],
      ['invalid_ownership_token', 500],
    ];

    // Act
    const actual: [WorktreeErrorCode, number | undefined][] = [];
    for (const [code] of expected) {
      const refusal = await refusalOf(
        call(new FakeWorktrees(new WorktreeError(code, `refused: ${code}`)), 'GET /v1/worktrees'),
      );
      actual.push([code, refusal?.status]);
    }

    // Assert
    should(actual).eql(expected.map(entry => [...entry]));
  });

  it('should name every blocker in the refusal, since the check the caller would ask is the one they asked', async () => {
    // Arrange
    const failure = new WorktreeError('unsafe_remove', 'refusing to remove /managed/x: staged_changes: it has edits', [
      { code: 'staged_changes', message: 'it has edits', override: 'discard_worktree_changes' },
    ]);

    // Act
    const thrown = await thrownBy(
      call(new FakeWorktrees(failure), 'POST /v1/worktrees/remove', {
        body: { path: PATH, overrides: [], deleteBranch: false, confirmations: [] },
      }),
    );

    // Assert
    should(thrown).be.instanceOf(ApiError);
    should(thrown).match({ status: 409, code: 'unsafe_remove', message: /staged_changes: it has edits/u });
  });

  it('should let an error that is not this domain answer as the defect it is', async () => {
    // Arrange
    const worktrees: WorktreeSubsystem = {
      listTrashed: async () => [],
      restoreWorktree: async () => {},
      moveProject: async () => ({ from: PATH, to: '/managed/project/checkout' }),
      list: async () => {
        throw new Error('the disk fell off');
      },
      checkRemoval: async () => DECISION,
      remove: async () => REMOVED,
      create: async () => ({ worktree: VIEW, cwd: PATH }),
      adopt: async () => ({ worktree: VIEW, cwd: PATH }),
      listRepo: async () => ({ commonDirectory: '/r/.git', worktrees: [], total: 0, truncated: false }),
      listProjectRepo: async () => ({ commonDirectory: '/r/.git', worktrees: [], total: 0, truncated: false }),
    };

    // Act
    const thrown = await thrownBy(call(worktrees, 'GET /v1/worktrees'));

    // Assert — not restated as a domain refusal; the kernel answers 500 with a fixed message
    should(thrown).be.instanceOf(Error);
    should(thrown).not.be.instanceOf(ApiError);
  });
});

it('the current module without a managed root refuses both trash routes', async () => {
  const { buildWorktrees } = await import('../../../../../daemon/modules/worktrees.ts');
  const { fixedClock, MemoryStateFolder } = await import('@ferretry/kernel/testing');
  const { WorktreesFile } = await import('../../../../../contract/index.ts');
  const built = buildWorktrees({
    state: new MemoryStateFolder().port([WorktreesFile]),
    clock: fixedClock('2026-11-16T00:00:00.000Z'),
    sessions: async () => [],
    terminalRoots: async () => [],
    newId: () => 'unused',
  });
  await should(built.routes['GET /v1/worktrees/trash']({} as never)).be.rejectedWith({ code: 'no_managed_root' });
  await should(
    built.routes['POST /v1/worktrees/restore']({
      request: { text: async () => JSON.stringify({ path: PATH }) },
    } as never),
  ).be.rejectedWith({ code: 'no_managed_root' });
});
