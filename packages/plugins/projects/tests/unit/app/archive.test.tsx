import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { Instant } from '@ferretry/std';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import {
  archiveProject,
  cleanWorktrees,
  readCleanable,
  readIsGone,
  readRunning,
  tombstoneOf,
  unarchiveProject,
} from '../../../app/features/archive/archive-api.ts';
import { archivedCount, cleanupLine, inView, isArchived } from '../../../app/features/archive/archive-model.ts';
import { ArchivedBanner } from '../../../app/features/archive/archived-banner.tsx';
import { BringBackOffer } from '../../../app/features/archive/bring-back-offer.tsx';
import { ProjectGone } from '../../../app/features/archive/project-gone.tsx';
import { ArchiveSection } from '../../../app/features/archive/archive-section.tsx';
import { ProjectCard } from '../../../app/views/project-card.tsx';
import { ProjectsPage } from '../../../app/views/projects-page.tsx';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { type Call, clickEvent, PROJECT, refusal, scripted } from './support/client.ts';

const LIST = 'GET /v1/projects';
const FERRETS = 'GET /v1/ferrets';
/** After Where → Next for a folder: the "Make this folder a project?" page, its one press; a refusal lands on the Name page, which already shows it. */
const afterNext = async (mounted: Mounted, waitForNext = true): Promise<void> => {
  await settled(mounted, c => c.querySelector('[data-folder-repos="found"]') !== null, 'the folder read');
  await press(buttonNamed(mounted, 'Make it a project'));
  if (!waitForNext) return;
  const probe = (): string => (mounted.container.textContent ?? '').slice(0, 400);
  try {
    await settled(
      mounted,
      c =>
        c.querySelector('[data-create-step="name"]') !== null || c.querySelector('[data-create-step="repos"]') !== null,
      `the page after the press (PROBE: ${probe()})`,
    );
  } catch (cause) {
    throw new Error(`PROBE ${(mounted.container.textContent ?? '').slice(0, 500)} :: ${String(cause)}`);
  }
  if (mounted.container.querySelector('[data-create-step="name"]') !== null)
    await press(buttonNamed(mounted, 'Create project'));
};

const REGISTER = 'POST /v1/projects';
const FOLDER_REPOS = 'POST /v1/projects/folder-repos';
const FOLDER = 'GET /v1/projects/:id/folder';
const UNARCHIVE = 'POST /v1/projects/:id/unarchive';
const SUGGESTIONS = 'GET /v1/projects/suggestions';
const FOLDERS = 'GET /v1/projects/folders';
const STAMP = '2026-12-17T10:00:00.000Z' as Instant;

const archivedProject = (over: Record<string, unknown> = {}): ProjectInfo =>
  ProjectInfoSchema.parse({
    ...PROJECT,
    id: '22222222-2222-4222-8222-222222222222',
    name: 'old-site',
    path: '/work/old-site',
    archivedAt: STAMP,
    ...over,
  });

const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const settled = (mounted: Mounted, ready: (container: HTMLElement) => boolean, what: string) =>
  settleUntil(() => ready(mounted.container), what, interact);
const buttonNamed = (mounted: Mounted, text: string): Element =>
  must(
    [...mounted.container.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === text),
    `the "${text}" button`,
  );
const page = (client: ReturnType<typeof scripted>) => (
  <RouterProvider>
    <ProjectsPage client={client} daemon="workstation" />
  </RouterProvider>
);
const gone = (message = 'ferretry was deleted, so this project is gone.') => refusal(410, message, 'gone');

describe('archive model', () => {
  it('splits the registry into what is in use and what was set aside', () => {
    const projects = [PROJECT, archivedProject()];
    const rows = projects.map(project => ({ project }));
    expect(projects.map(isArchived)).toEqual([false, true]);
    expect(inView(rows, 'active').map(row => row.project)).toEqual([PROJECT]);
    expect(inView(rows, 'archived').map(row => row.project.name)).toEqual(['old-site']);
    expect(archivedCount(rows)).toBe(1);
    expect(cleanupLine(1)).toContain('1 worktree has a merged pull request');
    expect(cleanupLine(3)).toContain('3 worktrees have a merged pull request');
    expect(cleanupLine(3)).toContain('Clean them up first?');
  });
});

