/**
 * The empty project's question after a press: a copy that is here does not make the block go away. It stays, with its rows
 * ("Here, in <folder>") and the heading "Repositories added", until the page is left; a page opened again has none.
 */
import { describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, must, RouterProvider, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { EmptyProjectQuestion } from '../../../app/features/repository-pick/empty-project-question.tsx';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { type Call, clickEvent, PROJECT, SWITCH_OFF, scripted } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';

/** A pause that ends at once for a few rounds and then never: a loop that does not end is a red row, not a full server. */
const bounded = (rounds = 40): ((ms: number) => Promise<void>) => {
  let used = 0;
  return () => (++used <= rounds ? Promise.resolve() : new Promise<void>(() => undefined));
};

const READ = 'GET /v1/git-accounts/:id/repositories';
const PLACEMENT = 'POST /v1/git-accounts/:id/repositories/placement';
const COPY = 'POST /v1/git-accounts/:id/repositories/copy';
const STATE = 'GET /v1/git-accounts/:id/repositories/copy-state/:project';

const repo = (id: number, name: string) => ({
  id,
  owner: 'anna',
  name,
  private: false,
  fork: false,
  archived: false,
  pushedAt: '2026-12-26T10:00:00.000Z',
  defaultBranch: 'main',
  address: `https://github.com/anna/${name}`,
  affiliation: 'owner',
});
const here = {
  id: '6f1f6b0e-0a37-4a53-9d8a-0d8f1cd3a111',
  repositoryId: 1,
  account: 'github-1',
  login: 'anna',
  state: 'here',
  words: 'The repository is here.',
  path: '/work/ferretry/harbour',
};

const client = (copied: { done: boolean }): ProjectsClient => {
  const withRepo: ProjectInfo = ProjectInfoSchema.parse({ ...PROJECT, repos: [{ path: 'harbour' }] });
  return scripted({
    'GET /v1/projects': (_call: Call) => [copied.done ? withRepo : PROJECT],
    'GET /v1/ferrets': [],
    'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
    [FILES]: (call: Call) => answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
    'POST /v1/projects/:id/repos/scan': {
      id: '77777777-7777-4777-8777-777777777777',
      kind: 'scan',
      startedAt: '2026-12-27T10:00:00.000Z',
      phase: 'done',
      repos: [],
    },
    'GET /v1/git-accounts': [{ id: 'github-1', login: 'anna', keys: {} }],
    [READ]: {
      account: 'github-1',
      login: 'anna',
      repositories: [repo(1, 'harbour')],
      complete: true,
      limit: 1000,
      search: false,
      readAt: '2026-12-27T10:00:00.000Z',
      organisations: [],
    },
    [PLACEMENT]: {
      base: '/work/ferretry',
      mode: 'own-folder',
      facts: { taken: [], inProject: [], onComputer: [] },
      rows: [{ id: 1, path: '/work/ferretry/harbour', folderName: 'harbour' }],
      key: { present: false, linked: false },
    },
    [COPY]: () => {
      copied.done = true;
      return { project: PROJECT.id, jobs: [here], words: 'x' };
    },
    [STATE]: { project: PROJECT.id, jobs: [here], words: 'x' },
  });
};

describe('the empty project question after a press', () => {
  it('stays with its rows and says "Repositories added" once the one repository is here', async () => {
    ensureDom();
    window.sessionStorage.clear();
    // An earlier file of the same process may have left the page on another tab (More): the router reads the address.
    window.history.replaceState(null, '', '/');
    const copied = { done: false };
    const mounted = await mount(
      <WithAppHooks provided={{}}>
        <RouterProvider>
          <ProjectDetailPage client={client(copied)} daemon="workstation" projectId={PROJECT.id} wait={bounded()} />
        </RouterProvider>
      </WithAppHooks>,
    );
    const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
    await settleUntil(
      () => mounted.container.querySelector('[data-choice="1"]') !== null,
      () => `the list on the question; the page says: ${(mounted.container.textContent ?? '').slice(0, 300)}`,
      interact,
    );
    await interact(async () =>
      must(mounted.container.querySelector<HTMLInputElement>('[data-choice="1"] input'), 'one').click(),
    );
    await settleUntil(
      () => !(mounted.container.querySelector<HTMLButtonElement>('[data-repo-add]')?.disabled ?? true),
      'the button',
      interact,
    );
    await press(must(mounted.container.querySelector('[data-repo-add]'), 'the press'));
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-copy="1"][data-repo-copy-state="here"]') !== null,
      'the row is here',
      interact,
    );
    // The project now holds a repository, and the block is still there with its rows and the heading that says it is done.
    await settleUntil(
      () =>
        (mounted.container.querySelector('[data-project-question]')?.textContent ?? '').includes('Repositories added'),
      'the heading',
      interact,
    );
    expect(mounted.container.querySelector('[data-project-question]')?.textContent).toContain('/work/ferretry/harbour');
    await mounted.unmount();

    window.history.replaceState(null, '', '/');
    // The page opened again: the project has a repository, no press was made on this visit: no block.
    const again = await mount(
      <WithAppHooks provided={{}}>
        <RouterProvider>
          <ProjectDetailPage client={client(copied)} daemon="workstation" projectId={PROJECT.id} wait={bounded()} />
        </RouterProvider>
      </WithAppHooks>,
    );
    await settleUntil(
      () => again.container.querySelector(`[data-project-detail="${PROJECT.id}"]`) !== null,
      'the page',
      interact,
    );
    expect(again.container.querySelector('[data-project-question]')).toBeNull();
    await again.unmount();
  });
});

describe('the empty project question while the folder is looked at', () => {
  it('says "Looking for repositories…" in its own text from the start, not only in a loader that waits 300 ms', async () => {
    ensureDom();
    const mounted = await mount(
      <EmptyProjectQuestion
        client={scripted({ 'POST /v1/projects/:id/repos/scan': () => new Promise(() => undefined) })}
        daemon="workstation"
        project={PROJECT}
        onChanged={() => undefined}
        onWorking={() => undefined}
        onPasteLink={() => undefined}
        resume={null}
      />,
    );
    expect(mounted.container.querySelector('[data-project-looking]')?.textContent).toBe('Looking for repositories…');
    // The sentence stands once: the loader under it keeps its label for readers only (a visible copy stood beside it after 300 ms).
    expect(mounted.container.querySelector('[data-project-question="looking"]')?.className).toContain(
      '[&_.fy-loading__label]:sr-only',
    );
    await mounted.unmount();
  });
});
