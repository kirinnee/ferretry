import { describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens, ScreenHrefProvider, useRouter } from '@ferretry/app';
import { type ReactNode, useState } from 'react';
import {
  interact,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
  RouterProvider,
  settleUntil,
} from '@ferretry/app/testing';
import type { PullsClient } from '../../../app/lib/client.ts';
import { EVENT_ORDER } from '../../../app/features/list/model.ts';
import { PullsList } from '../../../app/features/list/pulls-list.tsx';
import { ProjectPhoneNews } from '../../../app/features/list/phone-news.tsx';
import { ProjectPulls } from '../../../app/features/list/project-section.tsx';
import type { WatchOverview } from '../../../contract/index.ts';
import { mixed, NOW, OTHER, overview, PROJECT, pull, REPO, view } from '../../fixtures/pulls-list-views.ts';

interface Call {
  readonly route: string;
  readonly init: { params?: Record<string, string>; body?: unknown } | undefined;
}

/** A fake daemon: the overview, the project names, and a PATCH that is recorded. `patchAnswer` may be an error. */
const fake = (
  current: () => WatchOverview,
  calls: Call[] = [],
  patchAnswer: unknown = { view: { project: PROJECT, watch: true, notify: {} } },
): PullsClient => ({
  call: (async (route: string, init?: Call['init']) => {
    calls.push({ route, init });
    if (route === 'GET /v1/pulls/watch') return current();
    if (route === 'GET /v1/projects') return [{ id: PROJECT, name: 'Demo project' }];
    if (route === 'PATCH /v1/pulls/watch/:project') {
      if (patchAnswer instanceof Error) throw patchAnswer;
      return patchAnswer;
    }
    throw new Error(`unexpected ${route}`);
  }) as PullsClient['call'],
});