describe('archive api', () => {
  it('counts active members in home folders, attached repos and named project worktrees with the daemon admission rule', async () => {
    // Arrange
    const project = ProjectInfoSchema.parse({
      ...PROJECT,
      extraRepos: [{ path: '/else/api', commonDirectory: '/else/api/.git', addedAt: STAMP }],
    });
    const nested = archivedProject({ path: `${PROJECT.path}/nested`, archivedAt: undefined });
    const folders = [
      PROJECT.path,
      `${PROJECT.path}/src`,
      '/else/api',
      '/else/api/lib',
      `/work/site-worktrees/${PROJECT.id}/api/fix/src`,
      `${nested.path}/src`,
      '/else/apix',
      '/work/site-worktrees/someone-else/api/fix',
      PROJECT.path,
    ];
    const ferrets = folders.map((folder, index) => ({
      id: `f${index}`,
      name: `f${index}`,
      harness: 'codex',
      folder,
      state: index === folders.length - 1 ? 'stopped' : 'working',
      stateAt: STAMP,
    }));
    // Act / Assert
    expect(await readRunning(scripted({ [LIST]: [project, nested], [FERRETS]: ferrets }), project.id)).toBe(5);
    expect(await readRunning(scripted({ [LIST]: [project, nested], [FERRETS]: ferrets }), nested.id)).toBe(1);
    expect(await readRunning(scripted({ [LIST]: new Error('offline'), [FERRETS]: ferrets }), project.id)).toBe(0);
    expect(await readRunning(scripted({ [LIST]: [project], [FERRETS]: new Error('offline') }), project.id)).toBe(0);
  });
  it('posts to the archive and unarchive routes by id and parses the record', async () => {
    const calls: Call[] = [];
    const client = scripted(
      { 'POST /v1/projects/:id/archive': { ...PROJECT, archivedAt: STAMP }, [UNARCHIVE]: PROJECT },
      calls,
    );
    expect((await archiveProject(client, PROJECT.id)).archivedAt).toBe(STAMP);
    expect((await unarchiveProject(client, PROJECT.id)).archivedAt).toBeUndefined();
    expect(calls.map(call => call.params)).toEqual([{ id: PROJECT.id }, { id: PROJECT.id }]);
  });

  it('knows an id is gone only when the daemon said 410 (or the gone code)', async () => {
    expect(await readIsGone(scripted({ [FOLDER]: gone() }), PROJECT.id)).toBe(true);
    expect(await readIsGone(scripted({ [FOLDER]: refusal(422, 'x', 'gone') }), PROJECT.id)).toBe(true);
    expect(await readIsGone(scripted({ [FOLDER]: refusal(404, 'no', 'not-found') }), PROJECT.id)).toBe(false);
    expect(await readIsGone(scripted({ [FOLDER]: new Error('offline') }), PROJECT.id)).toBe(false);
    expect(await readIsGone(scripted({ [FOLDER]: 'plain' as never }), PROJECT.id)).toBe(false);
    expect(await readIsGone(scripted({ [FOLDER]: () => Promise.reject('text') }), PROJECT.id)).toBe(false);
    expect(await readIsGone(scripted({ [FOLDER]: () => Promise.reject(null) }), PROJECT.id)).toBe(false);
    expect(await readIsGone(scripted({ [FOLDER]: { present: true } }), PROJECT.id)).toBe(false);
  });

  it('reads the deleted project a refused registration names, and nothing else', () => {
    const named = Object.assign(new Error('x'), {
      code: 'tombstone_match',
      body: { tombstone: { id: PROJECT.id, name: 'old', deletedAt: STAMP } },
    });
    expect(tombstoneOf(named)).toEqual({ id: PROJECT.id, name: 'old', deletedAt: STAMP });
    expect(
      tombstoneOf(Object.assign(new Error('x'), { code: 'tombstone_match', body: { tombstone: {} } })),
    ).toBeUndefined();
    expect(tombstoneOf(Object.assign(new Error('x'), { code: 'tombstone_match' }))).toBeUndefined();
    expect(tombstoneOf(Object.assign(new Error('x'), { code: 'other', body: {} }))).toBeUndefined();
    expect(tombstoneOf('text')).toBeUndefined();
    expect(tombstoneOf(null)).toBeUndefined();
  });

  it('offers only worktrees Tidy says may go, and sends nothing for none', async () => {
    const calls: Call[] = [];
    const none = scripted({ 'POST /v1/tidy/worktrees/:project/clean-merged': { removed: [], skipped: [] } }, calls);
    expect(await cleanWorktrees(none, PROJECT.id, [])).toEqual({ removed: 0, skipped: 0 });
    expect(calls).toEqual([]);
    expect(await readCleanable(scripted({ 'GET /v1/tidy/worktrees/:project': { rows: 'nope' } }), PROJECT.id)).toEqual(
      [],
    );
    const identity = { recordId: 'r', branchRef: 'refs/heads/x', checkout: '1:2', head: 'b'.repeat(40) };
    const sent = scripted(
      { 'POST /v1/tidy/worktrees/:project/clean-merged': { removed: [{}, {}], skipped: [{}] } },
      calls,
    );
    expect(await cleanWorktrees(sent, PROJECT.id, [{ path: '/w/a', identity }])).toEqual({ removed: 2, skipped: 1 });
    expect(calls[0]?.body).toEqual({ worktrees: [{ path: '/w/a', identity }] });
  });
});

