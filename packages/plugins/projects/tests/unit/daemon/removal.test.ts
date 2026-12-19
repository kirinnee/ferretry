import { describe, expect, test } from 'bun:test';
import type {
  ManagedWorktreeSummary,
  RepoWorktreeRow,
  WorktreeRemovalBlocker,
  WorktreeRemovalOverride,
} from '@ferretry/core-ferrets/contract';
import { projectGroup } from '@ferretry/core-ferrets/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import type { ProjectInfo, RemoveProjectAnswer } from '../../../contract/index.ts';
import { removalPreviewRoute, removeRoute } from '../../../daemon/features/removal/routes.ts';
import { ProjectRemoval, type RemovalFerrets } from '../../../daemon/features/removal/service.ts';
import { fakeMachine, registryOver } from './support.ts';

const HEAD = 'a'.repeat(40);

/** One worktree as the fake Ferrets reports it. */
interface Spec {
  readonly path: string;
  readonly branch?: string;
  readonly tracked?: 'managed' | 'adopted' | 'none';
  /** Commits ahead of the upstream (unpushed). */
  readonly ahead?: number;
  readonly upstream?: string;
  readonly dirty?: readonly ('unstaged_changes' | 'untracked_content')[];
  readonly ferrets?: readonly { id: string; active: boolean }[];
  /** A blocker nothing the person ticks clears. */
  readonly stopped?: string;
  /** Removal of this one is refused by Ferrets. */
  readonly refuses?: boolean;
  readonly commonDirectory?: string;
}

const MAIN_A = '/work/alpha';
const COMMON_A = '/work/alpha/.git';

/** A machine of worktrees: what Ferrets lists, what it would let go, and every call made on it. */
function world(
  specs: readonly Spec[],
  options: { unreadable?: readonly string[]; records?: ManagedWorktreeSummary[] } = {},
) {
  const removals: { path: string; overrides: readonly WorktreeRemovalOverride[]; recordPresent: boolean }[] = [];
  const gone = new Set<string>();
  let recordPresent: () => Promise<boolean> = async () => true;
  const rowOf = (spec: Spec): RepoWorktreeRow => ({
    path: spec.path,
    main: false,
    bare: false,
    tracked: spec.tracked ?? 'managed',
    live: {
      detached: false,
      ...(spec.branch === undefined ? {} : { branch: spec.branch }),
      ...(spec.ahead === undefined ? {} : { ahead: spec.ahead }),
      ...(spec.upstream === undefined ? {} : { upstream: spec.upstream }),
      undetermined: [],
    },
    ferrets: [...(spec.ferrets ?? [])].map(ferret => ({ ...ferret, activity: 'working' as const })),
  });
  const ferrets: RemovalFerrets = {
    repoWorktrees: async commonDir => {
      if (options.unreadable?.includes(commonDir)) throw new Error('not a repository');
      const here = specs.filter(spec => (spec.commonDirectory ?? COMMON_A) === commonDir && !gone.has(spec.path));
      return {
        commonDirectory: commonDir,
        worktrees: [
          {
            path: commonDir.replace(/\/\.git$/u, ''),
            main: true,
            bare: false,
            tracked: 'none',
            live: { detached: false, undetermined: [] },
          },
          ...here.map(rowOf),
        ],
        total: here.length + 1,
        truncated: false,
      };
    },
    checkWorktreeRemoval: async path => {
      const spec = specs.find(each => each.path === path);
      if (spec === undefined) throw new Error('unknown worktree');
      const blockers: WorktreeRemovalBlocker[] = [
        ...((spec.ahead ?? 0) > 0
          ? [
              {
                code: 'unpushed_commits' as const,
                message: `${spec.ahead} commits ahead`,
                override: 'accept_unpushed_commits' as const,
              },
            ]
          : []),
        ...(spec.dirty ?? []).map(code => ({
          code,
          message: 'it has changes',
          override: 'discard_worktree_changes' as const,
        })),
        ...(spec.stopped === undefined ? [] : [{ code: 'live_terminal' as const, message: spec.stopped }]),
      ];
      // The real Ferrets rule (adapters/worktrees/service.ts): an identity only when every blocker can be cleared by an override.
      const provable = blockers.every(blocker => blocker.override !== undefined);
      return {
        removable: blockers.length === 0,
        ...(provable
          ? {
              reviewedIdentity: {
                recordId: 'r',
                branchRef: `refs/heads/${spec.branch ?? 'b'}`,
                checkout: '1:2',
                head: HEAD,
              },
            }
          : {}),
        path,
        branch: spec.branch ?? 'b',
        head: HEAD,
        blockers,
      };
    },
    removeProjectWorktree: async request => {
      const spec = specs.find(each => each.path === request.path);
      if (spec === undefined || spec.refuses === true) throw new Error('Ferrets refused');
      removals.push({ path: request.path, overrides: request.overrides, recordPresent: await recordPresent() });
      gone.add(request.path);
      return {
        path: request.path,
        branch: spec.branch ?? 'b',
        branchRetained: true,
        removedAt: '2026-12-14T00:00:00.000Z' as never,
        branchBlockers: [],
      };
    },
    managedWorktrees: async () => options.records ?? [],
    get: async id => ({ id, name: `ferret-${id}` }) as never,
  };
  return { ferrets, removals, gone, onRecord: (read: () => Promise<boolean>) => (recordPresent = read) };
}

