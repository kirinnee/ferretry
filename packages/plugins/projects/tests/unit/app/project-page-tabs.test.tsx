import { describe, expect, it } from 'bun:test';
import { type ReactNode, useEffect, useState } from 'react';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import {
  PROJECTS_BOARD_HOOK,
  PROJECTS_INSIGHTS_HOOK,
  PROJECTS_NEEDS_ASKS_HOOK,
  PROJECTS_NEEDS_CHECKS_HOOK,
  PROJECTS_RUNS_HOOK,
  type ProjectNeed,
  type ProjectsNeedsSourceProps,
} from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { clickEvent, PROJECT, SWITCH_OFF, scripted } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';
import type { Call } from './support/client.ts';

const client = (): ProjectsClient =>
  scripted({
    'GET /v1/projects': [PROJECT],
    'GET /v1/ferrets': [],
    'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
    [FILES]: (call: Call) => answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
  });

function At({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  useState(() => window.history.replaceState(null, '', url));
  return children;
}

const page = (hooks: Record<string, unknown>, tab?: string) => (
  <At url={`/d/workstation/projects/${PROJECT.id}${tab === undefined ? '' : `?tab=${tab}`}`}>
    <WithAppHooks provided={hooks}>
      <RouterProvider>
        <ProjectDetailPage client={client()} daemon="workstation" projectId={PROJECT.id} />
      </RouterProvider>
    </WithAppHooks>
  </At>
);

const panelHook = (title: string, body: string) => ({
  title,
  panel: (props: { project: string; daemon: string }) => (
    <p data-hook-body={body}>
      {body} {props.project} {props.daemon}
    </p>
  ),
});

/** A source that says what it found as soon as it is drawn, as a store-backed one does on its first read. */
const source = (need: ProjectNeed | null) => ({
  source: function Source({ report }: ProjectsNeedsSourceProps) {
    useEffect(() => {
      report(need);
    }, [report]);
    return null;
  },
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
    const mounted = await mount(page(ALL_TABS, 'board'));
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
    const mounted = await mount(page(ALL_TABS, 'board'));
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

describe('the needs-you strip', () => {
  it('says the asks and the red checks, and a tap goes to where each is', async () => {
    const mounted = await mount(
      page({
        [PROJECTS_NEEDS_ASKS_HOOK]: source({ count: 2, to: '/d/workstation/agenda' }),
        [PROJECTS_NEEDS_CHECKS_HOOK]: source({ count: 1, to: '/d/workstation/pulls' }),
      }),
    );
    await settleUntil(() => mounted.container.querySelector('[data-project-needs]') !== null, 'the strip', interact);
    expect([...mounted.container.querySelectorAll('[data-project-need]')].map(each => each.textContent)).toEqual([
      '2 asks',
      '1 red check',
    ]);
    await press(must(mounted.container.querySelector('[data-project-need="checks"]'), 'the checks'));
    expect(window.location.pathname).toBe('/d/workstation/pulls');
    await mounted.unmount();
  });

  it('is not on the page when nothing needs the owner, no source answers, or none is provided', async () => {
    const quiet = await mount(
      page({ [PROJECTS_NEEDS_ASKS_HOOK]: source({ count: 0, to: '/x' }), [PROJECTS_NEEDS_CHECKS_HOOK]: source(null) }),
    );
    await shown(quiet);
    expect(quiet.container.querySelector('[data-project-needs]')).toBeNull();
    await quiet.unmount();

    const alone = await mount(page({ [PROJECTS_NEEDS_ASKS_HOOK]: source({ count: 1, to: '/x' }) }));
    await settleUntil(() => alone.container.querySelector('[data-project-needs]') !== null, 'the strip', interact);
    expect(alone.container.querySelector('[data-project-need="checks"]')).toBeNull();
    await alone.unmount();

    const none = await mount(page({}));
    await shown(none);
    expect(none.container.querySelector('[data-project-needs]')).toBeNull();
    await none.unmount();
  });
});