describe('archive confirmation count', () => {
  it('waits for the count, clears the previous count on reopen and ignores a cancelled read', async () => {
    // Arrange
    const pending: Array<(count: number) => void> = [];
    const loadRunning = () => new Promise<number>(resolve => pending.push(resolve));
    const mounted = await mount(
      <ArchiveSection
        name="site"
        archivedAt={undefined}
        state={{ phase: 'idle' }}
        loadCleanable={async () => []}
        loadRunning={loadRunning}
        onArchive={() => {}}
        onUnarchive={() => {}}
      />,
    );
    const c = mounted.container;
    // Act / Assert: cleanup is ready while the count is not.
    await press(must(c.querySelector('[data-archive-ask]'), 'ask'));
    expect(c.querySelector('[data-archive-confirm]')?.hasAttribute('disabled')).toBe(true);
    expect(c.querySelector('[data-archive-count-pending]')?.textContent).toContain('Checking running ferrets');
    await interact(() => pending[0]?.(2));
    expect(c.querySelector('[data-archive-running]')?.textContent).toContain('2 ferrets');
    expect(c.querySelector('[data-archive-confirm]')?.hasAttribute('disabled')).toBe(false);
    await press(must(c.querySelector('[data-archive-cancel]'), 'cancel'));
    await press(must(c.querySelector('[data-archive-ask]'), 'reopen'));
    expect(c.querySelector('[data-archive-running]')).toBeNull();
    expect(c.querySelector('[data-archive-confirm]')?.hasAttribute('disabled')).toBe(true);
    await press(must(c.querySelector('[data-archive-cancel]'), 'cancel pending'));
    await press(must(c.querySelector('[data-archive-ask]'), 'open again'));
    await interact(() => pending[1]?.(7));
    expect(c.querySelector('[data-archive-running]')).toBeNull();
    expect(c.querySelector('[data-archive-confirm]')?.hasAttribute('disabled')).toBe(true);
    await interact(() => pending[2]?.(0));
    expect(c.querySelector('[data-archive-count-pending]')).toBeNull();
    expect(c.querySelector('[data-archive-confirm]')?.hasAttribute('disabled')).toBe(false);
    await mounted.unmount();
  });
});

describe('the project card of an archived project', () => {
  it('reads as set aside: a chip, a muted face and no start button', async () => {
    const mounted = await mount(
      <ul>
        <ProjectCard
          activeFerrets={0}
          daemon="d1"
          href="/d/d1/projects/x"
          onNavigate={() => {}}
          project={archivedProject()}
        />
        <ProjectCard activeFerrets={0} daemon="d1" href="/d/d1/projects/y" onNavigate={() => {}} project={PROJECT} />
      </ul>,
    );
    const [muted, live] = [...mounted.container.querySelectorAll('li')];
    expect(muted?.className).toContain('fy-pc--archived');
    expect(muted?.querySelector('[data-project-archived-chip]')?.textContent).toBe('Archived');
    expect(muted?.querySelector('[data-project-start]')).toBeNull();
    expect(live?.className).not.toContain('archived');
    expect(live?.querySelector('[data-project-archived-chip]')).toBeNull();
    expect(live?.querySelector('[data-project-start]')).not.toBeNull();
    await mounted.unmount();
  });
});

