import { afterEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import { ScreenHrefProvider, useRouter } from '@ferretry/app';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { ListClient } from '../../../app/features/list/api.ts';
import { ProjectChecksSource } from '../../../app/features/list/project-ci.tsx';
import type { ChecksReading } from '../../../app/features/list/project-ci-model.ts';
import { PullsList } from '../../../app/features/list/pulls-list.tsx';
import { ProjectPulls } from '../../../app/features/list/project-section.tsx';
import type { WatchOverview } from '../../../contract/index.ts';
import { NOW, OTHER, overview, PROJECT, pull, REPO, view } from '../../fixtures/pulls-list-views.ts';

/**
 * THE RED COUNT OPENS THE RED PRs (PJ-4 round 2, reviews a4/b3) and THE LIST'S SCOPE IS THE ADDRESS'S (a5). The fixture is the
 * case the reviewers named: two OLD failing PRs of mine behind more than 20 NEWER healthy ones, where an unfiltered list
 * shows the healthy ones first and a list that stops at 20 shows neither failing one.
 */
const HEALTHY = 25;
const OLD_RED = [901, 902];

const withRepo = (project: string, ...pulls: ReturnType<typeof pull>[]) =>
  view({
    project,
    repos: [{ repo: REPO, account: 'github-1', login: 'me', checkedAt: '2026-02-03T11:59:00Z', pulls }],
  });

const crowded = (): WatchOverview =>
  overview(
    withRepo(
      PROJECT,
      ...Array.from({ length: HEALTHY }, (_, index) =>
        pull(index + 1, { mine: true, ci: 'passing', updatedAt: `2026-02-03T11:${String(10 + index)}:00Z` }),
      ),
      ...OLD_RED.map(number => pull(number, { mine: true, ci: 'failing', updatedAt: '2026-01-10T09:00:00Z' })),
    ),
    withRepo(OTHER, pull(7, { mine: true })),
  );

/** What the daemon serves: the crowded project, until a test serves its own. */
let served: () => WatchOverview = crowded;
// Every unit file shares one process and one page address: put back the address this file found, or the next file
// that reads the filter from it (the PRs screen) opens on this file's last `?filter=failing`.
const startAddress = window.location.href;
afterEach(() => {
  served = crowded;
  window.history.replaceState(null, '', startAddress);
});

const client = (): ListClient => ({
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/watch') return served();
    if (route === 'GET /v1/projects') return [];
    throw new Error(`unexpected ${route}`);
  }) as ListClient['call'],
});

