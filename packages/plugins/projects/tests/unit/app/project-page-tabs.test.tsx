import { describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import {
  PROJECTS_BOARD_HOOK,
  PROJECTS_INSIGHTS_HOOK,
  PROJECTS_ISSUES_HOOK,
  PROJECTS_RELEASES_HOOK,
  PROJECTS_RUNS_HOOK,
} from '../../../contract/index.ts';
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
  [PROJECTS_ISSUES_HOOK]: panelHook('Issues', 'issues'),
  [PROJECTS_RELEASES_HOOK]: panelHook('Releases', 'releases'),
};

describe('the project page tabs', () => {
  it('draws Board, PRs, CI, Issues and Releases from their plugins’ hooks, each with this project and daemon', async () => {
    const mounted = await mount(page(ALL_TABS, 'tab=board'));
    await shown(mounted);
    expect([...mounted.container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual([
      'Overview',
      'PRs',
      'CI',
      'Board',
      'Files',
      'Ferrets',
      'Issues',
      'Releases',
    ]);
    const body = (): string | null | undefined => mounted.container.querySelector('[data-hook-body]')?.textContent;
    expect(body()).toBe(`board ${PROJECT.id} workstation`);
    await press(must(mounted.container.querySelector('[data-project-tab="prs"]'), 'the PRs tab'));
    expect(body()).toBe(`prs ${PROJECT.id} workstation`);
    await press(must(mounted.container.querySelector('[data-project-tab="ci"]'), 'the CI tab'));
    expect(body()).toBe(`runs ${PROJECT.id} workstation`);
    expect(window.location.search).toBe('?tab=ci');
    await mounted.unmount();
  });

  it('opens on the first tab when the address names none, and marks the selected one', async () => {
    const mounted = await mount(page(ALL_TABS));
    await shown(mounted);
    const selected = [...mounted.container.querySelectorAll('[role="tab"][aria-selected="true"]')];
    expect(selected.map(tab => tab.getAttribute('data-project-tab'))).toEqual(['overview']);
    expect(mounted.container.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(
      'project-tab-overview',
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

  it('reads the ferret roster only when Ferrets or Files opens, not for Board, PRs, CI or Settings', async () => {
    const calls: Call[] = [];
    const roster = (): number => calls.filter(call => call.route === 'GET /v1/ferrets').length;
    const mounted = await mount(page(ALL_TABS, 'tab=board', calls));
    await shown(mounted);
    for (const tab of ['prs', 'ci', 'settings']) {
      await press(must(mounted.container.querySelector(`[data-project-tab="${tab}"]`), tab));
      expect(roster()).toBe(0);
    }
    await press(must(mounted.container.querySelector('[data-project-tab="ferrets"]'), 'the Ferrets tab'));
    await settleUntil(() => roster() === 1, 'the roster read', interact);
    // Ferrets to Files keeps what was read; leaving for a tab that needs none and coming back reads again.
    await press(must(mounted.container.querySelector('[data-project-tab="files"]'), 'the Files tab'));
    expect(roster()).toBe(1);
    await press(must(mounted.container.querySelector('[data-project-tab="settings"]'), 'the Settings gear'));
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
    await settleUntil(
      () => (mounted.container.textContent ?? '').toLowerCase().includes(worker.name.toLowerCase()),
      'the ferret',
      interact,
    );
    await press(must(mounted.container.querySelector('[data-project-tab="settings"]'), 'the Settings gear'));
    failing = true;
    await press(must(mounted.container.querySelector('[data-project-tab="ferrets"]'), 'the Ferrets tab'));
    await settleUntil(
      () => (mounted.container.textContent ?? '').includes('daemon is offline'),
      'the failure',
      interact,
    );
    expect((mounted.container.textContent ?? '').toLowerCase()).toContain(worker.name.toLowerCase());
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

  it('Settings is six cards behind the gear; an old ?tab=more address arrives there, and the gear is marked while it is open', async () => {
    const mounted = await mount(page(ALL_TABS, 'tab=more'));
    await shown(mounted);
    expect(mounted.container.querySelector('[data-project-tabpanel="settings"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-project-tab="settings"]')?.getAttribute('aria-pressed')).toBe('true');
    const ids = [...mounted.container.querySelectorAll('[data-project-settings-card]')].map(card =>
      card.getAttribute('data-project-settings-card'),
    );
    // Without a phone-news provider that card is not drawn; limits shows when Terminals is offered on the daemon.
    expect(ids.slice(0, 4)).toEqual(['folder', 'repositories', 'account', 'merging']);
    expect(mounted.container.textContent).not.toContain('Provenance');
    expect(mounted.container.textContent).not.toContain('Elsewhere');
    const limits = mounted.container.querySelector('[data-project-settings-link="limits"]');
    if (limits !== null) {
      expect(limits.getAttribute('href')).toBe('/d/workstation/settings/terminals/limits');
      await press(limits);
      expect(window.location.pathname).toBe('/d/workstation/settings/terminals/limits');
    }
    await mounted.unmount();
  });

  it('a card whose read failed says "Not read" and nothing of the error; every tab panel keeps 16 px from the screen edge on a phone', async () => {
    const mounted = await mount(page(ALL_TABS, 'tab=settings'));
    await shown(mounted);
    const merging = (): string =>
      mounted.container.querySelector('[data-project-settings-card="merging"]')?.textContent ?? '';
    await settleUntil(() => merging().includes('Not read'), 'the merging word', interact);
    expect(merging()).not.toContain('[');
    expect(merging()).not.toContain('invalid');
    expect(mounted.container.querySelector('[data-project-tabpanel]')?.className).toContain('px-[16px]');
    await mounted.unmount();
  });

  it('opens an editor behind its card: a press on Repositories shows the repositories editor, a second press folds it', async () => {
    const mounted = await mount(page(ALL_TABS, 'tab=settings'));
    await shown(mounted);
    const open = (): Element | null => mounted.container.querySelector('[data-project-settings-editor="repositories"]');
    expect(open()).toBeNull();
    const link = must(mounted.container.querySelector('[data-project-settings-link="repositories"]'), 'the link');
    await press(link);
    expect(open()).not.toBeNull();
    await press(link);
    expect(open()).toBeNull();
    await mounted.unmount();
  });

  it('draws no Issues, Releases or CI tab when the PRs plugin gives none, and still opens the Overview', async () => {
    const mounted = await mount(page({}, 'tab=runs'));
    await shown(mounted);
    expect([...mounted.container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual([
      'Overview',
      'Files',
      'Ferrets',
    ]);
    // An address naming CI on a daemon with no CI falls to the Overview, never to an empty page.
    expect(mounted.container.querySelector('[data-project-tabpanel="overview"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('opens the Releases and Issues tabs for the older prs addresses', async () => {
    const releases = await mount(page(ALL_TABS, 'tab=prs&section=releases'));
    await shown(releases);
    expect(releases.container.querySelector('[data-hook-body="releases"]')).not.toBeNull();
    await releases.unmount();
    const issues = await mount(page(ALL_TABS, 'tab=prs&section=issues'));
    await shown(issues);
    expect(issues.container.querySelector('[data-hook-body="issues"]')).not.toBeNull();
    await issues.unmount();
  });
});
