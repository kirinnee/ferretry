import { describe, it } from 'bun:test';
import should from 'should';
import type {
  ProjectInfo,
  ProjectList,
  MoveProjectRequest,
  ProjectRemovalPreview,
  RegisterProjectRequest,
  RemovalWorktree,
  RemoveProjectAnswer,
  RemoveProjectRequest,
} from '../../../contract/index.ts';
import { type ProjectGateway, ProjectController, renderProjects } from '../../../cli/lib/project-controller.ts';

const FERRETRY: ProjectInfo = {
  id: '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10' as ProjectInfo['id'],
  name: 'ferretry',
  path: '/work/ferretry',
  source: 'existing-folder',
  createdAt: '2026-10-30T10:00:00.000Z' as ProjectInfo['createdAt'],
  git: { commonDirectory: '/work/ferretry/.git' },
};

const DOTFILES: ProjectInfo = {
  ...FERRETRY,
  id: '6c0e1f52-8d47-4d6a-9a31-0d2f1b7e4c55' as ProjectInfo['id'],
  name: 'dotfiles',
  path: '/work/dotfiles',
};

/** A registry that dedupes the way the daemon does: the same path answers with the record it has. */
class FakeRegistry implements ProjectGateway {
  readonly registered: RegisterProjectRequest[] = [];
  readonly removed: string[] = [];
  readonly moves: { id: string; request: MoveProjectRequest }[] = [];
  readonly requests: RemoveProjectRequest[] = [];
  /** The worktrees each project would lose, by project id. */
  readonly worktrees = new Map<string, readonly RemovalWorktree[]>();

  constructor(private list: ProjectList = []) {}

  projects(): Promise<ProjectList> {
    return Promise.resolve(this.list);
  }

  register(request: RegisterProjectRequest): Promise<ProjectInfo> {
    this.registered.push(request);
    const existing = this.list.find(project => project.path === request.path);
    if (existing !== undefined) return Promise.resolve(existing);
    const created = { ...DOTFILES, path: request.path, name: request.name ?? 'dotfiles' };
    this.list = [...this.list, created];
    return Promise.resolve(created);
  }

  move(id: string, request: MoveProjectRequest): Promise<ProjectInfo> {
    this.moves.push({ id, request });
    const found = this.list.find(project => project.id === id);
    if (found === undefined) return Promise.reject(new Error('not found'));
    const moved = { ...found, path: request.folder };
    this.list = this.list.map(project => (project.id === id ? moved : project));
    return Promise.resolve(moved);
  }

  removalPreview(id: string): Promise<ProjectRemovalPreview> {
    const found = this.list.find(project => project.id === id);
    if (found === undefined) return Promise.reject(new Error('not found'));
    return Promise.resolve({
      project: { id: found.id, name: found.name },
      folder: found.path,
      worktrees: [...(this.worktrees.get(id) ?? [])],
      unreadable: [],
      truncated: false,
    });
  }

  remove(id: string, request: RemoveProjectRequest): Promise<RemoveProjectAnswer> {
    this.removed.push(id);
    this.requests.push(request);
    const found = this.list.find(project => project.id === id);
    if (found === undefined) return Promise.reject(new Error('not found'));
    this.list = this.list.filter(project => project.id !== id);
    const going = request.worktrees === 'remove' ? (this.worktrees.get(id) ?? []).map(worktree => worktree.id) : [];
    return Promise.resolve({ project: found, removed: going, left: [] });
  }
}

const harness = (list: ProjectList = []) => {
  const gateway = new FakeRegistry(list);
  const lines: string[] = [];
  const controller = new ProjectController(gateway, { success: line => lines.push(line) }, '/work/dotfiles', 'fy');
  return { controller, gateway, lines };
};

