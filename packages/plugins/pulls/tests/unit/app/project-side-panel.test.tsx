import { describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, mount, RouterProvider, settleUntil, WithViewPlace } from '@ferretry/app/testing';
import type { ReactElement, ReactNode } from 'react';
import { createPanel, PROJECT_NOT_READ } from '../../../app/features/project-side/screen.tsx';
import type { PullsClient } from '../../../app/lib/client.ts';
import { overview, PROJECT, pull, REPO, view } from '../../fixtures/pulls-list-views.ts';

const place = {
  daemon: 'box',
  machine: 'box',
  online: true,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: async <T,>(act: () => Promise<T>) => await act(),
} as never;
const href = (_d: string, _p: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/box/${screen}/${params.number ?? ''}`;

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
const refusal = Symbol('the read fails');
const clientOf = (own: unknown, project: unknown): PullsClient => ({
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/for-ferret/:ferret') {
      if (own === refusal) throw new Error('down');
      return own;
    }
    if (route === 'GET /v1/pulls/for-ferret/:ferret/project') {
      if (project === refusal) throw new Error('down');
      return project;
    }
    if (route === 'GET /v1/pulls/watch') return watch;
    if (route === 'GET /v1/projects') return [];
    throw new Error(`unexpected ${route}`);
  }) as PullsClient['call'],
});
const panel = (client: PullsClient): ReactElement => {
  const Component = createPanel(client) as unknown as (props: { readonly subject: string }) => ReactNode;
  return (
    <WithViewPlace place={place}>
      <RouterProvider>
        <ScreenHrefProvider href={href}>
          <Component subject="f1" />
        </ScreenHrefProvider>
      </RouterProvider>
    </WithViewPlace>
  );
};
const NO_REPO = {
  outcome: 'unavailable',
  why: 'no-repo',
  message: 'Ferretry does not know which repository this folder is. Open the project page so it scans them.',
} as const;

describe('the project panel beside a chat', () => {
  it('draws the project for a ferret started in the folder ABOVE its repositories: its own PR has no answer, the daemon places the project by the folder', async () => {
    const client = clientOf(NO_REPO, {
      outcome: 'project',
      project: PROJECT,
      name: 'harbor',
      watch: true,
      repos: [],
      elsewhere: [],
    });
    const mounted = await mount(panel(client));
    await settleUntil(
      () => mounted.container.querySelector('[data-project-side="list"]') !== null,
      'the list',
      interact,
    );
    await settleUntil(() => (mounted.container.textContent ?? '').includes('Water the roses'), 'the PR', interact);
    expect(mounted.container.textContent).not.toContain('does not know which repository');
    await mounted.unmount();
  });

  it('says the project route’s own words when neither answer names a project', async () => {
    const client = clientOf(NO_REPO, {
      outcome: 'unavailable',
      why: 'no-project',
      message: 'This ferret works outside every project, so Ferretry has no PRs to show for it.',
    });
    const mounted = await mount(panel(client));
    await settleUntil(
      () => (mounted.container.textContent ?? '').includes('works outside every project'),
      'the words',
      interact,
    );
    expect(mounted.container.textContent).not.toContain('does not know which repository');
    await mounted.unmount();
  });

  it('a failed project read says so: the first answer’s sentence, or its own words, never "reading" for good', async () => {
    const first = await mount(panel(clientOf(NO_REPO, refusal)));
    await settleUntil(
      () => (first.container.textContent ?? '').includes('does not know which repository'),
      'the first answer’s sentence',
      interact,
    );
    expect(first.container.textContent).not.toContain('Reading this ferret');
    await first.unmount();

    const none = await mount(panel(clientOf(refusal, refusal)));
    await settleUntil(() => (none.container.textContent ?? '').includes(PROJECT_NOT_READ), 'the own words', interact);
    expect(PROJECT_NOT_READ).toBe('Could not read this ferret’s project. It is tried again.');
    expect(none.container.textContent).not.toContain('Reading this ferret');
    await none.unmount();
  });
});
