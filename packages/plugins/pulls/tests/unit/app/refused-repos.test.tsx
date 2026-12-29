import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider, useRouter } from '@ferretry/app';
import { ensureDom, interact, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { type ReactNode, useState } from 'react';
import { ProjectPulls } from '../../../app/features/list/project-section.tsx';
import { ProjectRuns } from '../../../app/features/list/project-ci.tsx';
import { OverviewOpenPulls, OverviewRepositories } from '../../../app/features/overview/overview-parts.tsx';
import type { PullsClient } from '../../../app/lib/client.ts';
import { NOW, overview, PROJECT, pull, view } from '../../fixtures/pulls-list-views.ts';

// A repository GitHub refuses is never "none": it stands by name, with why and the one thing to do.
ensureDom();

const VAULT = { provider: 'github', owner: 'acme', name: 'vault' } as const;
const DEMO = { provider: 'github', owner: 'octo', name: 'demo' } as const;
const quiet = {
  repo: DEMO,
  account: 'github-1',
  login: 'me',
  checkedAt: '2026-02-03T11:59:00Z',
  pulls: [] as ReturnType<typeof pull>[],
};
const clientOf = (answer: unknown, projects: unknown = []): PullsClient => ({
  call: (async (route: string) => (route === 'GET /v1/pulls/watch' ? answer : projects)) as PullsClient['call'],
});
const href = (_d: string, _p: string, screen: string) => `/d/box/${screen}/`;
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
const listOf = async (answer: unknown) => {
  const mounted = await mount(
    <At url={`/d/box/projects/${PROJECT}?tab=prs&filter=all`}>
      <RouterProvider>
        <ScreenHrefProvider href={href}>
          <List client={clientOf(answer)} />
        </ScreenHrefProvider>
      </RouterProvider>
    </At>,
  );
  await settleUntil(() => (mounted.container.textContent ?? '').length > 20, 'the list', interact);
  return mounted;
};
const refusedOf = (container: HTMLElement, name: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[data-refused-repo="${name}"]`), `the line of ${name}`);

describe('the pull request list when GitHub refuses a repository', () => {
  it('a project whose only repository was refused names it and says why, never "No results yet"', async () => {
    const mounted = await listOf(overview(view({ repos: [], unreadable: [{ repo: VAULT, code: 'pulls_denied' }] })));
    const line = refusedOf(mounted.container, 'acme/vault');
    expect(line.textContent).toContain('acme/vault could not be read.');
    expect(line.textContent).toContain('This account cannot see acme/vault');
    expect(mounted.container.textContent).not.toContain('No results yet');
    expect(mounted.container.textContent).not.toContain('pulls_');
    await mounted.unmount();
  });

  it('beside a repository with nothing open, "none" is said only of the ones that were read', async () => {
    const mounted = await listOf(
      overview(view({ repos: [quiet], unreadable: [{ repo: VAULT, code: 'pulls_org_blocked' }] })),
    );
    const line = refusedOf(mounted.container, 'acme/vault');
    expect(line.textContent).toContain('acme has not allowed Ferretry');
    const link = must(line.querySelector('a'), 'where the owner allows it');
    expect(link.getAttribute('href')).toBe('https://github.com/organizations/acme/settings/oauth_application_policy');
    expect(mounted.container.textContent).toContain('No open pull requests in the repositories that could be read.');
    expect(mounted.container.textContent).not.toMatch(/No open pull requests\.(?! )/u);
    await mounted.unmount();
  });

  it('a sign-out says to connect the account again; a refusal that is not a sign-out never does', async () => {
    const out = await listOf(overview(view({ repos: [], unreadable: [{ repo: VAULT, code: 'pulls_signed_out' }] })));
    expect(refusedOf(out.container, 'acme/vault').textContent).toContain('Connect the account again');
    await out.unmount();
    for (const code of ['pulls_denied', 'pulls_not_found', 'pulls_org_blocked']) {
      const other = await listOf(overview(view({ repos: [], unreadable: [{ repo: VAULT, code }] })));
      expect(refusedOf(other.container, 'acme/vault').textContent).not.toContain('Connect the account again');
      await other.unmount();
    }
  });

  it('a repository that was read before and is refused now keeps its rows and says why, with no code on the screen', async () => {
    const earlier = {
      ...quiet,
      repo: VAULT,
      pulls: [pull(7, { repo: VAULT, title: 'Rotate the keys' })],
      problem: 'pulls_denied',
    };
    const mounted = await listOf(overview(view({ repos: [earlier] })));
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('Rotate the keys');
    expect(text).toContain('The last read of this repository did not work');
    expect(text).toContain('This account cannot see acme/vault');
    expect(text).not.toContain('pulls_denied');
    await mounted.unmount();
  });
});

describe('the Overview when GitHub refuses a repository', () => {
  const parts = (answer: unknown, projects: unknown) => (
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        {[OverviewRepositories, OverviewOpenPulls].map(Part => (
          <Part
            client={clientOf(answer, projects)}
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

  it('with local repositories the refused one is named, and "Not read from GitHub yet" is not said of it', async () => {
    const record = [{ id: PROJECT, name: 'harbor', path: '/work/harbor', repos: [{ path: 'web' }] }];
    const mounted = await mount(
      parts(overview(view({ repos: [], unreadable: [{ repo: VAULT, code: 'pulls_org_blocked' }] })), record),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-refused-repo]') !== null,
      'the refused line',
      interact,
    );
    expect(refusedOf(mounted.container, 'acme/vault').textContent).toContain('has not allowed Ferretry');
    expect(mounted.container.textContent).not.toContain('Not read from GitHub yet');
    await mounted.unmount();
  });

  it('with no local repository the part still names the refused one', async () => {
    const mounted = await mount(
      parts(overview(view({ repos: [], unreadable: [{ repo: VAULT, code: 'pulls_not_found' }] })), []),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-refused-repo]') !== null,
      'the refused line',
      interact,
    );
    expect(refusedOf(mounted.container, 'acme/vault').textContent).toContain('This account cannot see acme/vault');
    await mounted.unmount();
  });

  it('"No open PRs." is said only when every repository was read', async () => {
    const mounted = await mount(
      parts(overview(view({ repos: [quiet], unreadable: [{ repo: VAULT, code: 'pulls_denied' }] })), []),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-overview-open-prs-empty]') !== null,
      'the empty line',
      interact,
    );
    const empty = must(mounted.container.querySelector('[data-overview-open-prs-empty]'), 'the empty line');
    expect(empty.textContent).toBe('No open PRs in the repositories that could be read.');
    await mounted.unmount();
    const whole = await mount(parts(overview(view({ repos: [quiet] })), []));
    await settleUntil(
      () => whole.container.querySelector('[data-overview-open-prs-empty]') !== null,
      'the empty line',
      interact,
    );
    expect(must(whole.container.querySelector('[data-overview-open-prs-empty]'), 'line').textContent).toBe(
      'No open PRs.',
    );
    await whole.unmount();
  });
});

describe('the CI page when GitHub refuses a repository', () => {
  const read = {
    ...quiet,
    main: {
      branch: 'main',
      commits: [{ sha: 'a'.repeat(7), line: 'Fix it', at: '2026-02-03T11:00:00Z' }],
      ci: 'passing',
      lookedAt: '2026-02-03T11:59:00Z',
    },
  };
  const runs = (answer: unknown) => (
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        <ProjectRuns
          client={clientOf(answer)}
          daemon="box"
          nowMs={NOW}
          onNavigate={() => undefined}
          project={PROJECT}
        />
      </ScreenHrefProvider>
    </RouterProvider>
  );

  it('two linked, one read and one refused: the refused one is named above the list, never left silent', async () => {
    const mounted = await mount(
      runs(overview(view({ repos: [read], unreadable: [{ repo: VAULT, code: 'pulls_denied' }] }))),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-ci-mains]') !== null,
      'the read repository',
      interact,
    );
    expect(refusedOf(mounted.container, 'acme/vault').textContent).toContain('This account cannot see acme/vault');
    await mounted.unmount();
  });

  it('with none read it says so and names the refused ones', async () => {
    const mounted = await mount(
      runs(overview(view({ repos: [], unreadable: [{ repo: VAULT, code: 'pulls_signed_out' }] }))),
    );
    await settleUntil(() => mounted.container.querySelector('[data-runs-empty]') !== null, 'the empty line', interact);
    expect(mounted.container.querySelector('[data-runs-empty]')?.textContent).toBe(
      'No repository could be read, so there are no runs to show.',
    );
    expect(refusedOf(mounted.container, 'acme/vault').textContent).toContain('Connect the account again');
    await mounted.unmount();
  });
});

describe('a single sign-on refusal on a screen', () => {
  it('says to sign in with single sign-on first and connect again, with the link, and not that Ferretry is not allowed', async () => {
    const mounted = await listOf(
      overview(view({ repos: [], unreadable: [{ repo: VAULT, code: 'pulls_sso_needed' }] })),
    );
    const line = refusedOf(mounted.container, 'acme/vault');
    expect(line.textContent).toContain('acme asks for single sign-on');
    expect(line.textContent).toContain('then connect the account again');
    expect(line.textContent).not.toContain('has not allowed Ferretry');
    expect(must(line.querySelector('a'), 'the link').getAttribute('href')).toBe('https://github.com/orgs/acme/sso');
    await mounted.unmount();
  });
});