const href = (_daemon: string, _plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/box/${screen}/${params.number ?? ''}`;

function At({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  useState(() => window.history.replaceState(null, '', url));
  return children;
}

/** Hands the test the shell's own `navigate`, as a link elsewhere on the page would use it. */
let go: (to: string) => void = () => undefined;
function Grab({ children }: { readonly children: ReactNode }) {
  const { navigate } = useRouter();
  go = to => navigate(to);
  return children;
}

const shown = async (mounted: Mounted, selector: string): Promise<void> =>
  await settleUntil(() => mounted.container.querySelector(selector) !== null, selector, interact);

const rowNumbers = (mounted: Mounted): number[] =>
  [...mounted.container.querySelectorAll('[data-pull-row]')].map(el => Number(el.getAttribute('data-pull-row')));

const press = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
};

const screen = (url: string) => (
  <At url={url}>
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        <Grab>
          <Live />
        </Grab>
      </ScreenHrefProvider>
    </RouterProvider>
  </At>
);
function Live() {
  const { navigate } = useRouter();
  return <PullsList client={client()} daemon="box" nowMs={NOW} onNavigate={navigate} />;
}

const tab = (url: string, onSource?: (reading: ChecksReading) => void) => (
  <At url={url}>
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        <Grab>
          <TabAndStrip onSource={onSource} />
        </Grab>
      </ScreenHrefProvider>
    </RouterProvider>
  </At>
);
const shared = client();
function TabAndStrip({ onSource }: { readonly onSource?: ((reading: ChecksReading) => void) | undefined }) {
  const { navigate } = useRouter();
  return (
    <>
      {onSource !== undefined && (
        <ProjectChecksSource client={shared} daemon="box" project={PROJECT} report={onSource} />
      )}
      <ProjectPulls client={shared} daemon="box" project={PROJECT} nowMs={NOW} onNavigate={navigate} />
    </>
  );
}

describe('the Failing filter on the PRs list', () => {
  it('shows exactly the red PRs behind more than 20 newer healthy ones, with the count the chip says', async () => {
    const mounted = await mount(screen('/pulls?project=' + PROJECT));
    await shown(mounted, '[data-pull-row]');
    // Mine, newest first: the 20 newest healthy PRs fill the first page and neither failing PR is among them.
    expect(rowNumbers(mounted).some(number => OLD_RED.includes(number))).toBe(false);
    const chip = must(mounted.container.querySelector('[data-pulls-filter="failing"]'), 'the Failing chip');
    expect(chip.textContent).toContain(String(OLD_RED.length));
    await press(chip);
    expect(rowNumbers(mounted).sort()).toEqual([...OLD_RED].sort());
    // The filter and the project are both in the address.
    expect(window.location.search).toBe(`?project=${PROJECT}&filter=failing`);
    await mounted.unmount();
  });

  it('opens on Failing from the address alone', async () => {
    const mounted = await mount(screen(`/pulls?project=${PROJECT}&filter=failing`));
    await shown(mounted, '[data-pull-row]');
    expect(rowNumbers(mounted).sort()).toEqual([...OLD_RED].sort());
    expect(
      must(mounted.container.querySelector('[data-pulls-filter="failing"]'), 'the chip').getAttribute('aria-pressed'),
    ).toBe('true');
    await mounted.unmount();
  });
});

describe('the list’s project comes from the current address', () => {
  const sections = (mounted: Mounted): string[] =>
    [...mounted.container.querySelectorAll('[data-pulls-section]')].map(
      el => el.getAttribute('data-pulls-section') ?? '',
    );

  it('follows /pulls?project=A, then /pulls, then ?project=B on one mounted screen', async () => {
    const mounted = await mount(screen(`/pulls?project=${PROJECT}`));
    await shown(mounted, '[data-pulls-scope]');
    expect(sections(mounted)).toEqual([PROJECT]);
    await interact(() => go('/pulls'));
    expect(mounted.container.querySelector('[data-pulls-scope]')).toBeNull();
    expect(sections(mounted).sort()).toEqual([OTHER, PROJECT].sort());
    await interact(() => go(`/pulls?project=${OTHER}`));
    expect(sections(mounted)).toEqual([OTHER]);
    await mounted.unmount();
  });

  it('"Show every project" clears the project in the address and keeps the filter', async () => {
    const mounted = await mount(screen(`/pulls?project=${PROJECT}&filter=all`));
    await shown(mounted, '[data-pulls-scope]');
    await press(must(mounted.container.querySelector('[data-pulls-scope] button'), 'show every project'));
    expect(window.location.search).toBe('?filter=all');
    expect(sections(mounted).sort()).toEqual([OTHER, PROJECT].sort());
    await mounted.unmount();
  });
});

describe('the project page’s PRs tab on the red count’s link', () => {
  it('shows only the red PRs when the link is followed, also from inside the PRs tab', async () => {
    let reading: ChecksReading | undefined;
    const mounted = await mount(tab(`/d/box/projects/${PROJECT}?tab=prs`, next => (reading = next)));
    await shown(mounted, '[data-pull-row]');
    await settleUntil(() => reading?.state === 'ready', 'the red count', interact);
    // Already on the PRs tab, on All: the first 20 are healthy ones.
    expect(rowNumbers(mounted)).toHaveLength(20);
    const to = reading?.state === 'ready' ? reading.need.to : '';
    expect(reading).toMatchObject({ state: 'ready', need: { count: OLD_RED.length } });
    expect(to).toBe(`/d/box/projects/${PROJECT}?tab=prs&filter=failing`);
    await interact(() => go(to));
    expect(rowNumbers(mounted).sort()).toEqual([...OLD_RED].sort());
    await mounted.unmount();
  });

  it('keeps the tab in the address when a chip is pressed', async () => {
    const mounted = await mount(tab(`/d/box/projects/${PROJECT}?tab=prs`));
    await shown(mounted, '[data-pulls-filter="failing"]');
    await press(must(mounted.container.querySelector('[data-pulls-filter="failing"]'), 'the Failing chip'));
    expect(window.location.search).toBe('?tab=prs&filter=failing');
    expect(rowNumbers(mounted).sort()).toEqual([...OLD_RED].sort());
    await mounted.unmount();
  });
});

describe('the Failing filter opens every repository that has a failing PR', () => {
  const toggle = (mounted: Mounted, repo: string): Element =>
    must(mounted.container.querySelector(`[data-pulls-repo="${repo}"] [data-pulls-repo-toggle]`), `the ${repo} toggle`);
  const repoRow = (name: string, pulls: ReturnType<typeof pull>[], problem?: string) => ({
    repo: { ...REPO, name },
    account: 'github-1',
    login: 'me',
    checkedAt: '2026-02-03T11:59:00Z',
    pulls,
    ...(problem === undefined ? {} : { problem }),
  });

  it('shows both red rows when the repository was folded on All and the red count is followed on the same tab', async () => {
    const mounted = await mount(tab(`/d/box/projects/${PROJECT}?tab=prs`));
    await shown(mounted, '[data-pull-row]');
    await press(toggle(mounted, REPO.name));
    expect(rowNumbers(mounted)).toHaveLength(0);
    await interact(() => go(`/d/box/projects/${PROJECT}?tab=prs&filter=failing`));
    expect(rowNumbers(mounted).sort()).toEqual([...OLD_RED].sort());
    // The fold the person made on All is still theirs when they go back to it.
    await interact(() => go(`/d/box/projects/${PROJECT}?tab=prs`));
    expect(rowNumbers(mounted)).toHaveLength(0);
    await mounted.unmount();
  });

  it('shows the red rows on a fresh visit when two repositories that only have an error come first', async () => {
    served = () =>
      overview(
        view({
          repos: [
            repoRow('broken-a', [], 'rate limited'),
            repoRow('broken-b', [], 'rate limited'),
            repoRow(
              'demo',
              OLD_RED.map(number => pull(number, { mine: true, ci: 'failing' })),
            ),
          ],
        }),
      );
    const mounted = await mount(tab(`/d/box/projects/${PROJECT}?tab=prs&filter=failing`));
    await shown(mounted, '[data-pull-row]');
    expect(rowNumbers(mounted).sort()).toEqual([...OLD_RED].sort());
    await mounted.unmount();
  });

  it('shows the red rows again when the person folded them on Failing, went to All and came back', async () => {
    const mounted = await mount(tab(`/d/box/projects/${PROJECT}?tab=prs&filter=failing`));
    await shown(mounted, '[data-pull-row]');
    await press(toggle(mounted, REPO.name));
    expect(rowNumbers(mounted)).toHaveLength(0);
    await interact(() => go(`/d/box/projects/${PROJECT}?tab=prs`));
    await press(toggle(mounted, REPO.name));
    await interact(() => go(`/d/box/projects/${PROJECT}?tab=prs&filter=failing`));
    expect(rowNumbers(mounted).sort()).toEqual([...OLD_RED].sort());
    // And the fold made on All in between is still theirs.
    await interact(() => go(`/d/box/projects/${PROJECT}?tab=prs`));
    expect(rowNumbers(mounted)).toHaveLength(0);
    await mounted.unmount();
  });

  it('keeps the person’s own fold on Failing once they make one', async () => {
    const mounted = await mount(tab(`/d/box/projects/${PROJECT}?tab=prs&filter=failing`));
    await shown(mounted, '[data-pull-row]');
    await press(toggle(mounted, REPO.name));
    expect(rowNumbers(mounted)).toHaveLength(0);
    await mounted.unmount();
  });
});

describe('a refused read after good ones', () => {
  it('hides the red count (no stale number) instead of keeping the last one', async () => {
    let denied = false;
    let wake: (() => void) | undefined;
    const flaky: ListClient = {
      call: (async (route: string) => {
        if (route === 'GET /v1/projects') return [];
        if (denied) throw Object.assign(new Error('forbidden'), { status: 403 });
        return crowded();
      }) as ListClient['call'],
      subscribe: ((_event: unknown, handler: () => void) => {
        wake = handler;
        return () => undefined;
      }) as never,
    };
    const seen: ChecksReading[] = [];
    function Source() {
      return <ProjectChecksSource client={flaky} daemon="box" project={PROJECT} report={next => seen.push(next)} />;
    }
    const mounted = await mount(
      <RouterProvider>
        <ScreenHrefProvider href={href}>
          <Source />
        </ScreenHrefProvider>
      </RouterProvider>,
    );
    await settleUntil(() => seen.at(-1)?.state === 'ready', 'a good read', interact);
    denied = true;
    await interact(() => wake?.());
    await settleUntil(() => seen.at(-1)?.state === 'hidden', 'the refusal', interact);
    expect(seen.at(-1)).toEqual({ state: 'hidden' });
    await mounted.unmount();
  });
});