describe('the projects list with an archive', () => {
  const routes = (rows: readonly ProjectInfo[]) => ({ [LIST]: rows, [FERRETS]: [] });

  it('shows what is in use first, and the Archived filter shows the rest', async () => {
    const mounted = await mount(page(scripted(routes([PROJECT, archivedProject()]))));
    await settled(mounted, c => c.querySelector('[data-project-cards]') !== null, 'the cards');
    const names = () =>
      [...mounted.container.querySelectorAll('[data-project-card]')].map(card =>
        card.getAttribute('data-project-card'),
      );
    expect(names()).toEqual(['ferretry']);
    expect(mounted.container.querySelector('[data-projects-filter-archived]')?.textContent).toContain('Archived (1)');
    await press(must(mounted.container.querySelector('[data-projects-filter-archived]'), 'the filter'));
    expect(names()).toEqual(['old-site']);
    expect(mounted.container.querySelector('#registered-projects-heading')?.textContent).toContain('Archived');
    await press(must(mounted.container.querySelector('[data-projects-filter-active]'), 'in use'));
    expect(names()).toEqual(['ferretry']);
    await mounted.unmount();
  });

  it('has no filter when nothing is archived, and says so when everything is', async () => {
    const plain = await mount(page(scripted(routes([PROJECT]))));
    await settled(plain, c => c.querySelector('[data-project-cards]') !== null, 'the cards');
    expect(plain.container.querySelector('[data-projects-filter]')).toBeNull();
    await plain.unmount();
    const all = await mount(page(scripted(routes([archivedProject()]))));
    await settled(all, c => c.querySelector('[data-registered-state="all-archived"]') !== null, 'the note');
    expect(all.container.textContent).toContain('Every project is archived');
    await press(must(all.container.querySelector('[data-projects-filter-archived]'), 'the filter'));
    expect(all.container.querySelector('[data-project-card="old-site"]')).not.toBeNull();
    await all.unmount();
  });
});

describe('the page of an archived project', () => {
  it('says it is archived, disables Start, and Unarchive puts it back and reads the registry again', async () => {
    const calls: Call[] = [];
    let archived = true;
    const client = scripted(
      {
        [LIST]: () => [archived ? { ...PROJECT, archivedAt: STAMP } : PROJECT],
        [FERRETS]: [],
        [FOLDER]: { present: true },
        [UNARCHIVE]: () => {
          archived = false;
          return PROJECT;
        },
        'GET /v1/config/file': { path: 'x', exists: false, text: '', etag: 'absent' },
        'GET /v1/worktrees/repo': { worktrees: [] },
      },
      calls,
    );
    const mounted = await mount(
      <RouterProvider>
        <ProjectDetailPage client={client} daemon="workstation" projectId={PROJECT.id} />
      </RouterProvider>,
    );
    await settled(mounted, c => c.querySelector('[data-project-archived]') !== null, 'the banner');
    expect(mounted.container.textContent).toContain('Its board is read-only');
    expect(mounted.container.querySelector<HTMLButtonElement>('[data-project-start]')?.disabled).toBe(true);
    expect(mounted.container.textContent).toContain('Unarchive it to start a ferret');
    await press(must(mounted.container.querySelector('[data-unarchive]'), 'unarchive'));
    await settled(mounted, c => c.querySelector('[data-project-archived]') === null, 'the banner gone');
    expect(mounted.container.querySelector<HTMLButtonElement>('[data-project-start]')?.disabled).toBe(false);
    expect(calls.filter(call => call.route === UNARCHIVE)).toHaveLength(1);
    await mounted.unmount();
  });

  it('a refused unarchive shows the daemon’s sentence and keeps the banner', async () => {
    const client = scripted({ [UNARCHIVE]: refusal(403, 'Unarchiving needs the passkey.') });
    const mounted = await mount(<ArchivedBanner client={client} project={archivedProject()} onUnarchived={() => {}} />);
    await press(must(mounted.container.querySelector('[data-unarchive]'), 'unarchive'));
    await settled(mounted, c => c.querySelector('[data-project-archived-refusal]') !== null, 'the refusal');
    expect(mounted.container.querySelector('[data-project-archived-refusal]')?.textContent).toContain('passkey');
    await mounted.unmount();
  });
});

