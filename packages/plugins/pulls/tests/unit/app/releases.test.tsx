import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { ReleasesClient } from '../../../app/features/releases/api.ts';
import {
  checkedLabel,
  CODE_WORDS,
  isOld,
  OLD_AFTER_MS,
  publishedLabel,
  waitingWords,
} from '../../../app/features/releases/model.ts';
import { ReleasesSection } from '../../../app/features/releases/releases-section.tsx';
import { PULLS_CODES, type ReleaseEntry, type ReleasesAnswer } from '../../../contract/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-02-03T12:00:00Z');
const REPO = { provider: 'github', owner: 'octo-fake', name: 'demo' } as const;

const read = (over: Partial<Extract<ReleaseEntry, { state: 'read' }>> = {}): ReleaseEntry => ({
  state: 'read',
  repo: REPO,
  latest: {
    tag: 'v1.2.0',
    name: 'Spring release',
    publishedAt: '2026-01-31T12:00:00Z',
    url: 'https://github.com/octo-fake/demo/releases/tag/v1.2.0',
  },
  ready: {
    branch: 'main',
    commits: 5,
    pulls: [
      { number: 11, title: 'Add the export button' },
      { number: 10, title: 'Fix the flaky retry' },
    ],
    morePulls: 0,
    capped: false,
  },
  checkedAt: '2026-02-03T11:59:20Z',
  ...over,
});

const answerOf = (...repos: ReleaseEntry[]): ReleasesAnswer => ({ project: PROJECT, repos });

