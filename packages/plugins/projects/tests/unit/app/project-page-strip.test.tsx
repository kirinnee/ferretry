import { beforeEach, describe, expect, it } from 'bun:test';
import { useEffect } from 'react';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import {
  PROJECTS_NEEDS_ASKS_HOOK,
  PROJECTS_NEEDS_CHECKS_HOOK,
  type ProjectNeedReading,
  type ProjectsNeedsSourceProps,
} from '../../../contract/index.ts';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { type Call, clickEvent, PROJECT, SWITCH_OFF, scripted } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';

const client = (project: ProjectInfo = PROJECT): ProjectsClient =>
  scripted({
    'GET /v1/projects': [project],
    'GET /v1/ferrets': [],
    'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
    [FILES]: (call: Call) => answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
  });

const page = (hooks: Record<string, unknown>, project: ProjectInfo = PROJECT) => (
  <WithAppHooks provided={hooks}>
    <RouterProvider>
      <ProjectDetailPage client={client(project)} daemon="workstation" projectId={PROJECT.id} />
    </RouterProvider>
  </WithAppHooks>
);

/** A source that says what it knows as soon as it is drawn, as a store-backed one does on its first read. */
const source = (reading: ProjectNeedReading) => ({
  source: function Source({ report }: ProjectsNeedsSourceProps) {
    useEffect(() => {
      report(reading);
    }, [report]);
    return null;
  },
});
const ready = (count: number, to: string): ProjectNeedReading => ({ state: 'ready', need: { count, to } });

const shown = async (mounted: Mounted): Promise<void> =>
  await settleUntil(
    () => mounted.container.querySelector(`[data-project-detail="${PROJECT.id}"]`) !== null,
    'the project page',
    interact,
  );

const press = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(clickEvent()));
};

// The strip stands on the Overview, and the tab is in the address: a file that ran before in this process may have left another one there.
beforeEach(() => window.history.replaceState(null, '', `/d/workstation/projects/${PROJECT.id}`));

describe('the header facts', () => {
  it('states the account, the repositories and the age under the name', async () => {
    const withFacts = ProjectInfoSchema.parse({
      ...PROJECT,
      accounts: ['github-harbor'],
      lastActivity: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    });
    const mounted = await mount(page({}, withFacts));
    await shown(mounted);
    expect(mounted.container.querySelector('[data-project-header-account="@harbor"]')?.textContent).toBe('@harbor');
    expect(mounted.container.querySelector('[data-project-header-repos]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-project-age]')?.textContent).toBe('active 3h ago');
    await mounted.unmount();

    const bare = await mount(page({}));
    await shown(bare);
    expect(bare.container.querySelector('[data-project-header-account="none"]')?.textContent).toBe('No account linked');
    expect(bare.container.querySelector('[data-project-age]')?.textContent).toMatch(/^created /u);
    await bare.unmount();
  });
});

describe('the needs-you strip', () => {
  it('says the asks and the red checks, and a tap goes to where each is', async () => {
    const mounted = await mount(
      page({
        [PROJECTS_NEEDS_ASKS_HOOK]: source(ready(2, '/d/workstation/agenda')),
        [PROJECTS_NEEDS_CHECKS_HOOK]: source(ready(1, '/d/workstation/pulls')),
      }),
    );
    await settleUntil(() => mounted.container.querySelector('[data-project-needs]') !== null, 'the strip', interact);
    expect([...mounted.container.querySelectorAll('[data-project-need]')].map(each => each.textContent)).toEqual([
      '1 red check',
      '2 asks',
    ]);
    await press(must(mounted.container.querySelector('[data-project-need="checks-count"]'), 'the checks'));
    expect(window.location.pathname).toBe('/d/workstation/pulls');
    await mounted.unmount();
  });

  it('is not on the page when every source it has is ready and zero (or hidden), or none is provided', async () => {
    const quiet = await mount(
      page({
        [PROJECTS_NEEDS_ASKS_HOOK]: source(ready(0, '/x')),
        [PROJECTS_NEEDS_CHECKS_HOOK]: source({ state: 'hidden' }),
      }),
    );
    await shown(quiet);
    expect(quiet.container.querySelector('[data-project-needs]')).toBeNull();
    await quiet.unmount();

    const none = await mount(page({}));
    await shown(none);
    expect(none.container.querySelector('[data-project-needs]')).toBeNull();
    await none.unmount();
  });

  it('is on the page while a source has not answered, and for one that failed, beside its last count', async () => {
    const waiting = await mount(
      page({
        [PROJECTS_NEEDS_ASKS_HOOK]: source({ state: 'loading' }),
        [PROJECTS_NEEDS_CHECKS_HOOK]: source(ready(0, '/x')),
      }),
    );
    await settleUntil(() => waiting.container.querySelector('[data-project-needs]') !== null, 'the strip', interact);
    expect(waiting.container.querySelector('[data-project-need-note="asks"]')?.textContent).toBe('Checking asks…');
    await waiting.unmount();

    const failed = await mount(
      page({
        [PROJECTS_NEEDS_ASKS_HOOK]: source({ state: 'ready', need: { count: 1, to: '/ask' } }),
        [PROJECTS_NEEDS_CHECKS_HOOK]: source({ state: 'failed', last: { count: 3, to: '/prs' } }),
      }),
    );
    await settleUntil(() => failed.container.querySelector('[data-project-needs]') !== null, 'the strip', interact);
    expect(failed.container.querySelector('[data-project-need-note="checks"]')?.textContent).toBe('Couldn’t check PRs');
    expect(failed.container.querySelector('[data-project-need="checks-count"]')?.textContent).toBe('3 red checks');
    expect(failed.container.querySelector('[data-project-need="asks-count"]')?.textContent).toBe('1 ask');
    await failed.unmount();

    const bare = await mount(page({ [PROJECTS_NEEDS_CHECKS_HOOK]: source({ state: 'failed' }) }));
    await settleUntil(() => bare.container.querySelector('[data-project-needs]') !== null, 'the strip', interact);
    expect(bare.container.querySelector('[data-project-need]')).toBeNull();
    expect(bare.container.querySelector('[data-project-need-note="checks"]')).not.toBeNull();
    await bare.unmount();
  });
  it('names each thing on its own row with a sign and an arrow, four at most then "N more", and a press goes there', async () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(id => ({
      id,
      words: `item ${id}`,
      to: `/d/workstation/x-${id}`,
    }));
    const mounted = await mount(
      page({
        [PROJECTS_NEEDS_CHECKS_HOOK]: source({ state: 'ready', need: { count: items.length, to: '/x', items } }),
      }),
    );
    await settleUntil(() => mounted.container.querySelector('[data-project-needs]') !== null, 'the strip', interact);
    const rows = (): (string | null)[] =>
      [...mounted.container.querySelectorAll('[data-project-need]')].map(each => each.textContent);
    expect(rows()).toEqual(['item a', 'item b', 'item c', 'item d']);
    expect(mounted.container.querySelector('[data-project-needs-more]')?.textContent).toBe('3 more');
    expect(mounted.container.textContent).not.toContain('Needs you');
    await press(must(mounted.container.querySelector('[data-project-needs-more]'), 'the more word'));
    expect(rows()).toHaveLength(7);
    expect(mounted.container.querySelector('[data-project-needs-more]')).toBeNull();
    await press(must(mounted.container.querySelector('[data-project-need="b"]'), 'row b'));
    expect(window.location.pathname).toBe('/d/workstation/x-b');
    await mounted.unmount();
  });
});

