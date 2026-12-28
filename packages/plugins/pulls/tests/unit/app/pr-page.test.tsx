import { describe, expect, it } from 'bun:test';
import { interact, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { diffView } from '@ferretry/app/ui';
import { PullPageAnswerSchema, type PullPageAnswer } from '../../../contract/index.ts';
import type { PullsClient } from '../../../app/lib/client.ts';
import { PullPageView } from '../../../app/features/pr-page/pr-page.tsx';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const ADDRESS = { project: PROJECT, owner: 'octo', name: 'demo', number: 7 } as const;
const URL = 'https://github.com/octo/demo/pull/7';

const HOSTILE = [
  'Intro <script>alert(1)</script> <img src="https://tracker.example/pixel.png" onerror="alert(1)">',
  '',
  '![remote](https://tracker.example/p.png)',
  '',
  '[bad](javascript:alert(1)) [good](https://example.com/x)',
  '',
  '```fy-render',
  '{"type":"image","src":"https://tracker.example/q.png"}',
  '```',
  '',
  'refs &F1 :britnee %terminal:dev ^A3',
].join('\n');

const page = (over: Record<string, unknown> = {}): PullPageAnswer =>
  PullPageAnswerSchema.parse({
    kind: 'page',
    pull: {
      repo: { provider: 'github', owner: 'octo', name: 'demo' },
      number: 7,
      title: 'Add the thing',
      author: { login: 'alice' },
      state: 'open',
      draft: false,
      review: 'changes_requested',
      ci: 'failing',
      headSha: 'a'.repeat(40),
      headRef: 'feature',
      baseRef: 'main',
      createdAt: '2026-02-01T10:00:00Z',
      updatedAt: '2026-02-02T10:00:00Z',
      url: URL,
      body: HOSTILE,
      requestedReviewers: ['bob'],
      commits: 2,
      changedFiles: 3,
      additions: 10,
      deletions: 4,
    },
    comments: [
      {
        id: '1',
        author: { login: 'bob' },
        body: '<b>hi</b> [x](javascript:1)',
        createdAt: '2026-02-01T11:00:00Z',
        url: `${URL}#c1`,
      },
    ],
    reviews: [
      {
        id: '2',
        author: { login: 'carol' },
        verdict: 'approved',
        body: '',
        submittedAt: '2026-02-01T12:00:00Z',
        url: `${URL}#r2`,
      },
    ],
    checks: {
      state: 'failing',
      total: 2,
      passed: 1,
      failed: 1,
      running: 0,
      queued: 0,
      items: [
        { name: 'build', status: 'passed', url: 'https://github.com/octo/demo/runs/1' },
        { name: 'test', status: 'failed' },
      ],
    },
    truncated: false,
    fromCache: false,
    ...over,
  });

const clientOf = (answer: unknown, calls: unknown[] = []): PullsClient => ({
  call: (async (route: string, init?: unknown) => {
    calls.push({ route, init });
    if (answer instanceof Error) throw answer;
    return answer;
  }) as PullsClient['call'],
});

const view = (client: PullsClient, onNavigate: (to: string) => void = () => undefined) => (
  <RouterProvider>
    <PullPageView address={ADDRESS} client={client} daemon="workstation" onNavigate={onNavigate} />
  </RouterProvider>
);

const shown = async (mounted: Awaited<ReturnType<typeof mount>>, selector = '[data-pull-header]') =>
  await settleUntil(() => mounted.container.querySelector(selector) !== null, selector, interact);

describe('PullPageView', () => {
  it('takes the room there is for two halves of a diff, and keeps the width of a line one reads for everything else', async () => {
    const wide = async (tab: 'conversation' | 'files' | 'ci'): Promise<number> => {
      const mounted = await mount(
        <RouterProvider>
          <PullPageView
            address={ADDRESS}
            client={clientOf(page())}
            daemon="workstation"
            onNavigate={() => undefined}
            tab={tab}
          />
        </RouterProvider>,
      );
      await shown(mounted);
      const found = mounted.container.querySelectorAll('[class*="max-w-[1600px]"]').length;
      await mounted.unmount();
      return found;
    };
    diffView.forget();
    // The page and the line over it, which stay as wide as each other.
    expect(await wide('files')).toBe(2);
    expect(await wide('conversation')).toBe(0);
    expect(await wide('ci')).toBe(0);
    diffView.set({ split: false });
    expect(await wide('files'), 'Unified').toBe(0);
    diffView.forget();
  });

  it('takes the width of the tab a person pressed, not the one the page was opened with, and mounts nothing anew', async () => {
    const mounted = await mount(view(clientOf(page())));
    await shown(mounted);
    const wide = (): number => mounted.container.querySelectorAll('[class*="max-w-[1600px]"]').length;
    const press = async (label: string): Promise<void> => {
      const button = must(
        [...mounted.container.querySelectorAll<HTMLButtonElement>('[data-pull-tab]')].find(b =>
          (b.textContent ?? '').startsWith(label),
        ),
        label,
      );
      await interact(() => button.click());
    };
    diffView.forget();
    const header = must(mounted.container.querySelector('[data-pull-header]'), 'header');
    const page_ = must(mounted.container.querySelector('[data-pull-page]'), 'page');
    expect(wide(), 'opened on Conversation').toBe(0);
    await press('Files');
    expect(wide(), 'Files pressed, Split').toBe(2);
    // Nothing was mounted anew: the same header and page nodes stand, the choice of tab is the one pressed.
    expect(mounted.container.querySelector('[data-pull-header]')).toBe(header);
    expect(mounted.container.querySelector('[data-pull-page]')).toBe(page_);
    expect(mounted.container.querySelector('[data-pull-files]')).not.toBeNull();
    await press('CI');
    expect(wide(), 'back to CI').toBe(0);
    await press('Files');
    expect(wide(), 'Files again').toBe(2);
    await press('Conversation');
    expect(wide(), 'back to Conversation').toBe(0);
    diffView.set({ split: false });
    await press('Files');
    expect(wide(), 'Files pressed, Unified').toBe(0);
    diffView.forget();
    await mounted.unmount();
  });

  it('asks for the one PR by project, owner~name and number', async () => {
    const calls: unknown[] = [];
    const mounted = await mount(view(clientOf(page(), calls)));
    await shown(mounted);
    // The page also asks which account a comment would post as (E7); the one PR is read once.
    expect(calls.filter(call => (call as { route: string }).route === 'GET /v1/pulls/:project/:repo/:number')).toEqual([
      {
        route: 'GET /v1/pulls/:project/:repo/:number',
        init: {
          params: { project: PROJECT, repo: 'octo~demo', number: '7' },
          signal: expect.any(AbortSignal),
        },
      },
    ]);
    await mounted.unmount();
  });

  it('draws the header and the conversation, and a hostile body renders inert', async () => {
    const mounted = await mount(view(clientOf(page())));
    await shown(mounted);
    const root = mounted.container;
    expect(root.textContent).toContain('Add the thing');
    expect(root.querySelector('[data-pull-state="open"]')?.textContent).toBe('Open');
    expect(root.querySelector('[data-pull-review="changes_requested"]')).not.toBeNull();
    // Nothing a stranger wrote became an element: no script, no image, no iframe, no raw tag.
    for (const tag of ['script', 'img', 'iframe', 'object', 'embed', 'svg', 'style', 'form', 'input'])
      expect(root.querySelector(`[data-gh-text] ${tag}`)).toBeNull();
    // Nowhere on the page is there a picture, a frame or a script either (the only svg is our own back arrow).
    for (const tag of ['script', 'img', 'iframe', 'object', 'embed']) expect(root.querySelector(tag)).toBeNull();
    // The tags are on screen as text.
    expect(root.textContent).toContain('<script>alert(1)</script>');
    expect(root.textContent).toContain('<b>hi</b>');
    // A remote image is "image: <alt>" and a link to GitHub; its address appears nowhere in the DOM.
    expect(must(root.querySelector('[data-gh-image]'), 'the image note').textContent).toContain('image: remote');
    // No element carries a src, and no link points at the stranger's picture host.
    expect(root.querySelector('[src]')).toBeNull();
    expect([...root.querySelectorAll('a')].some(a => (a.getAttribute('href') ?? '').includes('tracker.example'))).toBe(
      false,
    );
    expect(must(root.querySelector('[data-gh-image] a'), 'its link').getAttribute('href')).toBe(URL);
    // A javascript: link is text; the good link opens outside the app, safely.
    const hrefs = [...root.querySelectorAll('[data-gh-text] a')].map(a => a.getAttribute('href'));
    expect(hrefs.some(href => (href ?? '').toLowerCase().startsWith('javascript'))).toBe(false);
    const good = must(
      [...root.querySelectorAll('[data-gh-text] a')].find(a => a.getAttribute('href') === 'https://example.com/x'),
      'the good link',
    );
    expect(good.getAttribute('rel')).toBe('noopener noreferrer');
    expect(good.getAttribute('target')).toBe('_blank');
    // The fy-render fence is plain code text.
    expect(root.querySelector('pre')?.textContent).toContain('"type":"image"');
    // Ferretry references are not linked inside GitHub text.
    expect(root.querySelector('[data-fy-reference], [data-card-reference]')).toBeNull();
    expect(
      [...root.querySelectorAll('[data-gh-text] a')].every(a => (a.getAttribute('rel') ?? '').includes('noopener')),
    ).toBe(true);
    await mounted.unmount();
  });

  it('shows a review with its verdict and an empty description plainly', async () => {
    const answer = page();
    if (answer.kind !== 'page') throw new Error('fixture');
    const mounted = await mount(view(clientOf({ ...answer, pull: { ...answer.pull, body: '' } })));
    await shown(mounted);
    expect(mounted.container.textContent).toContain('No description provided.');
    expect(mounted.container.querySelector('[data-pull-verdict="approved"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('switches to Files and CI', async () => {
    const mounted = await mount(view(clientOf(page())));
    await shown(mounted);
    const tab = (label: string) =>
      must(
        [...mounted.container.querySelectorAll<HTMLButtonElement>('[data-pull-tab]')].find(b =>
          (b.textContent ?? '').startsWith(label),
        ),
        label,
      );
    await interact(() => tab('CI').click());
    expect(mounted.container.querySelector('[data-pull-ci-summary="failing"]')?.textContent).toContain(
      '1 passed, 1 failed',
    );
    expect(mounted.container.querySelectorAll('[data-pull-check]').length).toBe(2);
    await interact(() => tab('Files').click());
    // The Files tab is the diff view now (E5) with its threads and its composer (E6, E7); their own tests read what they draw.
    expect(mounted.container.querySelector('[data-pull-files]')).not.toBeNull();
    await mounted.unmount();
  });

  it('goes back to the project page', async () => {
    const went: string[] = [];
    const mounted = await mount(view(clientOf(page()), to => went.push(to)));
    await shown(mounted);
    const back = must(
      [...mounted.container.querySelectorAll<HTMLButtonElement>('button')].find(b =>
        (b.textContent ?? '').includes('Back to project'),
      ),
      'the back button',
    );
    await interact(() => back.click());
    expect(went).toEqual([`/d/workstation/projects/${PROJECT}`]);
    await mounted.unmount();
  });

  it('says "Paused until <time>" and reads nothing else while the budget is spent', async () => {
    const mounted = await mount(view(clientOf({ kind: 'paused', until: '2026-02-03T10:00:00.000Z' })));
    await shown(mounted, '[data-pull-paused]');
    expect(mounted.container.textContent).toContain('Paused until ');
    expect(mounted.container.textContent).toContain("to stay inside GitHub's limit");
    await mounted.unmount();
  });

  it('draws a panel loader, not the thin line, while the first read is out, and it ends with the failure', async () => {
    const never = { call: (() => new Promise(() => undefined)) as PullsClient['call'] };
    const waiting = await mount(view(never));
    const loader = must(waiting.container.querySelector('[data-loading="panel"]'), 'the panel loader');
    expect(loader.textContent).toContain('Loading this pull request');
    expect(waiting.container.querySelector('[data-loading="background"]')).toBeNull();
    await waiting.unmount();
    const failed = await mount(view(clientOf(new Error('The read failed.'))));
    await shown(failed, '[data-pull-failed]');
    expect(failed.container.querySelector('[data-loading="panel"]')).toBeNull();
    await failed.unmount();
  });

  it('names why a read failed, in the daemon’s own words', async () => {
    const mounted = await mount(view(clientOf(new Error('This project is not linked to a GitHub account.'))));
    await shown(mounted, '[data-pull-failed]');
    expect(mounted.container.textContent).toContain('not linked to a GitHub account');
    await mounted.unmount();
  });

  it('says when more than a page of conversation exists', async () => {
    const mounted = await mount(view(clientOf(page({ truncated: true }))));
    await shown(mounted);
    expect(mounted.container.textContent).toContain('Read the rest on GitHub');
    await mounted.unmount();
  });
});

describe('PullPageView stays live', () => {
  /** A daemon whose page changes between reads, with the `pulls.changed` wake-up the test can fire. */
  const live = () => {
    const calls: string[] = [];
    const listeners: Array<(payload: unknown) => void> = [];
    let title = 'Add the thing';
    const client: PullsClient = {
      call: (async (route: string) => {
        calls.push(route);
        if (route !== 'GET /v1/pulls/:project/:repo/:number') throw new Error('not read in this test');
        const base = page() as Extract<PullPageAnswer, { kind: 'page' }>;
        return { ...base, pull: { ...base.pull, title } };
      }) as PullsClient['call'],
      subscribe: ((_event: unknown, listener: (payload: unknown) => void) => {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      }) as NonNullable<PullsClient['subscribe']>,
    };
    return {
      client,
      reads: () => calls.filter(route => route === 'GET /v1/pulls/:project/:repo/:number').length,
      rename: (next: string) => {
        title = next;
      },
      fire: async (payload: unknown) =>
        await interact(() => {
          for (const listener of listeners.slice()) listener(payload);
        }),
    };
  };

  it('reads again when the daemon saw THIS pull request change, and shows what it now says', async () => {
    const daemon = live();
    const mounted = await mount(view(daemon.client));
    await shown(mounted);
    expect(daemon.reads()).toBe(1);
    daemon.rename('Add the other thing');
    await daemon.fire({ project: PROJECT, repo: 'octo/demo', numbers: [7, 9] });
    await settleUntil(
      () => mounted.container.textContent?.includes('Add the other thing') === true,
      'the new title',
      interact,
    );
    expect(daemon.reads()).toBe(2);
    await mounted.unmount();
  });

  it('reads again for a change that names no repository (anything of the project may have moved)', async () => {
    const daemon = live();
    const mounted = await mount(view(daemon.client));
    await shown(mounted);
    await daemon.fire({ project: PROJECT });
    await settleUntil(() => daemon.reads() === 2, 'a second read', interact);
    await mounted.unmount();
  });

  it('ignores a change of another PR, another repository or another project', async () => {
    const daemon = live();
    const mounted = await mount(view(daemon.client));
    await shown(mounted);
    await daemon.fire({ project: PROJECT, repo: 'octo/demo', numbers: [8] });
    await daemon.fire({ project: PROJECT, repo: 'octo/other', numbers: [7] });
    await daemon.fire({ project: '22222222-2222-4222-8222-222222222222', repo: 'octo/demo', numbers: [7] });
    await daemon.fire({ project: PROJECT, repo: 'octo/demo', numbers: [] });
    expect(daemon.reads()).toBe(1);
    await mounted.unmount();
  });

  it('stops listening when the page goes away', async () => {
    const daemon = live();
    const mounted = await mount(view(daemon.client));
    await shown(mounted);
    await mounted.unmount();
    await daemon.fire({ project: PROJECT, repo: 'octo/demo', numbers: [7] });
    expect(daemon.reads()).toBe(1);
  });
});