const href = (_daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/${plugin}/${screen}/${params.repo ?? ''}/${params.number ?? ''}`;

let open: Mounted | undefined;
afterEach(async () => {
  await open?.unmount();
  open = undefined;
});

/** A daemon that answers each read with the next scripted step (an answer, or an Error to refuse with). */
const scripted = (...steps: Array<ReleasesAnswer | Error | unknown>) => {
  const reads: Array<{ signal: AbortSignal | undefined; params: Record<string, string> | undefined }> = [];
  const wake: Array<(change: { project: string }) => void> = [];
  let at = 0;
  const client: ReleasesClient = {
    call: (async (_route: string, init?: { signal?: AbortSignal; params?: Record<string, string> }) => {
      reads.push({ signal: init?.signal, params: init?.params });
      const step = steps[Math.min(at, steps.length - 1)];
      at += 1;
      if (step instanceof Error) throw step;
      return step;
    }) as ReleasesClient['call'],
    subscribe: ((_event: unknown, listener: (change: { project: string }) => void) => {
      wake.push(listener);
      return () => undefined;
    }) as NonNullable<ReleasesClient['subscribe']>,
  };
  return {
    client,
    reads,
    fire: async (project: string) =>
      await interact(() => {
        for (const listener of wake) listener({ project });
      }),
  };
};

const section = (client: ReleasesClient, opened: string[] = []) => (
  <RouterProvider>
    <ScreenHrefProvider href={href}>
      <ReleasesSection
        client={client}
        daemon="workstation"
        nowMs={NOW}
        onOpen={to => opened.push(to)}
        project={PROJECT}
      />
    </ScreenHrefProvider>
  </RouterProvider>
);

const q = (selector: string): HTMLElement => must(open?.container.querySelector<HTMLElement>(selector), selector);

describe('the Releases section', () => {
  it('shows the latest release, its age, how many commits wait on the default branch and the merged PRs', async () => {
    const { client, reads } = scripted(answerOf(read()));
    open = await mount(section(client));
    await settleUntil(() => open?.container.querySelector('[data-releases]') !== null, 'the section', interact);
    expect(reads[0]?.params).toEqual({ project: PROJECT });
    const latest = q('[data-release-latest="v1.2.0"]');
    expect(latest.textContent).toContain('v1.2.0');
    expect(latest.textContent).toContain('Spring release');
    expect(latest.textContent).toContain('released 3 d ago');
    expect(
      latest.querySelector('a[href="https://github.com/octo-fake/demo/releases/tag/v1.2.0"]')?.getAttribute('rel'),
    ).toContain('noopener');
    expect(q('[data-release-ready]').textContent).toContain('5 commits on main since this release');
    expect(
      [...open!.container.querySelectorAll('[data-release-pull]')].map(el => el.getAttribute('data-release-pull')),
    ).toEqual(['11', '10']);
    // A listed PR opens its page in the app.
    expect(q('[data-release-pull="11"] a').getAttribute('href')).toBe('/d/pulls/pull/octo-fake~demo/11');
  });

  it('says how old the check is, and greys it after five minutes', async () => {
    const { client } = scripted(
      answerOf(read(), read({ repo: { ...REPO, name: 'old' }, checkedAt: '2026-02-03T11:50:00Z' })),
    );
    open = await mount(section(client));
    await settleUntil(() => open?.container.querySelector('[data-releases]') !== null, 'the section', interact);
    const fresh = q('[data-release-repo="demo"] [data-release-checked]');
    expect(fresh.textContent).toBe('checked 40 s ago');
    expect(fresh.getAttribute('data-release-checked')).toBe('fresh');
    const old = q('[data-release-repo="old"] [data-release-checked]');
    expect(old.textContent).toBe('checked 10 min ago');
    expect(old.getAttribute('data-release-checked')).toBe('old');
  });

  it('says "No releases yet" when there is no release, and names nothing waiting', async () => {
    const { client } = scripted(answerOf(read({ latest: undefined, ready: undefined })));
    open = await mount(section(client));
    await settleUntil(() => open?.container.querySelector('[data-releases]') !== null, 'the section', interact);
    expect(q('[data-release-repo]').textContent).toContain('No releases yet.');
    expect(open.container.querySelector('[data-release-ready]')).toBeNull();
  });

  it('says nothing new when nothing waits, and what was capped or left out', async () => {
    const { client } = scripted(
      answerOf(
        read({ ready: { branch: 'main', commits: 0, pulls: [], morePulls: 0, capped: false } }),
        read({
          repo: { ...REPO, name: 'busy' },
          ready: {
            branch: 'trunk',
            commits: 1,
            pulls: [{ number: 3, title: 'One' }],
            morePulls: 12,
            capped: true,
          },
        }),
      ),
    );
    open = await mount(section(client));
    await settleUntil(() => open?.container.querySelector('[data-releases]') !== null, 'the section', interact);
    expect(q('[data-release-repo="demo"] [data-release-ready]').textContent).toContain(
      'Nothing new on main since this release.',
    );
    const busy = q('[data-release-repo="busy"]').textContent ?? '';
    expect(busy).toContain('1 commit on trunk since this release');
    expect(busy).toContain('and 12 more merged pull requests');
    expect(busy).toContain('Only the newest commits are listed here.');
  });

  it('says why a repository could not be read, and why only the count could not', async () => {
    const { client } = scripted(
      answerOf(
        { state: 'unread', repo: REPO, code: PULLS_CODES.noAccount },
        read({ repo: { ...REPO, name: 'half' }, ready: undefined, readyCode: PULLS_CODES.paused }),
      ),
    );
    open = await mount(section(client));
    await settleUntil(() => open?.container.querySelector('[data-releases]') !== null, 'the section', interact);
    expect(q('[data-release-repo="demo"] [data-release-unread]').textContent).toBe(CODE_WORDS[PULLS_CODES.noAccount]);
    expect(open.container.querySelector('[data-release-repo="demo"] [data-release-checked]')).toBeNull();
    const half = q('[data-release-repo="half"]');
    expect(half.textContent).toContain('v1.2.0');
    expect(half.textContent).toContain('What is waiting could not be counted.');
    expect(half.textContent).toContain(CODE_WORDS[PULLS_CODES.paused]);
  });

  it('draws a stranger’s text as inert text and links only an https://github.com address', async () => {
    const { client } = scripted(
      answerOf(
        read({
          latest: {
            tag: 'v9',
            name: '<img src=x onerror=alert(1)>',
            publishedAt: '2026-02-03T11:00:00Z',
            url: 'https://github.com.evil.example/octo-fake/demo/releases/tag/v9',
          },
          ready: {
            branch: 'main',
            commits: 1,
            pulls: [{ number: 5, title: '<script>x()</script> ‮bidi' }],
            morePulls: 0,
            capped: false,
          },
        }),
      ),
    );
    open = await mount(section(client));
    await settleUntil(() => open?.container.querySelector('[data-releases]') !== null, 'the section', interact);
    expect(open.container.querySelector('img, script')).toBeNull();
    expect(q('[data-release-latest]').textContent).toContain('<img src=x onerror=alert(1)>');
    expect(open.container.querySelector('a[href^="https://github.com.evil"]')).toBeNull();
  });

  it('lists a PR as plain text when the shell gives no address for the PR page', async () => {
    const { client } = scripted(answerOf(read()));
    open = await mount(
      <ReleasesSection client={client} daemon="workstation" nowMs={NOW} onOpen={() => undefined} project={PROJECT} />,
    );
    await settleUntil(() => open?.container.querySelector('[data-releases]') !== null, 'the section', interact);
    expect(q('[data-release-pull="11"]').textContent).toContain('Add the export button');
    expect(open.container.querySelector('[data-release-pull="11"] a')).toBeNull();
  });

  it('lists the first five waiting PRs and shows the rest on a press, twenty at a time', async () => {
    const pulls = Array.from({ length: 30 }, (_, at) => ({ number: 100 - at, title: `Change ${at + 1}` }));
    const { client } = scripted(
      answerOf(read({ ready: { branch: 'main', commits: 30, pulls, morePulls: 0, capped: false } })),
    );
    open = await mount(section(client));
    await settleUntil(() => open?.container.querySelector('[data-releases]') !== null, 'the section', interact);
    const count = () => open?.container.querySelectorAll('[data-release-pull]').length;
    expect(count()).toBe(5);
    expect(q('[data-release-more]').textContent).toBe('Show 20 more (25 hidden)');
    await interact(() => q('[data-release-more]').click());
    expect(count()).toBe(25);
    expect(q('[data-release-more]').textContent).toBe('Show 5 more');
    await interact(() => q('[data-release-more]').click());
    expect(count()).toBe(30);
    expect(open.container.querySelector('[data-release-more]')).toBeNull();
  });

  it('draws nothing while loading and for a project with no GitHub repository', async () => {
    const { client } = scripted(answerOf());
    open = await mount(section(client));
    await settleUntil(() => open?.container.querySelector('[data-releases]') === null, 'nothing drawn', interact);
    expect(open.container.textContent).toBe('');
  });

  it('says so when the first read fails, and keeps the last list with a warning when a later read does', async () => {
    const failing = scripted(new Error('the daemon is away'));
    open = await mount(section(failing.client));
    await settleUntil(() => open?.container.querySelector('[data-releases-failed]') !== null, 'the failure', interact);
    expect(q('[data-releases-failed]').textContent).toBe('Could not read releases: the daemon is away');
    await open.unmount();

    const { client, fire } = scripted(answerOf(read()), new Error('offline'));
    open = await mount(section(client));
    await settleUntil(() => open?.container.querySelector('[data-releases]') !== null, 'the list', interact);
    await fire(PROJECT);
    await settleUntil(
      () => (open?.container.textContent ?? '').includes('Could not refresh (offline)'),
      'the stale note',
      interact,
    );
    expect(open.container.querySelector('[data-release-latest]')).not.toBeNull();
  });

  it('reads again at once when THIS project’s PRs change, never for another project’s, and lets only the newest read count', async () => {
    const { client, reads, fire } = scripted(answerOf(read()), answerOf(read({ ready: undefined })));
    open = await mount(section(client));
    await settleUntil(() => reads.length === 1, 'the first read', interact);
    await fire('99999999-9999-4999-8999-999999999999');
    expect(reads).toHaveLength(1);
    await fire(PROJECT);
    await settleUntil(() => reads.length === 2, 'the second read', interact);
    expect(reads[0]?.signal?.aborted).toBe(true);
    expect(reads[1]?.signal?.aborted).toBe(false);
    await settleUntil(
      () => open?.container.querySelector('[data-release-ready]') === null,
      'the newer answer',
      interact,
    );
  });

  it('reads again every 60 seconds by itself', async () => {
    const timers: Array<() => void> = [];
    const { setTimeout: set } = globalThis;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 60_000) {
        timers.push(fn);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return (set as unknown as (...a: unknown[]) => ReturnType<typeof setTimeout>)(fn, ms, ...rest);
    }) as typeof setTimeout;
    try {
      const { client, reads } = scripted(answerOf(read()));
      open = await mount(section(client));
      await settleUntil(() => timers.length === 1, 'the timer', interact);
      await interact(() => timers[0]?.());
      await settleUntil(() => reads.length === 2, 'the timed read', interact);
    } finally {
      globalThis.setTimeout = set;
    }
  });
});

describe('the Releases words', () => {
  it('reads a check’s age in seconds, minutes, hours and days, and a bad time as itself', () => {
    expect(checkedLabel(NOW, '2026-02-03T11:59:20Z')).toBe('checked 40 s ago');
    expect(checkedLabel(NOW, '2026-02-03T12:00:30Z')).toBe('checked 0 s ago');
    expect(checkedLabel(NOW, '2026-02-03T11:55:00Z')).toBe('checked 5 min ago');
    expect(checkedLabel(NOW, '2026-02-03T08:00:00Z')).toBe('checked 4 h ago');
    expect(checkedLabel(NOW, '2026-01-30T12:00:00Z')).toBe('checked 4 d ago');
    expect(checkedLabel(NOW, 'soon')).toBe('checked soon');
  });

  it('is old only past five minutes', () => {
    expect(isOld(NOW, new Date(NOW - OLD_AFTER_MS).toISOString())).toBe(false);
    expect(isOld(NOW, new Date(NOW - OLD_AFTER_MS - 1000).toISOString())).toBe(true);
    expect(isOld(NOW, 'soon')).toBe(false);
  });

  it('reads a release’s age', () => {
    expect(publishedLabel(NOW, '2026-02-03T11:59:50Z')).toBe('just now');
    expect(publishedLabel(NOW, '2026-02-03T11:30:00Z')).toBe('30 min ago');
    expect(publishedLabel(NOW, '2026-02-03T07:00:00Z')).toBe('5 h ago');
    expect(publishedLabel(NOW, '2026-01-30T12:00:00Z')).toBe('4 d ago');
    expect(publishedLabel(NOW, 'soon')).toBe('soon');
  });

  it('has a sentence for every reason a read can fail, and counts one commit in the singular', () => {
    for (const code of Object.values(PULLS_CODES)) expect(CODE_WORDS[code].length).toBeGreaterThan(10);
    const ready = { branch: 'main', commits: 1, pulls: [], morePulls: 0, capped: false };
    expect(waitingWords(ready)).toBe('1 commit on main since this release');
    expect(waitingWords({ ...ready, commits: 0 })).toBe('Nothing new on main since this release.');
  });
});
