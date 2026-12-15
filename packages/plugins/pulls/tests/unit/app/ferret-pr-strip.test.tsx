import { describe, expect, it } from 'bun:test';
import type { ReactNode } from 'react';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, mount, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { createPanel } from '../../../app/features/ferret-pr/screen.tsx';
import { FerretPrStrip } from '../../../app/features/ferret-pr/strip.tsx';
import type { FerretPullClient } from '../../../app/features/ferret-pr/use-ferret-pull.ts';
import type { FerretPull } from '../../../contract/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const where = {
  project: PROJECT,
  repo: { provider: 'github', owner: 'octo', name: 'demo' },
  branch: 'feat/x',
} as const;
const AT = '2026-12-14T10:00:00.000Z';
type Pull = Extract<FerretPull, { outcome: 'pull' }>;

const pull = (patch: Partial<Pull> = {}): Pull => ({
  outcome: 'pull',
  ...where,
  number: 9,
  url: 'https://github.com/octo/demo/pull/9',
  state: 'open',
  review: 'none',
  ci: 'passing',
  headSha: 'a'.repeat(40),
  checks: { total: 3, passed: 3, failed: 0, running: 0, queued: 0 },
  failedJobs: [],
  fetchedAt: AT,
  ...patch,
});

const href = (_daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/${plugin}/${screen}/${params.project}/${params.repo}/${params.number}`;

const strip = (value: Pull) => (
  <RouterProvider>
    <ScreenHrefProvider href={href}>
      <FerretPrStrip daemon="workstation" pull={value} onOpen={() => undefined} />
    </ScreenHrefProvider>
  </RouterProvider>
);

describe('the PR & CI strip', () => {
  it('shows a green PR: link to the in-app page, state, CI word, counts, and no red line', async () => {
    const mounted = await mount(strip(pull()));
    const root = mounted.container.querySelector('[data-ferret-pr="9"]');
    expect(root?.textContent).toContain('PR #9');
    expect(root?.querySelector('a')?.getAttribute('href')).toBe(`/d/pulls/pull/${PROJECT}/octo~demo/9`);
    expect(root?.querySelector('[data-ferret-pr-state="open"]')).not.toBeNull();
    expect(root?.querySelector('[data-ferret-pr-ci="passing"]')?.textContent).toContain('CI passing');
    expect(root?.querySelector('[data-ferret-pr-checks]')?.textContent).toContain('3 passed · 0 failed · 0 waiting');
    expect(root?.querySelector('[data-ferret-pr-failed]')).toBeNull();
    await mounted.unmount();
  });

  it('names the red jobs and the review verdict, and counts the ones it does not name', async () => {
    const mounted = await mount(
      strip(
        pull({
          ci: 'failing',
          review: 'changes_requested',
          state: 'open',
          checks: { total: 5, passed: 1, failed: 3, running: 1, queued: 0 },
          failedJobs: [
            { id: '1', name: 'lint' },
            { id: '2', name: 'unit tests' },
          ],
        }),
      ),
    );
    const text = mounted.container.textContent ?? '';
    expect(mounted.container.querySelector('[data-ferret-pr-ci="failing"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-ferret-pr-review="changes_requested"]')).not.toBeNull();
    expect(text).toContain('Red:lintunit tests+1 more');
    expect(text).toContain('1 passed · 3 failed · 1 waiting');
    await mounted.unmount();
  });

  it('names at most two red jobs, cuts each with an ellipsis, and links "+N more" to the PR’s CI tab', async () => {
    const names = Array.from({ length: 10 }, (_, index) => `job ${index} ${'x'.repeat(190)}`);
    const mounted = await mount(
      strip(
        pull({
          ci: 'failing',
          checks: { total: 12, passed: 2, failed: 10, running: 0, queued: 0 },
          failedJobs: names.map((name, index) => ({ id: String(index + 1), name })),
        }),
      ),
    );
    const root = mounted.container.querySelector('[data-ferret-pr]');
    const jobs = [...(root?.querySelectorAll('[data-ferret-pr-job]') ?? [])];
    expect(jobs.map(job => job.textContent)).toEqual(names.slice(0, 2));
    for (const job of jobs) {
      expect(job.className).toContain('truncate');
      expect(job.className).toContain('max-w-');
      expect(job.getAttribute('title')).toBe(job.textContent);
    }
    const more = root?.querySelector('[data-ferret-pr-more]');
    expect(more?.textContent).toBe('+8 more');
    expect(more?.getAttribute('href')).toBe(`/d/pulls/pull-ci/${PROJECT}/octo~demo/9`);
    // A height cap with its own scroll, so the strip can never push the composer off a phone.
    expect(root?.className).toContain('max-h-[30vh]');
    expect(root?.className).toContain('overflow-y-auto');
    await mounted.unmount();
  });

  it('two or fewer red jobs are all named, with no "+N more"', async () => {
    const mounted = await mount(
      strip(
        pull({
          ci: 'failing',
          checks: { total: 3, passed: 1, failed: 2, running: 0, queued: 0 },
          failedJobs: [
            { id: '1', name: 'lint' },
            { id: '2', name: 'build' },
          ],
        }),
      ),
    );
    expect(mounted.container.querySelectorAll('[data-ferret-pr-job]')).toHaveLength(2);
    expect(mounted.container.querySelector('[data-ferret-pr-more]')).toBeNull();
    await mounted.unmount();
  });

  it('a merged PR reads as merged, and a PR with no checks shows no counts', async () => {
    const mounted = await mount(
      strip(pull({ state: 'merged', ci: 'none', checks: { total: 0, passed: 0, failed: 0, running: 0, queued: 0 } })),
    );
    expect(mounted.container.querySelector('[data-ferret-pr-state="merged"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-ferret-pr-checks]')).toBeNull();
    await mounted.unmount();
  });
});

/** A daemon whose answers the test sets, and a wake-up it can fire. */
function daemon(first: FerretPull) {
  let answer = first;
  const reads: unknown[] = [];
  const wake: Array<(change: { project: string }) => void> = [];
  const client: FerretPullClient = {
    call: (async (route: string, init: unknown) => {
      reads.push({ route, init });
      return answer;
    }) as FerretPullClient['call'],
    subscribe: ((_event: unknown, listener: (change: { project: string }) => void) => {
      wake.push(listener);
      return () => undefined;
    }) as NonNullable<FerretPullClient['subscribe']>,
  };
  return {
    client,
    reads,
    set: (next: FerretPull) => {
      answer = next;
    },
    fire: async (project: string) =>
      await interact(() => {
        for (const listener of wake) listener({ project });
      }),
  };
}

describe('the panel above the composer', () => {
  const Panel = (client: FerretPullClient) => {
    const Component = createPanel(client) as unknown as (props: { readonly subject: string }) => ReactNode;
    return (
      <RouterProvider>
        <Component subject="f1" />
      </RouterProvider>
    );
  };

  it('asks for its own ferret, draws a PR, and refreshes when the daemon says the project changed', async () => {
    const d = daemon(pull({ ci: 'running' }));
    const mounted = await mount(Panel(d.client));
    await settleUntil(
      () => mounted.container.querySelector('[data-ferret-pr-ci="running"]') !== null,
      'running',
      interact,
    );
    expect(d.reads[0]).toMatchObject({
      route: 'GET /v1/pulls/for-ferret/:ferret',
      init: { params: { ferret: 'f1' }, quiet: true },
    });
    d.set(
      pull({
        ci: 'failing',
        failedJobs: [{ id: '5', name: 'lint' }],
        checks: { total: 2, passed: 1, failed: 1, running: 0, queued: 0 },
      }),
    );
    // Another project's change is not this ferret's: no read.
    const before = d.reads.length;
    await d.fire('99999999-9999-4999-8999-999999999999');
    expect(d.reads.length).toBe(before);
    await d.fire(PROJECT);
    await settleUntil(() => mounted.container.querySelector('[data-ferret-pr-ci="failing"]') !== null, 'red', interact);
    expect(mounted.container.textContent).toContain('Red:lint');
    await mounted.unmount();
  });

  it('keeps the last good PR when GitHub could not be read, and draws nothing for a ferret with no PR', async () => {
    const d = daemon(pull());
    const mounted = await mount(Panel(d.client));
    await settleUntil(() => mounted.container.querySelector('[data-ferret-pr]') !== null, 'the strip', interact);
    d.set({ outcome: 'unknown', ...where, code: 'pulls_paused', fetchedAt: AT });
    await d.fire(PROJECT);
    await settleUntil(() => d.reads.length >= 2, 'the second read', interact);
    expect(mounted.container.querySelector('[data-ferret-pr]')).not.toBeNull();
    await mounted.unmount();

    for (const nothing of [
      { outcome: 'none', ...where, fetchedAt: AT },
      { outcome: 'unavailable', why: 'no-project', message: 'No project.' },
    ] as FerretPull[]) {
      const quiet = daemon(nothing);
      const empty = await mount(Panel(quiet.client));
      await settleUntil(() => quiet.reads.length >= 1, 'the read', interact);
      expect(empty.container.querySelector('[data-ferret-pr]')).toBeNull();
      await empty.unmount();
    }
  });
});