const setup = async (specs: readonly Spec[], options: Parameters<typeof world>[1] = {}) => {
  const machine = fakeMachine([MAIN_A], { [MAIN_A]: COMMON_A });
  const { registry, store } = registryOver(machine);
  const added = await registry.register({ kind: 'existing-folder', path: MAIN_A });
  if (!added.ok) throw new Error('setup');
  const project: ProjectInfo = added.value;
  const fake = world(specs, options);
  fake.onRecord(async () => (await registry.find(project.id)) !== undefined);
  const removal = new ProjectRemoval({ registry, ferrets: () => fake.ferrets });
  return { removal, registry, store, project, fake, machine };
};

const refusal = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('it was not refused');
};

const WT1 = '/work/alpha-worktrees/feat-a';
const WT2 = '/work/alpha-worktrees/feat-b';
const WT3 = '/work/alpha-worktrees/feat-c';

describe('the removal preview', () => {
  test('lists every worktree of the project once: its repositories, and the ones filed under its group folder', async () => {
    const STRAY_COMMON = '/elsewhere/other/.git';
    const group = '/home/me/.ferretry-worktrees';
    const { removal, project } = await setup(
      [
        { path: WT1, branch: 'one' },
        { path: WT2, branch: 'two' },
        // A repository the project no longer lists, whose checkout Ferretry filed under the project's group folder:
        { path: `${group}/${projectGroupOf()}/other-ab12/feat-nav-cd34`, branch: 'nav', commonDirectory: STRAY_COMMON },
        // The same repository, a checkout filed under ANOTHER project's folder: not this project's.
        { path: `${group}/someone-else/other-ab12/feat-x-cd34`, branch: 'x', commonDirectory: STRAY_COMMON },
      ],
      {
        // Ferrets reports WT1 twice (a record and the listing): one row.
        records: [
          record(WT1, COMMON_A),
          record(`${group}/${projectGroupOf()}/other-ab12/feat-nav-cd34`, STRAY_COMMON),
          record(`${group}/someone-else/other-ab12/feat-x-cd34`, STRAY_COMMON),
        ],
      },
    );
    const preview = await removal.preview(project.id);
    expect(preview?.worktrees.map(worktree => worktree.id)).toEqual([
      WT1,
      WT2,
      `${group}/${projectGroupOf()}/other-ab12/feat-nav-cd34`,
    ]);
    expect(preview?.unreadable).toEqual([]);
    expect(preview?.folder).toBe(MAIN_A);
  });

  test('says what each would lose: unpushed commits, uncommitted work, the remote branch and who is working in it', async () => {
    const { removal, project } = await setup([
      {
        path: WT1,
        branch: 'one',
        ahead: 2,
        upstream: 'refs/remotes/origin/one',
        dirty: ['unstaged_changes', 'untracked_content'],
      },
      {
        path: WT2,
        branch: 'two',
        ahead: 0,
        upstream: 'refs/remotes/origin/two',
        ferrets: [
          { id: 'f1', active: true },
          { id: 'f2', active: false },
        ],
      },
      { path: WT3, branch: 'three', tracked: 'none', ahead: 1 },
    ]);
    const [one, two, three] = (await removal.preview(project.id))?.worktrees ?? [];
    expect(three).toMatchObject({ fate: 'leave', tracked: 'none' });
    expect(one).toMatchObject({
      fate: 'remove',
      unpushed: { state: 'some', commits: 2, upstream: 'refs/remotes/origin/one' },
      remoteBranch: 'yes',
      dirty: ['unstaged', 'untracked'],
    });
    expect(two).toMatchObject({ unpushed: { state: 'none' }, dirty: [], ferrets: [{ id: 'f1', name: 'ferret-f1' }] });
  });

  test('a project that is not there has no preview', async () => {
    const { removal } = await setup([]);
    expect(await removal.preview('00000000-0000-4000-8000-0000000000ff' as never)).toBeUndefined();
  });
});

