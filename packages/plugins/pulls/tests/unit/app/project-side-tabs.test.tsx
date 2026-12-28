import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import type { PanelIntent } from '@ferretry/kernel/manifest';
import {
  interact,
  type Mounted,
  mount,
  must,
  RouterProvider,
  settleUntil,
  WithViewPlace,
  WorkspaceInstances,
  WorkspaceInstancesProvider,
} from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { askThing, forgetOpenThings } from '../../../app/features/project-side/open-things.ts';
import { createPanel } from '../../../app/features/project-side/screen.tsx';
import type { PullsClient } from '../../../app/lib/client.ts';
import { type Thing, thingId } from '../../../app/lib/thing.ts';
import { PullPageAnswerSchema } from '../../../contract/index.ts';
import { failedRun } from '../../fixtures/ci-run-views.ts';
import { overview, PROJECT, pull, REPO, view } from '../../fixtures/pulls-list-views.ts';

/** EACH PULL REQUEST, RUN AND ISSUE IN A TAB OF ITS OWN beside a chat, opened from the list, from a page and by a link. */

const PANEL = 'pulls.project-side';
const ROSES: Thing = { kind: 'pull', project: PROJECT, owner: 'octo', name: 'demo', number: 7 };
const RUN: Thing = { kind: 'run', project: PROJECT, owner: 'octo', name: 'demo', runId: 1 };
const ISSUE: Thing = { kind: 'issue', project: PROJECT, owner: 'octo', name: 'demo', number: 3 };

const place = {
  daemon: 'box',
  machine: 'box',
  online: true,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: async <T,>(act: () => Promise<T>) => await act(),
} as never;

const page = PullPageAnswerSchema.parse({
  kind: 'page',
  pull: {
    repo: REPO,
    number: 7,
    title: 'Water the roses',
    author: { login: 'alice' },
    state: 'open',
    draft: false,
    review: 'none',
    ci: 'passing',
    headSha: 'a'.repeat(40),
    headRef: 'feature',
    baseRef: 'main',
    createdAt: '2026-02-01T10:00:00Z',
    updatedAt: '2026-02-02T10:00:00Z',
    url: 'https://github.com/octo/demo/pull/7',
    body: 'Words.',
    requestedReviewers: [],
    commits: 1,
    changedFiles: 1,
    additions: 1,
    deletions: 1,
  },
  comments: [
    {
      id: '1',
      author: { login: 'bob' },
      body: 'first',
      createdAt: '2026-02-01T11:00:00Z',
      url: 'https://github.com/octo/demo/pull/7#issuecomment-1',
    },
  ],
  reviews: [],
  checks: { state: 'passing', total: 0, passed: 0, failed: 0, running: 0, queued: 0, items: [] },
  truncated: false,
  fromCache: false,
});
const issue = {
  kind: 'page',
  issue: {
    repo: REPO,
    number: 3,
    title: 'The hose leaks',
    author: { login: 'alice' },
    labels: [],
    assignees: [],
    comments: 0,
    createdAt: '2026-02-01T12:00:00Z',
    updatedAt: '2026-02-03T09:00:00Z',
    url: 'https://github.com/octo/demo/issues/3',
    body: 'Words.',
  },
  comments: [],
  truncated: false,
  fromCache: false,
};
const watch = overview(
  view({
    repos: [
      {
        repo: REPO,
        account: 'github-1',
        login: 'me',
        checkedAt: '2026-02-03T11:59:00Z',
        pulls: [pull(7, { title: 'Water the roses' })],
      },
    ],
  }),
);
const client: PullsClient = {
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/for-ferret/:ferret') return { outcome: 'unavailable', why: 'no-repo', message: 'No.' };
    if (route === 'GET /v1/pulls/for-ferret/:ferret/project')
      return { outcome: 'project', project: PROJECT, name: 'harbor', watch: true, repos: [], elsewhere: [] };
    if (route === 'GET /v1/pulls/watch') return watch;
    if (route === 'GET /v1/projects') return [];
    if (route === 'GET /v1/pulls/:project/:repo/:number') return page;
    if (route.includes('/runs/')) return failedRun();
    if (route.includes('issues')) return issue;
    throw new Error(`unexpected ${route}`);
  }) as PullsClient['call'],
};

