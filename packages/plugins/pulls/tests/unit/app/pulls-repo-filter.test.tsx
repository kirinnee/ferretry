import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider, useRouter } from '@ferretry/app';
import { ensureDom, interact, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { type ReactNode, useState } from 'react';
import { ProjectPulls } from '../../../app/features/list/project-section.tsx';
import {
  OverviewLatest,
  OverviewOpenPulls,
  OverviewRepositories,
} from '../../../app/features/overview/overview-parts.tsx';
import type { PullsClient } from '../../../app/lib/client.ts';
import { NOW, overview, PROJECT, pull, view } from '../../fixtures/pulls-list-views.ts';

// These rows need a page's window; alone, no other file has made one yet.
ensureDom();

const DEMO = { provider: 'github', owner: 'octo', name: 'demo' } as const;
const OTHER_REPO = { provider: 'github', owner: 'octo', name: 'garden' } as const;
const repo = (
  ref: { readonly provider: 'github'; readonly owner: string; readonly name: string },
  ...pulls: ReturnType<typeof pull>[]
) => ({
  repo: ref,
  account: 'github-1',
  login: 'me',
  checkedAt: '2026-02-03T11:59:00Z',
  pulls,
});
const two = () =>
  overview(
    view({
      repos: [
        repo(DEMO, pull(1, { mine: true, title: 'Fix the tide table' })),
        repo(OTHER_REPO, pull(2, { mine: true, repo: OTHER_REPO, title: 'Water the roses' })),
      ],
    }),
  );
const clientOf = (answer: () => unknown): PullsClient => ({
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/watch') {
      const given = answer();
      if (given instanceof Error) throw given;
      return given;
    }
    if (route === 'GET /v1/projects') return [];
    throw new Error(`unexpected ${route}`);
  }) as PullsClient['call'],
});
const href = (_d: string, _p: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/box/${screen}/${params.number ?? ''}`;
const startAddress = window.location.href;
afterEach(() => window.history.replaceState(null, '', startAddress));

function At({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  useState(() => window.history.replaceState(null, '', url));
  return children;
}
function List({ client }: { readonly client: PullsClient }) {
  const { navigate } = useRouter();
  return <ProjectPulls client={client} daemon="box" nowMs={NOW} onNavigate={navigate} project={PROJECT} />;
}
const press = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
};
const rows = (container: HTMLElement): number[] =>
  [...container.querySelectorAll('[data-pull-row]')].map(el => Number(el.getAttribute('data-pull-row')));

describe('a press on one repository in the Overview', () => {
  const screen = (url: string) => (
    <At url={url}>
      <RouterProvider>
        <ScreenHrefProvider href={href}>
          <List client={clientOf(two)} />
        </ScreenHrefProvider>
      </RouterProvider>
    </At>
  );

  it('shows only that repository’s PRs and says so, and "All repositories" brings the rest back', async () => {
    const mounted = await mount(screen(`/d/box/projects/${PROJECT}?tab=prs&filter=all&repo=octo~garden`));
    await settleUntil(() => rows(mounted.container).length > 0, 'the rows', interact);
    expect(rows(mounted.container)).toEqual([2]);
    expect(must(mounted.container.querySelector('[data-pulls-only-repo]'), 'the line').textContent).toContain(
      'Only octo/garden',
    );
    await press(must(mounted.container.querySelector('[data-pulls-only-repo] button'), 'All repositories'));
    await settleUntil(() => rows(mounted.container).length === 2, 'both repositories', interact);
    expect(rows(mounted.container).sort()).toEqual([1, 2]);
    expect(window.location.search).not.toContain('repo=');
    await mounted.unmount();
  });

  it('a repository name this project does not have narrows nothing and draws no line', async () => {
    const mounted = await mount(screen(`/d/box/projects/${PROJECT}?tab=prs&filter=all&repo=octo~nothing`));
    await settleUntil(() => rows(mounted.container).length > 0, 'the rows', interact);
    expect(rows(mounted.container).sort()).toEqual([1, 2]);
    expect(mounted.container.querySelector('[data-pulls-only-repo]')).toBeNull();
    await mounted.unmount();
  });
});

describe('the Overview when the read fails', () => {
  const parts = (client: PullsClient) => (
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        {[OverviewRepositories, OverviewOpenPulls, OverviewLatest].map(Part => (
          <Part
            client={client}
            daemon="box"
            key={Part.name}
            layout="wide"
            onNavigate={() => undefined}
            project={PROJECT}
          />
        ))}
      </ScreenHrefProvider>
    </RouterProvider>
  );

  it('says it ONCE, not once for each of the three parts', async () => {
    const mounted = await mount(parts(clientOf(() => new Error('the daemon is away'))));
    await settleUntil(() => (mounted.container.textContent ?? '').includes('Could not read'), 'the sentence', interact);
    expect((mounted.container.textContent ?? '').split('Could not read').length - 1).toBe(1);
    await mounted.unmount();
  });

  it('says a project the daemon does not list once, too', async () => {
    const mounted = await mount(parts(clientOf(() => overview())));
    await settleUntil(() => (mounted.container.textContent ?? '').includes('does not list'), 'the sentence', interact);
    expect((mounted.container.textContent ?? '').split('does not list').length - 1).toBe(1);
    await mounted.unmount();
  });
});

describe('the Overview when nothing was read from GitHub', () => {
  const parts = (answer: unknown, projects: unknown) => (
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        {[OverviewRepositories, OverviewOpenPulls].map(Part => (
          <Part
            client={
              {
                call: async (route: string) => (route === 'GET /v1/pulls/watch' ? answer : projects),
              } as unknown as PullsClient
            }
            daemon="box"
            key={Part.name}
            layout="wide"
            onNavigate={() => undefined}
            project={PROJECT}
          />
        ))}
      </ScreenHrefProvider>
    </RouterProvider>
  );

  it('never says "No open PRs" beside a sentence that says nothing was read: with local repositories the Repositories part says why, with none the PR part does', async () => {
    const record = (repos: unknown[]) => [{ id: PROJECT, name: 'harbor', path: '/work/harbor', repos }];
    const noAccount = overview(view({ watch: false, watchedBy: 'default', repos: [] }));
    const local = await mount(parts(noAccount, record([{ path: 'web' }])));
    await settleUntil(
      () => local.container.querySelector('[data-overview-local-why]') !== null,
      'the local sentence',
      interact,
    );
    expect(local.container.textContent).toContain(
      'No GitHub account is linked, so CI and pull requests are not shown.',
    );
    expect(local.container.textContent).not.toContain('No open PRs');
    expect(local.container.querySelector('[data-overview-part="open-prs"]')).toBeNull();
    await local.unmount();

    const none = await mount(parts(noAccount, record([])));
    await settleUntil(
      () => none.container.querySelector('[data-overview-open-prs-empty]') !== null,
      'the reason',
      interact,
    );
    expect(none.container.textContent).not.toContain('No open PRs');
    await none.unmount();
  });
});
