import { describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { PullsClient } from '../../../app/lib/client.ts';
import { ProjectSideList } from '../../../app/features/project-side/side-list.tsx';
import type { WatchOverview } from '../../../contract/index.ts';
import { overview, PROJECT, pull, REPO, view } from '../../fixtures/pulls-list-views.ts';

const fake = (answer: WatchOverview, projects: unknown = []): PullsClient => ({
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/watch') return answer;
    if (route === 'GET /v1/projects') return projects;
    throw new Error(`unexpected ${route}`);
  }) as PullsClient['call'],
});
const href = (_daemon: string, _plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/box/${screen}/${params.number ?? ''}`;

const withMain = (ci: string, ...pulls: ReturnType<typeof pull>[]) =>
  overview(
    view({
      repos: [
        {
          repo: REPO,
          account: 'github-1',
          login: 'me',
          checkedAt: '2026-02-03T11:59:00Z',
          pulls,
          main: {
            branch: 'main',
            commits: [{ sha: 'a'.repeat(7), line: 'Fix it', at: '2026-02-03T11:00:00Z' }],
            ci,
            lookedAt: '2026-02-03T11:59:00Z',
          },
        },
      ],
    }),
  );

const list = (client: PullsClient, navigated: string[], shown = true) => (
  <RouterProvider>
    <ScreenHrefProvider href={href}>
      <ProjectSideList
        client={client}
        daemon="box"
        onNavigate={to => navigated.push(to)}
        project={PROJECT}
        shown={shown}
      />
    </ScreenHrefProvider>
  </RouterProvider>
);
const text = (mounted: Mounted): string => mounted.container.textContent ?? '';

describe('the project panel beside a chat', () => {
  it('names what needs the person first, then the repository as a row and the open PRs: the Overview’s own parts', async () => {
    const navigated: string[] = [];
    const answer = withMain('failing', pull(1, { requestedMe: true, ci: 'passing', title: 'Add the export button' }));
    const mounted = await mount(list(fake(answer), navigated));
    await settleUntil(
      () => mounted.container.querySelector('[data-overview-part="open-prs"]') !== null,
      'the PRs',
      interact,
    );
    const needs = must(mounted.container.querySelector('[data-project-side-needs]'), 'the needs box');
    expect(needs.textContent).toContain('demo: CI fails on main');
    expect(needs.textContent).toContain('Add the export button (#1) needs your Yes');
    expect(mounted.container.querySelector('[data-overview-part="repositories"]')).not.toBeNull();
    expect(text(mounted)).toContain('Add the export button');
    // a press on a thing that needs the person goes where its address says (a PR opens in place through the caller)
    await interact(() =>
      must(
        mounted.container.querySelector<HTMLElement>('[data-project-side-need="yes-octo/demo#1"]'),
        'the row',
      ).click(),
    );
    expect(navigated).toEqual(['/d/box/pull/1']);
    await mounted.unmount();
  });

  it('has no needs box when nothing needs the person: nothing stands there, no "all good"', async () => {
    const mounted = await mount(list(fake(withMain('passing', pull(2, { ci: 'passing' }))), []));
    await settleUntil(
      () => mounted.container.querySelector('[data-overview-part="open-prs"]') !== null,
      'the PRs',
      interact,
    );
    expect(mounted.container.querySelector('[data-project-side-needs]')).toBeNull();
    expect(text(mounted)).not.toContain('all good');
    await mounted.unmount();
  });

  it('names four things and says how many more are there when five need the person', async () => {
    const pulls = [1, 2, 3, 4, 5].map(number => pull(number, { requestedMe: true, ci: 'passing' }));
    const mounted = await mount(list(fake(withMain('passing', ...pulls)), []));
    await settleUntil(
      () => mounted.container.querySelector('[data-project-side-needs]') !== null,
      'the needs',
      interact,
    );
    expect(mounted.container.querySelectorAll('[data-project-side-need]').length).toBe(4);
    expect(must(mounted.container.querySelector('[data-project-side-needs-more]'), 'the more link').textContent).toBe(
      '1 more',
    );
    await mounted.unmount();
  });

  it('with no repository in the answer says why, in the words the PR list uses, and not a bare "No open PRs"', async () => {
    const cases: readonly [string, WatchOverview, string, string][] = [
      [
        'no account',
        overview(view({ watch: false, watchedBy: 'default', repos: [] })),
        'no-reader',
        'No GitHub account linked to this project.',
      ],
      [
        'watch off',
        overview(view({ watch: false, watchedBy: 'you', repos: [] })),
        'watch-off',
        'You stopped watching this project.',
      ],
      [
        'not read yet',
        overview(view({ repos: [] })),
        'no-results',
        'No results yet. Ferretry has not read this project’s pull requests so far.',
      ],
    ];
    for (const [, answer, reason, words] of cases) {
      const mounted = await mount(list(fake(answer), []));
      await settleUntil(
        () => mounted.container.querySelector('[data-project-side-empty]') !== null,
        'the reason',
        interact,
      );
      expect(
        mounted.container.querySelector('[data-project-side-empty]')?.getAttribute('data-project-side-empty'),
      ).toBe(reason);
      expect(text(mounted)).toBe(words);
      expect(mounted.container.querySelector('[data-overview-part]')).toBeNull();
      await mounted.unmount();
    }
  });

  it('a folder the project record says holds no repository says so, not "not read yet"', async () => {
    const answer = overview(view({ repos: [] }));
    const mounted = await mount(
      list(fake(answer, [{ id: PROJECT, name: 'harbor', path: '/work/harbor', repos: [] }]), []),
    );
    await settleUntil(
      () =>
        mounted.container.querySelector('[data-project-side-empty]')?.getAttribute('data-project-side-empty') ===
        'no-repos',
      'the folder words',
      interact,
    );
    expect(text(mounted)).toBe('No GitHub repository was found inside this project’s folder.');
    await mounted.unmount();
  });
});