const Panel = createPanel(client) as unknown as (props: {
  readonly subject: string;
  readonly intent?: PanelIntent;
}) => ReactNode;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetOpenThings('box');
});
const href = (daemon: string, plugin: string, _screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/${daemon}/${plugin}/${Object.values(params).join('/')}`;
const scene = (store: WorkspaceInstances | undefined, intent?: PanelIntent) => {
  const panel = <Panel subject="f1" {...(intent === undefined ? {} : { intent })} />;
  return (
    <WithViewPlace place={place}>
      <RouterProvider>
        <ScreenHrefProvider href={href}>
          {store === undefined ? panel : <WorkspaceInstancesProvider store={store}>{panel}</WorkspaceInstancesProvider>}
        </ScreenHrefProvider>
      </RouterProvider>
    </WithViewPlace>
  );
};
const q = (selector: string) => mounted?.container.querySelector<HTMLElement>(selector) ?? null;
const see = async (selector: string) => await settleUntil(() => q(selector) !== null, selector, interact);
const click = async (selector: string) => {
  await interact(() =>
    must(q(selector), selector).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })),
  );
};
const tabs = (store: WorkspaceInstances) => store.list().map(tab => [tab.key, tab.label]);
/** The shell chose the tab and hands the panel the request, as `ferret-workspace` does for a pressed link. */
const pressed = (store: WorkspaceInstances, id: number, thing: Thing): PanelIntent => {
  const target = askThing(thing);
  store.select(`${PANEL}:${target}`);
  return { id, action: 'show-pull', target };
};

describe('the project panel’s tabs', () => {
  it('a pull request pressed in the list opens in its own tab; Back shows the list, and the tab stays until it is closed', async () => {
    const store = new WorkspaceInstances();
    store.select(PANEL);
    mounted = await mount(scene(store));
    await see('[data-project-side="list"] a[href*="/octo~demo/7"]');
    await click('[data-project-side="list"] a[href*="/octo~demo/7"]');
    await see('[data-pull-header]');
    expect(tabs(store)).toEqual([[`${PANEL}:${thingId(ROSES)}`, '#7']]);
    expect(store.active()).toBe(`${PANEL}:${thingId(ROSES)}`);
    await click('[data-pull-back="list"]');
    await see('[data-project-side="list"]');
    expect(store.active()).toBe(PANEL);
    expect(tabs(store)).toHaveLength(1);
    await interact(async () => await store.close(`${PANEL}:${thingId(ROSES)}`));
    expect(tabs(store)).toEqual([]);
  });

  it('links pressed beside the chat open a pull request, a run and an issue as three tabs, each with its own page', async () => {
    const store = new WorkspaceInstances();
    mounted = await mount(scene(store, pressed(store, 1, { ...ROSES, at: { comment: 'issuecomment-1' } })));
    await see('[data-gh-here]');
    expect(q('[data-gh-here]')?.textContent).toContain('first');
    await mounted.render(scene(store, pressed(store, 2, { ...RUN, jobId: 1 })));
    await see('[data-ci-run-page]');
    // The tab takes the run's own name once it is read.
    await settleUntil(
      () => store.list().some(tab => tab.label === failedRun().name),
      'the run’s name on its tab',
      interact,
    );
    await mounted.render(scene(store, pressed(store, 3, ISSUE)));
    await see('[data-issue-page]');
    expect(tabs(store).map(([key]) => key)).toEqual([ROSES, RUN, ISSUE].map(thing => `${PANEL}:${thingId(thing)}`));
    // Choosing an earlier tab shows that one again.
    await interact(() => store.select(`${PANEL}:${thingId(ROSES)}`));
    await see('[data-pull-header]');
  });

  it('Escape goes back only when it was not used', async () => {
    const store = new WorkspaceInstances();
    mounted = await mount(scene(store, pressed(store, 1, ISSUE)));
    await see('[data-issue-page]');
    const back = must(q('[data-pull-back="list"]'), 'Back');
    await interact(() =>
      back.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
    );
    await see('[data-project-side="list"]');
    expect(store.active()).toBe(PANEL);
  });

  it('stands without a workspace around it too: the list, a page, and back', async () => {
    mounted = await mount(scene(undefined));
    await see('[data-project-side="list"] a[href*="/octo~demo/7"]');
    await click('[data-project-side="list"] a[href*="/octo~demo/7"]');
    await see('[data-pull-header]');
    await click('[data-pull-back="list"]');
    await see('[data-project-side="list"]');
  });
});