describe('fy project add', () => {
  it("should register `.` as the caller's folder, an absolute path", async () => {
    const { controller, gateway, lines } = harness();
    await controller.add('.', {});
    should(gateway.registered).eql([{ kind: 'existing-folder', path: '/work/dotfiles' }]);
    should(lines[0]).equal(`registered: dotfiles  ${DOTFILES.id}  /work/dotfiles`);
  });

  it('should resolve a relative path against the caller, not the daemon', async () => {
    const { controller, gateway } = harness();
    await controller.add('../notes', { name: 'Notes' });
    should(gateway.registered).eql([{ kind: 'existing-folder', path: '/work/notes', name: 'Notes' }]);
  });

  it('should send an absolute path as it is', async () => {
    const { controller, gateway } = harness();
    await controller.add('/srv/site', {});
    should(gateway.registered[0]?.path).equal('/srv/site');
  });

  it('should print the project already registered for that folder and change nothing', async () => {
    const { controller, lines } = harness([FERRETRY]);
    await controller.add('/work/ferretry', {});
    should(lines[0]).equal(`already registered: ferretry  ${FERRETRY.id}  /work/ferretry`);
  });

  it('should say in JSON whether the project was created', async () => {
    const fresh = harness();
    await fresh.controller.add('.', { json: true });
    should(JSON.parse(fresh.lines[0] ?? '')).have.property('created', true);
    const again = harness([FERRETRY]);
    await again.controller.add('/work/ferretry', { json: true });
    should(JSON.parse(again.lines[0] ?? '')).have.properties({ created: false, project: FERRETRY });
  });

  it('should refuse a blank folder or a blank name before calling the daemon', async () => {
    const { controller, gateway } = harness();
    await should(controller.add('  ', {})).be.rejectedWith(/say which folder: fy project add <path>/u);
    await should(controller.add('.', { name: ' ' })).be.rejectedWith(/--name must not be blank/u);
    should(gateway.registered).be.empty();
  });
});

describe('fy project move', () => {
  it('should point the project, found by name, at the new folder read against the caller, and say so', async () => {
    const { controller, gateway, lines } = harness([FERRETRY]);
    await controller.move('Ferretry', '../moved/ferretry', {});
    should(gateway.moves).eql([{ id: FERRETRY.id, request: { folder: '/work/moved/ferretry' } }]);
    should(lines[0]).equal(`moved: ferretry  ${FERRETRY.id}  /work/moved/ferretry`);
  });

  it('should find the project by its id or by the folder it used to be in, and send an absolute folder as it is', async () => {
    const byId = harness([FERRETRY]);
    await byId.controller.move(FERRETRY.id, '/srv/a', {});
    should(byId.gateway.moves[0]).eql({ id: FERRETRY.id, request: { folder: '/srv/a' } });
    const byFolder = harness([FERRETRY]);
    await byFolder.controller.move('/work/ferretry', '/srv/b', {});
    should(byFolder.gateway.moves[0]?.id).equal(FERRETRY.id);
  });

  it('should say "already there" when the folder did not change, and print JSON on request', async () => {
    const same = harness([FERRETRY]);
    await same.controller.move('ferretry', '/work/ferretry', {});
    should(same.lines[0]).startWith('already there: ferretry');
    const json = harness([FERRETRY]);
    await json.controller.move('ferretry', '/srv/a', { json: true });
    should(JSON.parse(json.lines[0] ?? '')).have.property('path', '/srv/a');
  });

  it("should carry the person's yes to the home folder, and only when it was given", async () => {
    const yes = harness([FERRETRY]);
    await yes.controller.move('ferretry', '/home/me', { confirmHome: true });
    should(yes.gateway.moves[0]?.request).eql({ folder: '/home/me', confirmHome: true });
  });

  it('should refuse a blank project or folder, and a project nobody has, before moving anything', async () => {
    const { controller, gateway } = harness([FERRETRY]);
    await should(controller.move(' ', '/a', {})).be.rejectedWith(/say which project and where it is now/u);
    await should(controller.move('ferretry', ' ', {})).be.rejectedWith(/say which project and where it is now/u);
    await should(controller.move('ghost', '/a', {})).be.rejectedWith(/no project "ghost"/u);
    should(gateway.moves).be.empty();
  });
});

describe('fy project list', () => {
  it('should list every project by name, with its id and folder', async () => {
    const { controller, lines } = harness([FERRETRY, DOTFILES]);
    await controller.list({});
    should(lines[0]).equal(
      [`dotfiles  ${DOTFILES.id}  /work/dotfiles`, `ferretry  ${FERRETRY.id}  /work/ferretry`].join('\n'),
    );
  });

  it('should print the registry as JSON on request', async () => {
    const { controller, lines } = harness([FERRETRY]);
    await controller.list({ json: true });
    should(JSON.parse(lines[0] ?? '')).eql([FERRETRY]);
  });

  it('should say how to add one when there are none', () => {
    should(renderProjects([], 'fy')).equal('no projects yet; register one with: fy project add <path>');
  });
});