describe('a source that says the same thing again', () => {
  /** A source that reports on EVERY draw, a new object each time, as one that holds a changing function would. */
  const chatty = (counter: { draws: number }, reading: ProjectNeedReading) => ({
    source: function Chatty({ report }: ProjectsNeedsSourceProps) {
      counter.draws += 1;
      useEffect(() => {
        report(JSON.parse(JSON.stringify(reading)) as ProjectNeedReading);
      });
      return null;
    },
  });

  it('settles: an equal report is no news, so the page does not draw itself in a circle (under a shell)', async () => {
    const asks = { draws: 0 };
    const checks = { draws: 0 };
    const mounted = await mount(
      page({
        [PROJECTS_NEEDS_ASKS_HOOK]: chatty(asks, ready(2, '/d/workstation/agenda')),
        [PROJECTS_NEEDS_CHECKS_HOOK]: chatty(checks, ready(1, '/d/workstation/pulls')),
      }),
    );
    await settleUntil(() => mounted.container.querySelector('[data-project-needs]') !== null, 'the strip', interact);
    await interact(async () => {
      for (let turn = 0; turn < 60; turn += 1) await new Promise(resolve => setImmediate(resolve));
    });
    // Each source draws once to report and once more when its own kind lands; not once per report, forever.
    expect(asks.draws).toBeLessThan(8);
    expect(checks.draws).toBeLessThan(8);
    expect([...mounted.container.querySelectorAll('[data-project-need]')].map(each => each.textContent)).toEqual([
      '1 red check',
      '2 asks',
    ]);
    await mounted.unmount();
  });

  it('still takes a report that differs: a new count replaces the old one', async () => {
    let say: ((reading: ProjectNeedReading) => void) | undefined;
    const live = {
      source: function Live({ report }: ProjectsNeedsSourceProps) {
        say = report;
        return null;
      },
    };
    const mounted = await mount(page({ [PROJECTS_NEEDS_ASKS_HOOK]: live }));
    await shown(mounted);
    await interact(() => say?.(ready(2, '/a')));
    expect(mounted.container.querySelector('[data-project-need="asks-count"]')?.textContent).toBe('2 asks');
    await interact(() => say?.(ready(2, '/a')));
    await interact(() => say?.(ready(5, '/a')));
    expect(mounted.container.querySelector('[data-project-need="asks-count"]')?.textContent).toBe('5 asks');
    await mounted.unmount();
  });

  it('on a wide screen the last odd row takes both columns, so a lone "1 ask" has its arrow at the strip’s end', async () => {
    const lone = await mount(page({ [PROJECTS_NEEDS_ASKS_HOOK]: source(ready(1, '/a')) }));
    await shown(lone);
    const only = must(lone.container.querySelector('[data-project-need="asks-count"]'), 'the row');
    expect(only.className).toContain('md:col-span-2');
    await lone.unmount();

    const pair = await mount(
      page({
        [PROJECTS_NEEDS_ASKS_HOOK]: source(ready(1, '/a')),
        [PROJECTS_NEEDS_CHECKS_HOOK]: source(ready(3, '/c')),
      }),
    );
    await shown(pair);
    for (const row of pair.container.querySelectorAll('[data-project-need]')) {
      expect(row.className).not.toContain('md:col-span-2');
    }
    await pair.unmount();
  });
});