describe('a project id the registry does not hold', () => {
  const open = (client: ReturnType<typeof scripted>, onOpen = () => {}) =>
    mount(<ProjectGone client={client} projectId={PROJECT.id} onOpenProjects={onOpen} />);

  it('says "deleted" when the daemon says gone, and keeps the files-untouched promise in words', async () => {
    let opened = 0;
    const mounted = await open(scripted({ [FOLDER]: gone() }), () => (opened += 1));
    await settled(mounted, c => c.querySelector('[data-project-detail="gone"]') !== null, 'the answer');
    expect(mounted.container.textContent).toContain('Project deleted');
    expect(mounted.container.textContent).toContain('never used again');
    expect(mounted.container.textContent).toContain('files were not touched');
    await press(buttonNamed(mounted, 'View registered projects'));
    expect(opened).toBe(1);
    await mounted.unmount();
  });

  it('says "unavailable" for an id the daemon never held', async () => {
    const mounted = await open(scripted({ [FOLDER]: refusal(404, 'no', 'not-found') }));
    await settled(mounted, c => c.querySelector('[data-project-detail="missing"]') !== null, 'the answer');
    expect(mounted.container.textContent).toContain('Project unavailable');
    await mounted.unmount();
  });

  it('is what the project page draws for a deleted id', async () => {
    const client = scripted({ [LIST]: [PROJECT], [FERRETS]: [], [FOLDER]: gone() });
    const mounted = await mount(
      <RouterProvider>
        <ProjectDetailPage client={client} daemon="workstation" projectId="33333333-3333-4333-8333-333333333333" />
      </RouterProvider>,
    );
    await settled(mounted, c => c.querySelector('[data-project-detail="gone"]') !== null, 'the gone page');
    await mounted.unmount();
  });
});

