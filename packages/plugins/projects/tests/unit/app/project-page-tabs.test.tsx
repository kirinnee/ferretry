import { describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import { PROJECTS_BOARD_HOOK, PROJECTS_INSIGHTS_HOOK, PROJECTS_RUNS_HOOK } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { clickEvent, ferret, PROJECT, SWITCH_OFF, scripted } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';
import type { Call } from './support/client.ts';

const client = (calls: Call[] = []): ProjectsClient =>
  scripted(
    {
      'GET /v1/projects': [PROJECT, { ...PROJECT, id: OTHER_ID, name: 'other-project', path: '/work/other' }],
      'GET /v1/ferrets': [],
      'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
      [FILES]: (call: Call) => answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
    },
    calls,
  );
const OTHER_ID = '99999999-9999-4999-8999-999999999999' as typeof PROJECT.id;

function At({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  useState(() => window.history.replaceState(null, '', url));
  return children;
}

const page = (hooks: Record<string, unknown>, search?: string, calls: Call[] = []) => {
  const one = client(calls);
  return (
    <At url={`/d/workstation/projects/${PROJECT.id}${search === undefined ? '' : `?${search}`}`}>
      <WithAppHooks provided={hooks}>
        <RouterProvider>
          <ProjectDetailPage client={one} daemon="workstation" projectId={PROJECT.id} />
        </RouterProvider>
      </WithAppHooks>
    </At>
  );
};

const panelHook = (title: string, body: string) => ({
  title,
  panel: (props: { project: string; daemon: string }) => (
    <p data-hook-body={body}>
      {body} {props.project} {props.daemon}
    </p>
  ),
});

const shown = async (mounted: Mounted): Promise<void> =>
  await settleUntil(
    () => mounted.container.querySelector(`[data-project-detail="${PROJECT.id}"]`) !== null,
    'the project page',
    interact,
  );

const press = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(clickEvent()));
};

const ALL_TABS = {
  [PROJECTS_BOARD_HOOK]: panelHook('Board', 'board'),
  [PROJECTS_INSIGHTS_HOOK]: panelHook('PRs & CI', 'prs'),
  [PROJECTS_RUNS_HOOK]: panelHook('Runs', 'runs'),
};