describe('fy project remove', () => {
  it('should forget a project named by id, by name in any case, or by folder, and leave the folder alone', async () => {
    for (const typed of [FERRETRY.id, 'FerreTry', '/work/ferretry']) {
      const { controller, gateway, lines } = harness([FERRETRY, DOTFILES]);
      await controller.remove(typed, {});
      should(gateway.removed).eql([FERRETRY.id]);
      should(lines[0]).equal(`removed: ferretry  ${FERRETRY.id}  /work/ferretry (the folder itself is left alone)`);
      should(gateway.requests).eql([{ worktrees: 'keep' }]);
    }
  });

  it('should resolve `.` against the caller’s folder', async () => {
    const { controller, gateway } = harness([DOTFILES]);
    await controller.remove('.', {});
    should(gateway.removed).eql([DOTFILES.id]);
  });

  it('should print the removed record as JSON on request', async () => {
    const { controller, lines } = harness([FERRETRY]);
    await controller.remove('ferretry', { json: true });
    should(JSON.parse(lines[0] ?? '')).eql({ project: FERRETRY, removed: [], left: [] });
  });

  it('should refuse an unknown project or a blank one without calling the daemon', async () => {
    const { controller, gateway } = harness([FERRETRY]);
    await should(controller.remove('ghost', {})).be.rejectedWith(/no project "ghost"; see `fy project list`/u);
    await should(controller.remove(' ', {})).be.rejectedWith(/say which project: fy project remove/u);
    should(gateway.removed).be.empty();
  });

  it('should refuse a name two projects share in different case, naming both ids, and remove neither', async () => {
    const twin = { ...DOTFILES, name: 'Ferretry', path: '/work/other' };
    const { controller, gateway } = harness([FERRETRY, twin]);

    await should(controller.remove('FERRETRY', {})).be.rejectedWith(/more than one project is called "FERRETRY"/u);
    should(gateway.removed).be.empty();
    await controller.remove(twin.id, {});
    should(gateway.removed).eql([twin.id]);
  });
});

const WORKTREE = (id: string, over: Partial<RemovalWorktree> = {}): RemovalWorktree => ({
  id,
  repo: '.',
  branch: 'feat',
  tracked: 'managed',
  fate: 'remove',
  unpushed: { state: 'none' },
  remoteBranch: 'yes',
  dirty: [],
  ferrets: [],
  stoppedBy: [],
  ...over,
});