describe('another project’s worktrees are never this project’s to remove', () => {
  /** A project at /work/alpha (a repository), and a parent project at /work that lists that repository among its own. */
  const nested = async (specs: readonly Spec[]) => {
    const machine = fakeMachine(['/work', MAIN_A], { [MAIN_A]: COMMON_A });
    const { registry, store } = registryOver(machine);
    const child = await registry.register({ kind: 'existing-folder', path: MAIN_A });
    const parent = await registry.register({ kind: 'existing-folder', path: '/work' });
    if (!child.ok || !parent.ok) throw new Error('setup');
    await registry.recordRepos(parent.value.id, [{ path: 'alpha' }], true);
    const fake = world(specs);
    const removal = new ProjectRemoval({ registry, ferrets: () => fake.ferrets });
    const under = (owner: ProjectInfo, tail: string) => `/work-worktrees/${projectGroup(owner)}/${tail}`;
    return { removal, store, fake, child: child.value, parent: parent.value, under };
  };

  test('deleting the parent takes only what Ferretry filed under the parent’s own folder, never the nested project’s', async () => {
    const probe = await nested([]);
    const mine = probe.under(probe.parent, 'alpha-ab12/feat-mine-cd34');
    const theirs = probe.under(probe.child, 'alpha-ab12/feat-theirs-cd34');
    const loose = '/work/alpha-worktrees/loose';
    const { removal, parent, fake } = await nested([
      { path: mine, branch: 'mine' },
      { path: theirs, branch: 'theirs' },
      { path: loose, branch: 'loose' },
    ]);
    expect((await removal.preview(parent.id))?.worktrees.map(each => each.id)).toEqual([mine]);
    const answer = await removal.remove(parent.id, { worktrees: 'remove' });
    expect(answer.removed).toEqual([mine]);
    expect(fake.removals.map(call => call.path)).toEqual([mine]);
  });

  test('deleting the nested project does not take the parent’s or an unfiled checkout of the shared repository', async () => {
    const probe = await nested([]);
    const mine = probe.under(probe.child, 'alpha-ab12/feat-mine-cd34');
    const theirs = probe.under(probe.parent, 'alpha-ab12/feat-theirs-cd34');
    const { removal, child, fake } = await nested([
      { path: mine, branch: 'mine' },
      { path: theirs, branch: 'theirs' },
      { path: '/work/alpha-worktrees/loose', branch: 'loose' },
    ]);
    const answer = await removal.remove(child.id, { worktrees: 'remove' });
    expect(answer.removed).toEqual([mine]);
    expect(fake.removals.map(call => call.path)).toEqual([mine]);
  });

  test('a checkout filed under this project that holds or sits inside another project is left, naming it, and never removed', async () => {
    const probe = await nested([]);
    const plain = probe.under(probe.parent, 'alpha-ab12/feat-plain-cd34');
    const holder = probe.under(probe.parent, 'alpha-ab12/feat-holder-cd34');
    const inner = `${holder}/sub`;
    const machine = fakeMachine(['/work', MAIN_A, inner], { [MAIN_A]: COMMON_A, [inner]: `${inner}/.git` });
    const { registry } = registryOver(machine);
    const child = await registry.register({ kind: 'existing-folder', path: MAIN_A });
    const parent = await registry.register({ kind: 'existing-folder', path: '/work' });
    const stranger = await registry.register({ kind: 'existing-folder', path: inner });
    if (!child.ok || !parent.ok || !stranger.ok) throw new Error('setup');
    await registry.recordRepos(parent.value.id, [{ path: 'alpha' }], true);
    const fake = world([
      { path: plain, branch: 'plain' },
      { path: holder, branch: 'holder' },
    ]);
    const removal = new ProjectRemoval({ registry, ferrets: () => fake.ferrets });

    const shown = (await removal.preview(parent.value.id))?.worktrees ?? [];
    expect(shown.map(each => [each.id, each.fate])).toEqual([
      [holder, 'leave'],
      [plain, 'remove'],
    ]);
    const held = shown.find(each => each.id === holder);
    expect(held?.reason).toContain(stranger.value.name);
    expect(held?.reason).toContain(inner);
    expect(held?.stoppedBy).toEqual([]);

    const answer = await removal.remove(parent.value.id, { worktrees: 'remove' });
    expect(answer.removed).toEqual([plain]);
    expect(answer.left).toEqual([{ id: holder, reason: held?.reason ?? '' }]);
    expect(fake.removals.map(call => call.path)).toEqual([plain]);
  });

  test('a repository nobody else holds still gives up every checkout of it, except one filed under another project', async () => {
    const machine = fakeMachine([MAIN_A, '/other'], { [MAIN_A]: COMMON_A, '/other': '/other/.git' });
    const { registry } = registryOver(machine);
    const first = await registry.register({ kind: 'existing-folder', path: MAIN_A });
    const second = await registry.register({ kind: 'existing-folder', path: '/other' });
    if (!first.ok || !second.ok) throw new Error('setup');
    const filedUnderSecond = `/work/alpha-worktrees/${projectGroup(second.value)}/alpha-ab12/feat-cd34`;
    const fake = world([
      { path: WT1, branch: 'one' },
      { path: filedUnderSecond, branch: 'second' },
      // A checkout that is, or holds, another project's folder is never listed either.
      { path: '/other', branch: 'home' },
    ]);
    const removal = new ProjectRemoval({ registry, ferrets: () => fake.ferrets });
    expect((await removal.preview(first.value.id))?.worktrees.map(each => each.id)).toEqual([WT1]);
  });
});