describe('the project page tabs', () => {
  it('draws Board, PRs and Runs from their plugins’ hooks, each with this project and daemon', async () => {
    const mounted = await mount(page(ALL_TABS, 'tab=board'));
    await shown(mounted);
    expect([...mounted.container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual([
      'Board',
      'PRs',
      'Ferrets',
      'Files',
      'Runs',
      'More',
    ]);
    const body = (): string | null | undefined => mounted.container.querySelector('[data-hook-body]')?.textContent;
    expect(body()).toBe(`board ${PROJECT.id} workstation`);
    await press(must(mounted.container.querySelector('[data-project-tab="prs"]'), 'the PRs tab'));
    expect(body()).toBe(`prs ${PROJECT.id} workstation`);
    await press(must(mounted.container.querySelector('[data-project-tab="runs"]'), 'the Runs tab'));
    expect(body()).toBe(`runs ${PROJECT.id} workstation`);
    expect(window.location.search).toBe('?tab=runs');
    await mounted.unmount();
  });

  it('opens on the first tab when the address names none, and marks the selected one', async () => {
    const mounted = await mount(page(ALL_TABS));
    await shown(mounted);
    const selected = [...mounted.container.querySelectorAll('[role="tab"][aria-selected="true"]')];
    expect(selected.map(tab => tab.getAttribute('data-project-tab'))).toEqual(['board']);
    expect(mounted.container.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(
      'project-tab-board',
    );
    await mounted.unmount();
  });

  it('keeps the selected tab across Back and Forward', async () => {
    const mounted = await mount(page(ALL_TABS, 'tab=board'));
    await shown(mounted);
    await press(must(mounted.container.querySelector('[data-project-tab="files"]'), 'the Files tab'));
    expect(mounted.container.querySelector('[data-project-tabpanel="files"]')).not.toBeNull();
    await interact(() => {
      window.history.back();
    });
    await settleUntil(
      () => mounted.container.querySelector('[data-project-tabpanel="board"]') !== null,
      'the Board tab again',
      interact,
    );
    await mounted.unmount();
  });
});

describe('the project page, what it opens and what it reads', () => {
  it('opens Files for an older "Go to file" address (a search and no tab), with the search in the box', async () => {
    const mounted = await mount(page(ALL_TABS, 'find=src%2Fentry-ts'));
    await shown(mounted);
    const box = () => mounted.container.querySelector<HTMLInputElement>('[data-project-tabpanel="files"] input');
    await settleUntil(() => box() !== null, 'the Files box', interact);
    expect(must(box(), 'the box').value).toBe('src/entry-ts');
    await press(must(mounted.container.querySelector('[data-project-tab="board"]'), 'the Board tab'));
    expect(window.location.search).toBe('?tab=board');
    await mounted.unmount();
  });

  it('reads the ferret roster only when Ferrets or Files opens, not for Board, PRs, Runs or More', async () => {
    const calls: Call[] = [];
    const roster = (): number => calls.filter(call => call.route === 'GET /v1/ferrets').length;
    const mounted = await mount(page(ALL_TABS, 'tab=board', calls));
    await shown(mounted);
    for (const tab of ['prs', 'runs', 'more']) {
      await press(must(mounted.container.querySelector(`[data-project-tab="${tab}"]`), tab));
      expect(roster()).toBe(0);
    }
    await press(must(mounted.container.querySelector('[data-project-tab="ferrets"]'), 'the Ferrets tab'));
    await settleUntil(() => roster() === 1, 'the roster read', interact);
    // Ferrets to Files keeps what was read; leaving for a tab that needs none and coming back reads again.
    await press(must(mounted.container.querySelector('[data-project-tab="files"]'), 'the Files tab'));
    expect(roster()).toBe(1);
    await press(must(mounted.container.querySelector('[data-project-tab="more"]'), 'the More tab'));
    await press(must(mounted.container.querySelector('[data-project-tab="files"]'), 'the Files tab again'));
    await settleUntil(() => roster() === 2, 'the Files read', interact);
    await mounted.unmount();
  });

  it('keeps the last good roster when a later read fails, and says the list is stale', async () => {
    let failing = false;
    const worker = ferret('f1', PROJECT.path);
    const one = scripted({
      'GET /v1/projects': [PROJECT],
      'GET /v1/ferrets': () => {
        if (failing) throw new Error('daemon is offline');
        return [worker];
      },
      'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
    });
    const mounted = await mount(
      <At url="/d/workstation/projects?tab=ferrets">
        <WithAppHooks provided={{}}>
          <RouterProvider>
            <ProjectDetailPage client={one} daemon="workstation" projectId={PROJECT.id} />
          </RouterProvider>
        </WithAppHooks>
      </At>,
    );
    await shown(mounted);
    await settleUntil(() => (mounted.container.textContent ?? '').includes(worker.name), 'the ferret', interact);
    await press(must(mounted.container.querySelector('[data-project-tab="more"]'), 'the More tab'));
    failing = true;
    await press(must(mounted.container.querySelector('[data-project-tab="ferrets"]'), 'the Ferrets tab'));
    await settleUntil(
      () => (mounted.container.textContent ?? '').includes('daemon is offline'),
      'the failure',
      interact,
    );
    expect(mounted.container.textContent).toContain(worker.name);
    await mounted.unmount();
  });

  it('starts a project’s tabs afresh when a same-daemon switch lands on another project', async () => {
    const mounts: string[] = [];
    function Probe({ project }: { readonly project: string }) {
      useState(() => mounts.push(project));
      return <p data-probe="">{project}</p>;
    }
    const hooks = { [PROJECTS_BOARD_HOOK]: { title: 'Board', panel: Probe } };
    const one = client();
    let go: (id: typeof PROJECT.id) => void = () => undefined;
    function Switch() {
      const [id, setId] = useState(PROJECT.id);
      go = setId;
      return <ProjectDetailPage client={one} daemon="workstation" projectId={id} />;
    }
    const mounted = await mount(
      <At url="/d/workstation/projects?tab=board">
        <WithAppHooks provided={hooks}>
          <RouterProvider>
            <Switch />
          </RouterProvider>
        </WithAppHooks>
      </At>,
    );
    await shown(mounted);
    await interact(() => go(OTHER_ID));
    await settleUntil(
      () => mounted.container.querySelector('[data-probe]')?.textContent === OTHER_ID,
      'the other project',
      interact,
    );
    // A new Board tab was mounted for the other project: nothing of the first one's tree was reused.
    expect(mounts).toEqual([PROJECT.id, OTHER_ID]);
    await mounted.unmount();
  });

  it('More links the screens that exist: the PRs tab (Releases, Issues) and the machine’s ferret limits', async () => {
    const mounted = await mount(page(ALL_TABS, 'tab=more'));
    await shown(mounted);
    const link = (id: string): string | null | undefined =>
      mounted.container.querySelector(`[data-project-more-link="${id}"]`)?.getAttribute('href');
    expect(link('releases')).toBe(`/d/workstation/projects/${PROJECT.id}?tab=prs&section=releases`);
    expect(link('issues')).toBe(`/d/workstation/projects/${PROJECT.id}?tab=prs&section=issues`);
    expect(link('limits')).toBe('/d/workstation/settings/terminals/limits');
    await press(must(mounted.container.querySelector('[data-project-more-link="limits"]'), 'the limits link'));
    expect(window.location.pathname).toBe('/d/workstation/settings/terminals/limits');
    await mounted.unmount();
    // Without the PRs hook there is no Releases or Issues to open.
    const bare = await mount(page({}, 'tab=more'));
    await shown(bare);
    expect(bare.container.querySelector('[data-project-more-link="releases"]')).toBeNull();
    expect(bare.container.querySelector('[data-project-more-link="limits"]')).not.toBeNull();
    await bare.unmount();
  });
});