const href = (_daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/${plugin}/${screen}/${params.repo ?? ''}/${params.number ?? ''}`;

/** The address the screen is opened at: the list reads its project and filter from it, as the shell's own page does. */
function At({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  useState(() => window.history.replaceState(null, '', url));
  return children;
}

/** The PRs screen as the shell draws it: its navigation writes the address, and the address is what the list shows. */
function Live({ client }: { readonly client: PullsClient }) {
  const { navigate } = useRouter();
  return <PullsList client={client} daemon="workstation" nowMs={NOW} onNavigate={navigate} />;
}

const screen = (client: PullsClient, url = '/pulls') => (
  <At url={url}>
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        <Live client={client} />
      </ScreenHrefProvider>
    </RouterProvider>
  </At>
);

/** The project's phone news (a Settings card's body): the same client, one project. */
const news = (client: PullsClient) => (
  <At url="/">
    <RouterProvider>
      <ProjectPhoneNews client={client} project={PROJECT} />
    </RouterProvider>
  </At>
);

const shown = async (mounted: Mounted, selector: string): Promise<void> =>
  await settleUntil(() => mounted.container.querySelector(selector) !== null, selector, interact);

const click = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
};

const rows = (mounted: Mounted): string[] =>
  [...mounted.container.querySelectorAll('[data-pull-row]')].map(el => el.getAttribute('data-pull-row') ?? '');

const chip = (mounted: Mounted, key: string): HTMLElement =>
  must(mounted.container.querySelector<HTMLElement>(`[data-pulls-filter="${key}"]`), `chip ${key}`);

describe('the PRs screen', () => {
  it('opens on "mine", counts every filter, and the chips narrow the list', async () => {
    const mounted = await mount(screen(fake(mixed)));
    await shown(mounted, '[data-pull-row]');
    expect(rows(mounted)).toEqual(['1']);
    expect(chip(mounted, 'mine').textContent).toContain('1');
    expect(chip(mounted, 'all').textContent).toContain('4');
    await click(chip(mounted, 'review'));
    expect(rows(mounted)).toEqual(['2']);
    await click(chip(mounted, 'all'));
    expect(rows(mounted)).toEqual(['4', '2', '1', '3']);
    expect(mounted.container.textContent).toContain('Demo project');
    await mounted.unmount();
  });

  it('shows each PR’s state: draft, review, CI, who and when, on one clock', async () => {
    const mounted = await mount(screen(fake(mixed)));
    await shown(mounted, '[data-pull-row]');
    await click(chip(mounted, 'all'));
    const row = (n: number) => must(mounted.container.querySelector<HTMLElement>(`[data-pull-row="${n}"]`), `row ${n}`);
    expect(row(1).querySelector('[data-pull-ci="failing"]')?.textContent).toBe('CI failing');
    expect(row(1).querySelector('[data-pull-review="changes_requested"]')?.textContent).toBe('Changes requested');
    expect(row(2).querySelector('[data-pull-ci="running"]')?.textContent).toBe('CI running');
    expect(row(2).querySelector('[data-pull-asked]')).not.toBeNull();
    expect(row(3).querySelector('[data-pull-draft]')).not.toBeNull();
    expect(row(3).textContent).toContain('updated 27h ago');
    expect(row(1).textContent).toContain('updated 4m ago');
    // Row 1 opens the PR page in the app and has a GitHub link beside it.
    expect(row(1).querySelector('a[href="/d/pulls/pull/octo~demo/1"]')).not.toBeNull();
    expect(row(1).querySelector('a[href="https://github.com/octo/demo/pull/1"]')?.getAttribute('rel')).toContain(
      'noopener',
    );
    await mounted.unmount();
  });

  it('draws a stranger’s title and login as inert text, and links only an https://github.com address', async () => {
    const hostile = overview(
      view({
        repos: [
          {
            repo: REPO,
            account: 'github-1',
            login: 'me',
            checkedAt: '2026-02-03T11:59:00Z',
            pulls: [
              pull(5, {
                title: `<img src=x onerror=alert(1)> <script>x()</script> ${'W'.repeat(300)}`,
                author: { login: 'evil' },
                url: 'https://github.com.evil.example/octo/demo/pull/5',
                mine: true,
              }),
              pull(6, { title: 'javascript link', url: 'https://github.com/octo/demo/pull/6', mine: true }),
            ],
          },
        ],
      }),
    );
    const mounted = await mount(screen(fake(() => hostile)));
    await shown(mounted, '[data-pull-row]');
    const root = mounted.container;
    for (const tag of ['img', 'script', 'iframe']) expect(root.querySelector(tag)).toBeNull();
    expect(root.textContent).toContain('<script>x()</script>');
    expect(root.querySelector('[data-pull-row="5"] bdi')?.textContent).toContain('<img');
    // The title breaks anywhere, so 300 unbroken characters cannot widen the page.
    expect(root.querySelector('[data-pull-row="5"] .\\[overflow-wrap\\:anywhere\\]')).not.toBeNull();
    // A look-alike host is not linked; the real one is.
    expect(root.querySelector('[data-pull-row="5"] a[href^="https://github.com.evil"]')).toBeNull();
    expect(root.querySelector('[data-pull-row="6"] a[href="https://github.com/octo/demo/pull/6"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('folds a long repository and every PR stays reachable', async () => {
    const many = overview(
      view({
        repos: [
          {
            repo: REPO,
            account: 'github-1',
            login: 'me',
            checkedAt: '2026-02-03T11:59:00Z',
            pulls: Array.from({ length: 45 }, (_, i) => pull(i + 1, { mine: true })),
          },
        ],
      }),
    );
    const mounted = await mount(screen(fake(() => many)));
    await shown(mounted, '[data-pull-row]');
    expect(rows(mounted)).toHaveLength(20);
    const more = must(
      [...mounted.container.querySelectorAll('button')].find(b => (b.textContent ?? '').includes('Show 20 more')),
      'a show-more button',
    );
    expect(more.textContent).toContain('25 hidden');
    await click(more);
    expect(rows(mounted)).toHaveLength(40);
    await click(
      must(
        [...mounted.container.querySelectorAll('button')].find(b => (b.textContent ?? '').includes('Show 5 more')),
        'last page',
      ),
    );
    expect(rows(mounted)).toHaveLength(45);
    await mounted.unmount();
  });

  it('says why a project shows nothing: watch off, no account, nothing open', async () => {
    const off = overview(view({ watch: false }));
    let mounted = await mount(screen(fake(() => off)));
    await shown(mounted, '[data-pulls-empty]');
    expect(mounted.container.querySelector('[data-pulls-empty="watch-off"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-pulls-watch] input[type="checkbox"]')).toBeNull();
    expect(mounted.container.querySelector('[data-pulls-watch-again]')?.textContent).toBe('Watch again');
    await mounted.unmount();

    const unlinked = overview(view({ watch: false, watchedBy: 'default', repos: [] }));
    mounted = await mount(screen(fake(() => unlinked)));
    await shown(mounted, '[data-pulls-empty="no-reader"]');
    expect(mounted.container.querySelector('[data-pulls-empty="no-reader"]')?.textContent).toContain(
      'No GitHub account linked to this project.',
    );
    expect(mounted.container.querySelector('[data-pulls-stop]')).toBeNull();
    await mounted.unmount();

    const lonely = overview(
      view({ repos: [], needsAccount: [{ provider: 'github', owner: 'octo', name: 'private' }] }),
    );
    mounted = await mount(screen(fake(() => lonely)));
    await shown(mounted, '[data-pulls-needs-account]');
    expect(mounted.container.querySelector('[data-pulls-needs-account]')?.textContent).toContain('octo/private');
    expect(mounted.container.querySelector('[data-pulls-empty="no-account"]')).not.toBeNull();
    await mounted.unmount();

    // A big project whose first read is not done says so, so a short list is never taken for a whole one.
    const partway = overview(view({ waiting: 166 }));
    mounted = await mount(screen(fake(() => partway)));
    await shown(mounted, '[data-pulls-waiting]');
    expect(mounted.container.querySelector('[data-pulls-waiting]')?.textContent).toBe(
      'Read 1 of 167 repositories. 166 not read yet, the rest follows.',
    );
    await mounted.unmount();
    const whole = overview(view());
    mounted = await mount(screen(fake(() => whole)));
    await shown(mounted, '[data-pulls-stop]');
    expect(mounted.container.querySelector('[data-pulls-waiting]')).toBeNull();
    await mounted.unmount();

    mounted = await mount(screen(fake(() => overview())));
    await shown(mounted, '[data-pulls-empty="no-projects"]');
    expect(mounted.container.querySelector('[data-pulls-empty] [data-empty-ferret="sit"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('says polling is paused to stay inside GitHub’s limit', async () => {
    const paused = overview(view({ pausedUntil: '2026-02-03T12:30:00Z' }));
    const mounted = await mount(screen(fake(() => paused)));
    await shown(mounted, '[data-pulls-paused]');
    expect(mounted.container.querySelector('[data-pulls-paused]')?.textContent).toContain('Paused until');
    expect(mounted.container.querySelector('[data-pulls-paused]')?.textContent).toContain(
      "to stay inside GitHub's limit",
    );
    await mounted.unmount();
  });

  it('turns the watch on with one PATCH naming only that change, then reads again', async () => {
    let current = overview(view({ watch: false }));
    const calls: Call[] = [];
    const mounted = await mount(screen(fake(() => current, calls)));
    await shown(mounted, '[data-pulls-watch]');
    current = overview(view({ watch: true }));
    await click(must(mounted.container.querySelector('[data-pulls-watch-again]'), 'watch again'));
    await settleUntil(() => calls.some(c => c.route.startsWith('PATCH')), 'the patch', interact);
    const patch = calls.find(c => c.route.startsWith('PATCH'));
    expect(patch?.init).toEqual({ params: { project: PROJECT }, body: { watch: true } });
    // It reads again so what is drawn is what the daemon holds.
    await settleUntil(
      () => mounted.container.querySelector('[data-pulls-stop]') !== null,
      'the watching controls',
      interact,
    );
    await mounted.unmount();
  });

  it('a watched project shows its PRs with only a quiet Stop watching, and stopping is one PATCH', async () => {
    let current = mixed();
    const calls: Call[] = [];
    const mounted = await mount(screen(fake(() => current, calls)));
    await shown(mounted, '[data-pull-row]');
    expect(mounted.container.querySelector('input[type="checkbox"][id^="pulls-watch"]')).toBeNull();
    const stop = must(mounted.container.querySelector<HTMLButtonElement>('[data-pulls-stop]'), 'stop');
    expect(stop.textContent).toContain('Stop watching');
    // The list comes first and the control after it.
    expect(
      must(mounted.container.querySelector('[data-pull-row]'), 'row').compareDocumentPosition(stop) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    current = overview(view({ watch: false }));
    await click(stop);
    await settleUntil(
      () => mounted.container.querySelector('[data-pulls-watch-again]') !== null,
      'watch again',
      interact,
    );
    const patches = calls.filter(c => c.route.startsWith('PATCH'));
    expect(patches.map(c => c.init?.body)).toEqual([{ watch: false }]);
    expect(mounted.container.querySelector('[data-pull-row]')).toBeNull();
    await mounted.unmount();
  });

  it('a project watched only by default asks the owner to pick what notifies the phone', async () => {
    const current = overview(
      view({
        watchedBy: 'default',
        notify: Object.fromEntries(EVENT_ORDER.map(event => [event, false])),
      }),
    );
    const mounted = await mount(news(fake(() => current)));
    await shown(mounted, '[data-pulls-notify-hint]');
    expect(mounted.container.querySelector('[data-pulls-notify-hint]')?.textContent).toBe(
      'Pick what should notify your phone.',
    );
    const boxes = [...mounted.container.querySelectorAll<HTMLInputElement>('[data-pulls-notify-event]')];
    expect(boxes).toHaveLength(EVENT_ORDER.length);
    expect(boxes.every(box => !box.checked)).toBe(true);
    await mounted.unmount();
  });

  it('sends one notify choice at a time, and shows a refusal as the daemon worded it', async () => {
    const calls: Call[] = [];
    const mounted = await mount(
      news(fake(() => overview(view()), calls, new Error('this device may not change settings'))),
    );
    await shown(mounted, '[data-pulls-notify-event="ciPassed"]');
    const box = must(mounted.container.querySelector<HTMLInputElement>('[data-pulls-notify-event="ciPassed"]'), 'box');
    expect(box.checked).toBe(false);
    await click(box);
    await settleUntil(() => mounted.container.querySelector('[role="alert"]') !== null, 'the refusal', interact);
    expect(calls.find(c => c.route.startsWith('PATCH'))?.init?.body).toEqual({ notify: { ciPassed: true } });
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain(
      'this device may not change settings',
    );
    await mounted.unmount();
  });

  it('shows a daemon-held change as one line and Decide, never as done, and reads again after the answer', async () => {
    const calls: Call[] = [];
    const client = fake(() => overview(view()), calls, {
      held: ['Turning this on is held for the owner.'],
      view: { project: PROJECT, watch: true, notify: {} },
    });
    noteClientDaemon(client, 'pulls-m');
    const mounted = await mount(news(client));
    await shown(mounted, '[data-pulls-notify-event="ciPassed"]');
    await click(must(mounted.container.querySelector('[data-pulls-notify-event="ciPassed"]'), 'box'));
    await interact(async () => publishHeldFiles('pulls-m', new Map([['pulls.yaml', 'A9']])));
    expect(mounted.container.querySelector('[data-held-decide]')?.textContent).toContain('Waiting for your OK');
    expect(mounted.container.textContent).not.toContain('confirm on the machine');
    await click(must(mounted.container.querySelector('[data-held-decide-button]'), 'Decide'));
    expect(requestOpens.take('pulls-m')).toBe('A9');
    const reads = calls.filter(call => call.route === 'GET /v1/pulls/watch').length;
    await interact(async () => publishHeldFiles('pulls-m', new Map()));
    await settleUntil(
      () => calls.filter(call => call.route === 'GET /v1/pulls/watch').length > reads,
      'a new read',
      interact,
    );
    expect(mounted.container.querySelector('[data-held-decide]')).toBeNull();
    await mounted.unmount();
  });

  it('fails loud when the read fails, with a way to try again', async () => {
    const mounted = await mount(
      screen({
        call: (async () => {
          throw new Error('daemon unreachable');
        }) as PullsClient['call'],
      }),
    );
    await shown(mounted, '[role="alert"]');
    expect(mounted.container.textContent).toContain('daemon unreachable');
    expect(mounted.container.textContent).toContain('Try again');
    await mounted.unmount();
  });
});

describe('the PRs section on a project page', () => {
  it('draws this project’s PRs with the same block, and says so when the daemon does not list it', async () => {
    const section = (project: string, client: PullsClient) => (
      <At url={`/d/workstation/projects/${project}?tab=prs`}>
        <RouterProvider>
          <ScreenHrefProvider href={href}>
            <ProjectPulls
              client={client}
              daemon="workstation"
              nowMs={NOW}
              onNavigate={() => undefined}
              project={project}
            />
          </ScreenHrefProvider>
        </RouterProvider>
      </At>
    );
    let mounted = await mount(section(PROJECT, fake(mixed)));
    await shown(mounted, '[data-pull-row]');
    expect(rows(mounted)).toEqual(['4', '2', '1', '3']);
    await mounted.unmount();
    mounted = await mount(section('99999999-9999-4999-8999-999999999999', fake(mixed)));
    await shown(mounted, '[data-pulls-empty="unknown-project"]');
    await mounted.unmount();
  });
});

describe('the PRs screen scoped to one project (the project page’s red-checks link)', () => {
  const two = (): WatchOverview =>
    overview(
      view({
        repos: [
          {
            repo: REPO,
            account: 'github-1',
            login: 'me',
            checkedAt: '2026-02-03T11:59:00Z',
            pulls: [pull(1, { mine: true, ci: 'failing' })],
          },
        ],
      }),
      view({
        project: OTHER,
        repos: [
          {
            repo: REPO,
            account: 'github-1',
            login: 'me',
            checkedAt: '2026-02-03T11:59:00Z',
            pulls: [pull(7, { mine: true })],
          },
        ],
      }),
    );
  const scoped = (project: string) => screen(fake(two), `/pulls?project=${project}`);
  const sections = (mounted: Mounted): string[] =>
    [...mounted.container.querySelectorAll('[data-pulls-section]')].map(
      el => el.getAttribute('data-pulls-section') ?? '',
    );

  it('draws only that project, says so, and "Show every project" brings the rest back', async () => {
    const mounted = await mount(scoped(PROJECT));
    await shown(mounted, '[data-pulls-scope]');
    expect(sections(mounted)).toEqual([PROJECT]);
    expect(chip(mounted, 'all').textContent).toContain('1');
    await click(must(mounted.container.querySelector('[data-pulls-scope] button'), 'show every project'));
    expect(sections(mounted).sort()).toEqual([OTHER, PROJECT].sort());
    expect(mounted.container.querySelector('[data-pulls-scope]')).toBeNull();
    await mounted.unmount();
  });

  it('shows every project, with no notice, when the address names a project this daemon does not list', async () => {
    const mounted = await mount(scoped('99999999-9999-4999-8999-999999999999'));
    await shown(mounted, '[data-pulls-section]');
    expect(sections(mounted).length).toBe(2);
    expect(mounted.container.querySelector('[data-pulls-scope]')).toBeNull();
    await mounted.unmount();
  });
});

describe('the PRs tab keeps the last good rows', () => {
  it('draws them at once when the tab is opened again, and says it could not refresh after a failed read', async () => {
    let answer: WatchOverview | Error = mixed();
    let wake: (() => void) | undefined;
    const base = fake(() => (answer instanceof Error ? mixed() : answer));
    const client: PullsClient = {
      call: (async (route: string, init?: Call['init']) => {
        if (route === 'GET /v1/pulls/watch' && answer instanceof Error) throw answer;
        return await base.call(route as never, init as never);
      }) as PullsClient['call'],
      subscribe: ((_event: unknown, handler: () => void) => {
        wake = handler;
        return () => undefined;
      }) as never,
    };
    const section = () => (
      <At url={`/d/workstation/projects/${PROJECT}?tab=prs`}>
        <RouterProvider>
          <ScreenHrefProvider href={href}>
            <ProjectPulls
              client={client}
              daemon="workstation"
              nowMs={NOW}
              onNavigate={() => undefined}
              project={PROJECT}
            />
          </ScreenHrefProvider>
        </RouterProvider>
      </At>
    );
    const first = await mount(section());
    await shown(first, '[data-pull-row]');
    await first.unmount();
    answer = new Error('daemon is offline');
    const again = await mount(section());
    expect(again.container.querySelector('[data-pull-row]')).not.toBeNull();
    await interact(() => wake?.());
    await settleUntil(() => again.container.textContent?.includes('Couldn’t refresh') === true, 'the line', interact);
    expect(again.container.querySelector('[data-pull-row]')).not.toBeNull();
    await again.unmount();
  });
});