describe('deleting a project and its worktrees', () => {
  test('a live ferret stops it, by name, and nothing is removed', async () => {
    const { removal, project, store, fake } = await setup([
      { path: WT1, branch: 'one', ferrets: [{ id: 'f1', active: true }] },
      { path: WT2, branch: 'two' },
    ]);
    const refused = await refusal(() => removal.remove(project.id, { worktrees: 'remove' }));
    expect(refused).toMatchObject({ status: 409, code: 'worktree_ferret_live' });
    expect(refused.message).toContain('ferret-f1');
    expect(fake.removals).toEqual([]);
    expect(store.file.projects).toHaveLength(1);
  });

  test('a worktree nothing the person ticks can clear (a live terminal) stops it', async () => {
    const { removal, project, fake } = await setup([
      { path: WT1, branch: 'one', stopped: '1 live terminal(s) still use the checkout' },
    ]);
    const refused = await refusal(() =>
      removal.remove(project.id, { worktrees: 'remove', accept: { unpushed: [WT1], dirty: [WT1] } }),
    );
    expect(refused).toMatchObject({ status: 409, code: 'worktree_stopped' });
    expect(fake.removals).toEqual([]);
  });

  test('unpushed commits and uncommitted files stop it until each is accepted, for that worktree only', async () => {
    const { removal, project, fake, store } = await setup([
      { path: WT1, branch: 'one', ahead: 3, upstream: 'refs/remotes/origin/one' },
      { path: WT2, branch: 'two', dirty: ['untracked_content'] },
      { path: WT3, branch: 'three', ahead: 1, dirty: ['unstaged_changes'] },
    ]);
    const none = await refusal(() => removal.remove(project.id, { worktrees: 'remove' }));
    expect(none).toMatchObject({ status: 409, code: 'worktree_loss_unaccepted' });
    expect(none.extra).toEqual({ removed: [], worktrees: [WT1, WT2, WT3] });
    // Ticking the wrong class for a worktree is still a refusal (WT3 has both).
    const partial = await refusal(() =>
      removal.remove(project.id, { worktrees: 'remove', accept: { unpushed: [WT1, WT3], dirty: [WT2] } }),
    );
    expect(partial.extra).toEqual({ removed: [], worktrees: [WT3] });
    expect(fake.removals).toEqual([]);

    const answer = await removal.remove(project.id, {
      worktrees: 'remove',
      accept: { unpushed: [WT1, WT3], dirty: [WT2, WT3] },
    });
    expect(answer.removed).toEqual([WT1, WT2, WT3]);
    // Each override is sent only for the worktree whose own box was ticked.
    expect(fake.removals.map(call => [call.path, call.overrides])).toEqual([
      [WT1, ['accept_unpushed_commits']],
      [WT2, ['discard_worktree_changes']],
      [WT3, ['accept_unpushed_commits', 'discard_worktree_changes']],
    ]);
    expect(store.file.projects).toEqual([]);
  });

  test('the record goes last: every worktree is removed while the project is still there', async () => {
    const { removal, project, fake, registry } = await setup([
      { path: WT1, branch: 'one' },
      { path: WT2, branch: 'two' },
    ]);
    await removal.remove(project.id, { worktrees: 'remove' });
    expect(fake.removals.map(call => call.recordPresent)).toEqual([true, true]);
    expect(await registry.find(project.id)).toBeUndefined();
  });

  test('a worktree that will not go stops the rest, keeps the record and says which went; a retry finishes', async () => {
    const specs: Spec[] = [
      { path: WT1, branch: 'one' },
      { path: WT2, branch: 'two', refuses: true },
      { path: WT3, branch: 'three' },
    ];
    const { removal, project, fake, store } = await setup(specs);
    const stopped = await refusal(() => removal.remove(project.id, { worktrees: 'remove' }));
    expect(stopped).toMatchObject({ status: 409, code: 'worktree_removal_partial' });
    expect(stopped.extra).toEqual({ removed: [WT1], worktrees: [WT2, WT3] });
    expect(stopped.message).toContain(WT2);
    expect(store.file.projects).toHaveLength(1);
    expect(fake.removals.map(call => call.path)).toEqual([WT1]);

    // The cause is fixed and the same call is asked again: WT1 is gone from Git's list, so only the rest is asked for.
    (specs[1] as { refuses?: boolean }).refuses = false;
    const again = await removal.remove(project.id, { worktrees: 'remove' });
    expect(again.removed).toEqual([WT2, WT3]);
    expect(fake.removals.map(call => call.path)).toEqual([WT1, WT2, WT3]);
    expect(store.file.projects).toEqual([]);
  });

  test('the project’s own folder and a hand-made worktree stay; the folder is never asked to go', async () => {
    // The project was registered at a linked worktree, so Git lists its own folder as a (non-main) worktree.
    const { removal, project, fake } = await setup([
      { path: MAIN_A, branch: 'home' },
      { path: WT1, branch: 'one' },
      { path: WT2, branch: 'two', tracked: 'none' },
    ]);
    const answer = await removal.remove(project.id, { worktrees: 'remove' });
    expect(answer.removed).toEqual([WT1]);
    expect(answer.left.map(each => each.id).sort()).toEqual([MAIN_A, WT2].sort());
    expect(fake.removals.map(call => call.path)).toEqual([WT1]);
  });

  test('a repository Ferrets cannot read stops it before anything goes', async () => {
    const { removal, project, fake, store } = await setup([{ path: WT1, branch: 'one' }], { unreadable: [COMMON_A] });
    expect(await refusal(() => removal.remove(project.id, { worktrees: 'remove' }))).toMatchObject({
      status: 409,
      code: 'worktrees_unreadable',
    });
    expect(fake.removals).toEqual([]);
    expect(store.file.projects).toHaveLength(1);
  });

  test('with Ferrets away it will not remove worktrees, and says why', async () => {
    const { registry, project } = await setup([]);
    const removal = new ProjectRemoval({ registry, ferrets: () => undefined });
    expect(await refusal(() => removal.remove(project.id, { worktrees: 'remove' }))).toMatchObject({
      status: 503,
      code: 'worktrees_unavailable',
    });
    expect(await registry.find(project.id)).toBeDefined();
  });

  test('keep forgets the project and touches no worktree, Ferrets or not', async () => {
    const { removal, project, fake, store } = await setup([{ path: WT1, branch: 'one', ahead: 4 }]);
    const answer = await removal.remove(project.id, { worktrees: 'keep' });
    expect(answer).toMatchObject({ project: { id: project.id }, removed: [], left: [] });
    expect(fake.removals).toEqual([]);
    expect(store.file.projects).toEqual([]);
  });

  test('no such project is 404', async () => {
    const { removal } = await setup([]);
    expect(
      await refusal(() => removal.remove('00000000-0000-4000-8000-0000000000ff' as never, { worktrees: 'keep' })),
    ).toMatchObject({ status: 404 });
  });
});