describe('adding what a deleted project had', () => {
  const DELETED = {
    id: '44444444-4444-4444-8444-444444444444',
    name: 'old-board',
    deletedAt: '2026-10-01T10:00:00.000Z',
  };
  const matched = () =>
    Object.assign(refusal(409, 'This is where old-board was.', 'tombstone_match'), { body: { tombstone: DELETED } });
  const listing = { path: '/home/k', crumbs: [{ name: '~', path: '/home/k' }], entries: [], truncated: false };
  const suggestions = {
    suggestions: [
      {
        path: '/home/k/old',
        name: 'old',
        kind: 'repo',
        tier: 'remote',
        repoCount: 1,
        repoNames: ['old'],
        ferretsRan: false,
      },
    ],
    dismissed: [],
    folded: [],
    scanning: false,
    scannedAt: '2026-12-14T09:00:00.000Z',
  };

  it('the BringBackOffer names the board and sends exactly the choice made', async () => {
    const chosen: unknown[] = [];
    const mounted = await mount(<BringBackOffer deleted={DELETED as never} onChoose={choice => chosen.push(choice)} />);
    expect(mounted.container.textContent).toContain('old-board');
    await press(must(mounted.container.querySelector('[data-bring-back-yes]'), 'bring back'));
    await press(must(mounted.container.querySelector('[data-bring-back-fresh]'), 'fresh'));
    expect(chosen).toEqual([DELETED.id, 'fresh']);
    await mounted.unmount();
  });

  it('the create flow asks instead of failing, and "Bring back" sends the same request with the old id', async () => {
    const calls: Call[] = [];
    let first = true;
    const client = scripted(
      {
        [LIST]: [],
        [FERRETS]: [],
        [FOLDERS]: listing,
        [SUGGESTIONS]: { ...suggestions, suggestions: [] },
        [FOLDER_REPOS]: (call: Call) => ({
          folder: (call.body as { path: string }).path,
          repos: [],
          truncated: false,
          accountsNotAsked: 0,
        }),
        [REGISTER]: (call: Call) => {
          if (first) {
            first = false;
            return matched();
          }
          return { ...PROJECT, id: (call.body as { restore: string }).restore };
        },
      },
      calls,
    );
    const mounted = await mount(page(client));
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(buttonNamed(mounted, 'Next'));
    await afterNext(mounted);
    await settled(mounted, c => c.querySelector('[data-bring-back]') !== null, 'the offer');
    expect(mounted.container.textContent).not.toContain('This daemon refused it');
    await press(must(mounted.container.querySelector('[data-bring-back-yes]'), 'bring back'));
    await settled(mounted, c => c.querySelector('[data-bring-back]') === null, 'the offer closed');
    const sent = calls.filter(call => call.route === REGISTER).map(call => (call.body as { restore?: string }).restore);
    expect(sent).toEqual([undefined, DELETED.id]);
    await mounted.unmount();
  });

  it('"Start fresh" sends restore: fresh', async () => {
    const calls: Call[] = [];
    let first = true;
    const client = scripted(
      {
        [LIST]: [],
        [FERRETS]: [],
        [FOLDERS]: listing,
        [SUGGESTIONS]: { ...suggestions, suggestions: [] },
        [FOLDER_REPOS]: (call: Call) => ({
          folder: (call.body as { path: string }).path,
          repos: [],
          truncated: false,
          accountsNotAsked: 0,
        }),
        [REGISTER]: () => {
          if (!first) return PROJECT;
          first = false;
          return matched();
        },
      },
      calls,
    );
    const mounted = await mount(page(client));
    await press(must(mounted.container.querySelector('[aria-controls="add-project-form"]'), 'the disclosure'));
    await settled(mounted, c => c.querySelector('[data-explorer-state="ready"]') !== null, 'the explorer');
    await press(buttonNamed(mounted, 'Next'));
    await afterNext(mounted);
    await settled(mounted, c => c.querySelector('[data-bring-back]') !== null, 'the offer');
    await press(must(mounted.container.querySelector('[data-bring-back-fresh]'), 'fresh'));
    await settled(mounted, c => c.querySelector('[data-bring-back]') === null, 'the offer closed');
    expect(
      calls.filter(call => call.route === REGISTER).map(call => (call.body as { restore?: string }).restore),
    ).toEqual([undefined, 'fresh']);
    await mounted.unmount();
  });

  it('a suggested folder that a deleted project had gets the same offer, and bringing it back confirms the discovery', async () => {
    const calls: Call[] = [];
    let first = true;
    const client = scripted(
      {
        [LIST]: [],
        [FERRETS]: [],
        [FOLDERS]: listing,
        [SUGGESTIONS]: suggestions,
        [FOLDER_REPOS]: (call: Call) => ({
          folder: (call.body as { path: string }).path,
          repos: [],
          truncated: false,
          accountsNotAsked: 0,
        }),
        [REGISTER]: (call: Call) => {
          if (first) {
            first = false;
            return matched();
          }
          return { ...PROJECT, id: (call.body as { restore: string }).restore, path: '/home/k/old' };
        },
      },
      calls,
    );
    const mounted = await mount(page(client));
    await settled(
      mounted,
      c => [...c.querySelectorAll('button')].some(node => node.textContent === 'Make a project'),
      'the suggestion',
    );
    await press(buttonNamed(mounted, 'Make a project'));
    await settled(mounted, c => c.querySelector('[data-bring-back]') !== null, 'the offer');
    await press(must(mounted.container.querySelector('[data-bring-back-yes]'), 'bring back'));
    await settled(mounted, c => c.querySelector('[data-bring-back]') === null, 'the offer closed');
    expect(calls.filter(call => call.route === REGISTER).map(call => call.body)).toEqual([
      { kind: 'confirmed-discovery', path: '/home/k/old' },
      { kind: 'confirmed-discovery', path: '/home/k/old', restore: DELETED.id },
    ]);
    await mounted.unmount();
  });
});