describe('fy project remove with worktrees', () => {
  const withWorktrees = (...worktrees: RemovalWorktree[]) => {
    const made = harness([FERRETRY]);
    made.gateway.worktrees.set(FERRETRY.id, worktrees);
    return made;
  };

  it('should print what would go and remove nothing until it is told what to do with the worktrees', async () => {
    const { controller, gateway, lines } = withWorktrees(
      WORKTREE('/w/one', { unpushed: { state: 'some', commits: 2 } }),
      WORKTREE('/w/two'),
    );
    await should(controller.remove('ferretry', {})).be.rejectedWith(
      /nothing was removed.*--remove-worktrees.*--keep-worktrees/u,
    );
    should(gateway.removed).be.empty();
    should(lines[0]).startWith('2 worktrees will be deleted from ferretry:');
    should(lines[0]).containEql('/w/one  (., branch feat) — 2 unpushed commits');
    should(lines[0]).containEql('the project folder stays: /work/ferretry');
  });

  it('should refuse, with the flag to add, a worktree that would lose work nobody agreed to lose', async () => {
    const { controller, gateway } = withWorktrees(
      WORKTREE('/w/one', { unpushed: { state: 'some', commits: 2 }, dirty: ['untracked'] }),
    );
    await should(controller.remove('ferretry', { removeWorktrees: true, acceptUnpushed: ['/w/one'] })).be.rejectedWith(
      /--accept-dirty \/w\/one/u,
    );
    should(gateway.removed).be.empty();
  });

  it('should send the accepted folders, and only those, with --remove-worktrees', async () => {
    const { controller, gateway, lines } = withWorktrees(
      WORKTREE('/w/one', { unpushed: { state: 'some', commits: 1 } }),
      WORKTREE('/w/two'),
    );
    await controller.remove('ferretry', { removeWorktrees: true, acceptUnpushed: ['/w/one'] });
    should(gateway.requests).eql([{ worktrees: 'remove', accept: { unpushed: ['/w/one'], dirty: [] } }]);
    should(lines.at(-1)).containEql('2 worktrees deleted');
  });

  it('should forget the project and leave the worktrees with --keep-worktrees, without reading them', async () => {
    const { controller, gateway } = withWorktrees(WORKTREE('/w/one', { unpushed: { state: 'some' } }));
    gateway.removalPreview = () => Promise.reject(new Error('Ferrets is away'));
    await controller.remove('ferretry', { keepWorktrees: true });
    should(gateway.requests).eql([{ worktrees: 'keep' }]);
  });

  it('should say when there is nothing to delete', async () => {
    const { controller, gateway, lines } = withWorktrees();
    await controller.remove('ferretry', { removeWorktrees: true });
    should(lines[0]).startWith('ferretry has no worktrees to delete.');
    should(gateway.requests).eql([{ worktrees: 'remove', accept: { unpushed: [], dirty: [] } }]);
  });

  it('should refuse unpushed commits nobody counted until they are accepted, with the flag to add', async () => {
    const { controller, gateway, lines } = withWorktrees(WORKTREE('/w/one', { unpushed: { state: 'some' } }));
    await should(controller.remove('ferretry', { removeWorktrees: true })).be.rejectedWith(
      /--accept-unpushed \/w\/one/u,
    );
    should(lines[0]).containEql('/w/one  (., branch feat) — unpushed commits');
    should(gateway.removed).be.empty();
  });

  it('should read an accepted folder against where the person stands', async () => {
    const { controller, gateway } = withWorktrees(WORKTREE('/work/dotfiles/one', { dirty: ['untracked'] }));
    await controller.remove('ferretry', { removeWorktrees: true, acceptDirty: ['./one/'] });
    should(gateway.requests).eql([{ worktrees: 'remove', accept: { unpushed: [], dirty: ['/work/dotfiles/one'] } }]);
  });

  it('should not take both choices at once', async () => {
    const { controller, gateway } = withWorktrees(WORKTREE('/w/one'));
    await should(controller.remove('ferretry', { removeWorktrees: true, keepWorktrees: true })).be.rejectedWith(
      /choose one/u,
    );
    should(gateway.removed).be.empty();
  });

  it('should say who must be stopped, and what stays', async () => {
    const { controller, lines } = withWorktrees(
      WORKTREE('/w/one', { ferrets: [{ id: 'f1', name: 'quill' }] }),
      WORKTREE('/w/hand', { tracked: 'none', fate: 'leave', reason: 'You made it by hand.' }),
    );
    await should(controller.remove('ferretry', {})).be.rejected();
    should(lines[0]).containEql('stop quill first');
    should(lines[0]).containEql('stays: /w/hand — You made it by hand.');
  });

  it('should say what stops a removal, what could not be read and that the list may be longer', async () => {
    const { controller, gateway, lines } = withWorktrees(
      WORKTREE('/w/one', { stoppedBy: ['1 live terminal still uses it'], unpushed: { state: 'unknown' } }),
      WORKTREE('/w/two', { branch: undefined }),
    );
    const shown = await gateway.removalPreview(FERRETRY.id);
    gateway.removalPreview = () => Promise.resolve({ ...shown, unreadable: ['api'], truncated: true });
    await should(controller.remove('ferretry', {})).be.rejected();
    should(lines[0]).containEql('cannot be removed: 1 live terminal still uses it');
    should(lines[0]).containEql('unpushed work could not be checked');
    should(lines[0]).containEql('could not read the worktrees of api');
    should(lines[0]).containEql('there may be more worktrees than listed');
    should(lines[0]).containEql('/w/two  (.) — nothing to lose');
  });

  it('should print the answer as JSON on request', async () => {
    const { controller, lines } = withWorktrees(WORKTREE('/w/one'));
    await controller.remove('ferretry', { removeWorktrees: true, json: true });
    should(JSON.parse(lines.at(-1) ?? '')).eql({ project: FERRETRY, removed: ['/w/one'], left: [] });
  });
});