describe('the routes', () => {
  const callWith = (body: unknown, id: string): CallContext =>
    ({
      request: { text: async () => (body === undefined ? '' : JSON.stringify(body)) },
      params: new Map([['id', id]]),
    }) as unknown as CallContext;
  const noAudit = { record: () => undefined, log: { error: () => undefined } };

  test('a DELETE with no body is keep: it answers the record and leaves worktrees alone', async () => {
    const { removal, project, fake } = await setup([{ path: WT1, branch: 'one', ahead: 2 }]);
    const response = await removeRoute(removal, noAudit)(callWith(undefined, project.id));
    expect(response.status).toBe(200);
    expect((JSON.parse(String(response.body)) as RemoveProjectAnswer).project.id).toBe(project.id);
    expect(fake.removals).toEqual([]);
  });

  test('each worktree that goes is written to the audit log by its folder, never its content', async () => {
    const { removal, project } = await setup([{ path: WT1, branch: 'one' }]);
    const lines: unknown[] = [];
    const call = {
      ...callWith({ worktrees: 'remove' }, project.id),
      credential: { tokenClass: 'device', principal: { holder: 'phone' } },
    };
    await removeRoute(removal, {
      record: () => async draft => void lines.push(draft),
      log: { error: () => undefined },
    })(call as unknown as CallContext);
    expect(lines).toEqual([
      expect.objectContaining({
        subject: project.id,
        outcome: 'succeeded',
        actor: { kind: 'device', deviceId: 'phone' },
        detail: { worktree: WT1 },
      }),
    ]);
  });

  test('an audit line that cannot be written is said and does not undo the removal', async () => {
    const { removal, project, store } = await setup([{ path: WT1, branch: 'one' }]);
    const said: string[] = [];
    await removeRoute(removal, {
      record: () => async () => {
        throw new Error('disk full');
      },
      log: { error: message => void said.push(message) },
    })(callWith({ worktrees: 'remove' }, project.id));
    expect(said).toHaveLength(1);
    expect(store.file.projects).toEqual([]);
  });

  test('a body that is not the request is 400, and an unusable id is 400 before anything is read', async () => {
    const { removal, project } = await setup([]);
    expect(
      await refusal(() => removeRoute(removal, noAudit)(callWith({ worktrees: 'all' }, project.id))),
    ).toMatchObject({ status: 400 });
    expect(await refusal(() => removeRoute(removal, noAudit)(callWith(undefined, 'not-an-id')))).toMatchObject({
      status: 400,
      code: 'invalid_project_id',
    });
  });

  test('GET removal answers the preview, and 404 for a project nobody holds', async () => {
    const { removal, project } = await setup([{ path: WT1, branch: 'one' }]);
    const response = await removalPreviewRoute(removal)(callWith(undefined, project.id));
    expect((JSON.parse(String(response.body)) as { worktrees: { id: string }[] }).worktrees[0]?.id).toBe(WT1);
    expect(
      await refusal(() => removalPreviewRoute(removal)(callWith(undefined, '00000000-0000-4000-8000-0000000000ff'))),
    ).toMatchObject({
      status: 404,
    });
  });
});

/** The group folder Ferretry files the first test project's checkouts under (its id, which a rename never changes). */
function projectGroupOf(): string {
  return projectGroup({ id: '00000000-0000-4000-8000-000000000001' });
}

function record(path: string, commonDirectory: string): ManagedWorktreeSummary {
  return {
    path,
    branch: 'b',
    repositoryRoot: commonDirectory.replace(/\/\.git$/u, ''),
    commonDirectory,
    relativeCwd: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    initialHead: HEAD,
    branchPreexisted: false,
  };
}
