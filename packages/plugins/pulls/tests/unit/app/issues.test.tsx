import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { PullsClient } from '../../../app/lib/client.ts';
import { dropKept, keptKey } from '../../../app/features/compose/kept-words.ts';
import { IssuePageView } from '../../../app/features/issues/issue-page.tsx';
import { IssuesSection } from '../../../app/features/issues/issues-section.tsx';
import { ageLabel, checkedLabel, CODE_WORDS, isOld, OLD_AFTER_MS } from '../../../app/features/issues/model.ts';
import { createIssueScreen } from '../../../app/features/issues/screen.tsx';
import { ISSUES_REFRESH_MS } from '../../../app/features/issues/use-issues.ts';
import {
  type IssueDetail,
  type IssuePage,
  type IssueRepoEntry,
  type IssueSummary,
  type IssuesAnswer,
  PULLS_CODES,
} from '../../../contract/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-02-03T12:00:00Z');
const REPO = { provider: 'github', owner: 'octo-fake', name: 'demo' } as const;

const issue = (number: number, over: Partial<IssueSummary> = {}): IssueSummary => ({
  repo: REPO,
  number,
  title: `Issue number ${number}`,
  author: { login: 'someone' },
  labels: [],
  assignees: [],
  comments: 0,
  createdAt: '2026-02-01T12:00:00Z',
  updatedAt: '2026-02-03T09:00:00Z',
  url: `https://github.com/octo-fake/demo/issues/${number}`,
  ...over,
});

const read = (
  issues: IssueSummary[],
  over: Partial<Extract<IssueRepoEntry, { state: 'read' }>> = {},
): IssueRepoEntry => ({
  state: 'read',
  repo: REPO,
  issues,
  more: false,
  checkedAt: '2026-02-03T11:59:20Z',
  ...over,
});

const answerOf = (...repos: IssueRepoEntry[]): IssuesAnswer => ({ project: PROJECT, repos });

const href = (_daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/${plugin}/${screen}/${params.repo ?? params.id ?? ''}/${params.number ?? ''}`;

let open: Mounted | undefined;
afterEach(async () => {
  await open?.unmount();
  open = undefined;
  // Words kept for later belong to one test.
  dropKept(keptKey('workstation', ADDRESS));
});

const q = (selector: string): HTMLElement => must(open?.container.querySelector<HTMLElement>(selector), selector);
const all = (selector: string): HTMLElement[] => [...(open?.container.querySelectorAll<HTMLElement>(selector) ?? [])];
const click = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
};

const POSTER = 'GET /v1/pulls/:project/:repo/:number/poster';
/** A daemon that answers each call with the next scripted step (a value, or an Error to refuse with). Who a comment goes out as is
 * answered apart: every issue page asks it, and no script counts it. */
const scripted = (...steps: unknown[]) => {
  const calls: Array<{
    route: string;
    params?: Record<string, string>;
    headers?: Record<string, string>;
    body?: unknown;
    signal?: AbortSignal;
  }> = [];
  let at = 0;
  const client: PullsClient = {
    call: (async (
      route: string,
      init?: { params?: Record<string, string>; headers?: Record<string, string>; signal?: AbortSignal },
    ) => {
      if (route === POSTER) return { id: 'github-1', login: 'me-fake' };
      calls.push({ route, ...init });
      const step = steps[Math.min(at, steps.length - 1)];
      at += 1;
      if (typeof step === 'function') return await (step as () => unknown)();
      if (step instanceof Error) throw step;
      return step;
    }) as PullsClient['call'],
  };
  return { client, calls };
};

const section = (client: PullsClient, opened: string[] = []) => (
  <RouterProvider>
    <ScreenHrefProvider href={href}>
      <IssuesSection
        client={client}
        daemon="workstation"
        nowMs={NOW}
        onOpen={to => opened.push(to)}
        project={PROJECT}
      />
    </ScreenHrefProvider>
  </RouterProvider>
);

const loaded = async (answer: IssuesAnswer, opened: string[] = []) => {
  const { client, calls } = scripted(answer);
  open = await mount(section(client, opened));
  await settleUntil(() => open?.container.querySelector('[data-issues]') !== null, 'the section', interact);
  return calls;
};

describe('the Issues section', () => {
  it('lists each repository’s open issues with who, labels, comments and age, newest first as the daemon sent them', async () => {
    const calls = await loaded(
      answerOf(
        read([
          issue(2, { labels: [{ name: 'bug' }], comments: 3, title: 'The export button is broken' }),
          issue(1, { updatedAt: '2026-01-20T12:00:00Z' }),
        ]),
      ),
    );
    expect(calls[0]).toMatchObject({ route: 'GET /v1/pulls/:project/issues', params: { project: PROJECT } });
    expect(all('[data-issue-row]').map(row => row.getAttribute('data-issue-row'))).toEqual(['2', '1']);
    const first = q('[data-issue-row="2"]');
    expect(first.textContent).toContain('The export button is broken');
    expect(first.textContent).toContain('#2');
    expect(first.textContent).toContain('someone');
    expect(first.textContent).toContain('updated 3 h ago');
    expect(q('[data-issue-row="2"] [data-issue-label="bug"]').textContent).toBe('bug');
    expect(q('[data-issue-row="2"] [data-issue-comments="3"]').textContent).toContain('3');
    expect(q('[data-issue-row="1"]').textContent).toContain('updated 14 d ago');
    expect(q('[data-issues-repo="demo"] h4').textContent).toContain('2 open');
    expect(q('[data-issues-checked]').getAttribute('data-issues-checked')).toBe('fresh');
    expect(q('[data-issues-checked]').textContent).toBe('checked 40 s ago');
  });

  it('says how many repositories were left out of the list, and nothing when none were', async () => {
    await loaded({ ...answerOf(read([issue(2)])), notListed: 3 });
    expect(q('[data-issues-not-listed]').textContent).toBe('3 more repositories are not listed here.');
  });

  it('says it in the singular for one left out', async () => {
    await loaded({ ...answerOf(read([issue(2)])), notListed: 1 });
    expect(q('[data-issues-not-listed]').textContent).toBe('1 more repository is not listed here.');
  });

  it('says nothing about left-out repositories when all are listed', async () => {
    await loaded(answerOf(read([issue(2)])));
    expect(all('[data-issues-not-listed]')).toHaveLength(0);
  });

  it('a row opens the issue’s page in the app and has a second link to GitHub', async () => {
    const opened: string[] = [];
    await loaded(answerOf(read([issue(2)])), opened);
    const link = q('[data-issue-row="2"] a[href^="/d/pulls/issue/"]');
    expect(link.getAttribute('href')).toBe('/d/pulls/issue/octo-fake~demo/2');
    await click(link);
    expect(opened).toEqual(['/d/pulls/issue/octo-fake~demo/2']);
    const github = q('[data-issue-row="2"] a[href="https://github.com/octo-fake/demo/issues/2"]');
    expect(github.getAttribute('rel')).toContain('noopener');
    expect(github.textContent).toContain('Open issue #2 on GitHub');
  });

  it('an issue that already has a card says so inside its row (not a link inside a link), and offers nothing more', async () => {
    await loaded(answerOf(read([issue(2, { card: 'F12' })])));
    const chip = q('[data-issue-row="2"] [data-issue-card="F12"]');
    expect(chip.textContent).toBe('Task &F12');
    expect(chip.closest('a')?.getAttribute('href')).toBe('/d/pulls/issue/octo-fake~demo/2');
    expect(chip.querySelector('a')).toBeNull();
    expect(all('[data-issue-make-card]')).toHaveLength(0);
  });

  it('shows five at first and the rest one press away, twenty at a time', async () => {
    const many = Array.from({ length: 30 }, (_, at) => issue(at + 1));
    await loaded(answerOf(read(many)));
    expect(all('[data-issue-row]')).toHaveLength(5);
    const more = q('[data-issues-more]');
    expect(more.textContent).toBe('Show 20 more (25 hidden)');
    await click(more);
    expect(all('[data-issue-row]')).toHaveLength(25);
    expect(q('[data-issues-more]').textContent).toBe('Show 5 more');
    await click(q('[data-issues-more]'));
    expect(all('[data-issue-row]')).toHaveLength(30);
  });

  it('says so when a repository has no open issues, and when GitHub holds more than were read', async () => {
    await loaded(answerOf(read([]), read([issue(1)], { more: true, repo: { ...REPO, name: 'big' } })));
    expect(q('[data-issues-repo="demo"]').textContent).toContain('No open issues.');
    expect(q('[data-issues-repo="big"]').textContent).toContain('More open issues are on GitHub.');
  });

  it('a repository that could not be read says why in words, never "no issues"', async () => {
    await loaded(answerOf({ state: 'unread', repo: REPO, code: PULLS_CODES.noAccount }));
    const why = q('[data-issues-unread]');
    expect(why.getAttribute('data-issues-unread')).toBe(PULLS_CODES.noAccount);
    expect(why.textContent).toBe(CODE_WORDS[PULLS_CODES.noAccount]);
    expect(open?.container.textContent).not.toContain('No open issues.');
  });

  it('without a screen address the row is plain text, and an address off GitHub gets no GitHub link', async () => {
    const { client } = scripted(answerOf(read([issue(3, { url: 'https://example.com/issues/3' })])));
    open = await mount(
      <RouterProvider>
        <IssuesSection client={client} daemon="workstation" nowMs={NOW} onOpen={() => undefined} project={PROJECT} />
      </RouterProvider>,
    );
    await settleUntil(() => open?.container.querySelector('[data-issues]') !== null, 'the section', interact);
    expect(all('[data-issue-row="3"] a')).toHaveLength(0);
    expect(q('[data-issue-row="3"]').textContent).toContain('Issue number 3');
  });

  it('an old check reads grey', async () => {
    await loaded(answerOf(read([issue(1)], { checkedAt: '2026-02-03T11:40:00Z' })));
    expect(q('[data-issues-checked]').getAttribute('data-issues-checked')).toBe('old');
  });

  it('is not there while it loads, nor for a project with no GitHub repository, and says a failed first read', async () => {
    const never = scripted(() => new Promise(() => undefined));
    open = await mount(section(never.client));
    expect(all('[data-issues]')).toHaveLength(0);
    await open.unmount();
    const empty = scripted(answerOf());
    open = await mount(section(empty.client));
    await settleUntil(() => empty.calls.length > 0, 'a read', interact);
    await interact(() => undefined);
    expect(open.container.textContent).toBe('');
    await open.unmount();
    const failing = scripted(new Error('the daemon is gone'));
    open = await mount(section(failing.client));
    await settleUntil(() => open?.container.querySelector('[data-issues-failed]') !== null, 'the failure', interact);
    expect(q('[data-issues-failed]').textContent).toContain('the daemon is gone');
  });

  it('a failed refresh keeps what was read and says so', async () => {
    const { client } = scripted(answerOf(read([issue(1)])), new Error('offline'));
    const { setTimeout: real } = globalThis;
    const timers: Array<() => void> = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number) =>
      ms === ISSUES_REFRESH_MS ? (timers.push(fn), 0) : real(fn, ms)) as unknown as typeof setTimeout;
    try {
      open = await mount(section(client));
      await settleUntil(() => open?.container.querySelector('[data-issues]') !== null, 'the section', interact);
      await interact(() => timers.shift()?.());
      await settleUntil(
        () => open?.container.textContent?.includes('Could not refresh (offline)') === true,
        'the stale line',
        interact,
      );
      expect(all('[data-issue-row]')).toHaveLength(1);
    } finally {
      globalThis.setTimeout = real;
    }
  });
});

const detail = (number: number, over: Partial<IssueDetail> = {}): IssueDetail => ({
  ...issue(number),
  body: 'The **export** button does nothing.\n\n- step one\n- step two',
  ...over,
});

const pageOf = (over: Partial<IssuePage> = {}, issueOver: Partial<IssueDetail> = {}): IssuePage => ({
  kind: 'page',
  issue: detail(7, issueOver),
  comments: [
    {
      id: '1',
      author: { login: 'helper' },
      body: 'I can reproduce this.',
      createdAt: '2026-02-02T10:00:00Z',
      url: 'https://github.com/octo-fake/demo/issues/7#issuecomment-1',
    },
  ],
  truncated: false,
  ...over,
});

const ADDRESS = { project: PROJECT, owner: 'octo-fake', name: 'demo', number: 7 } as const;

const pageView = (client: PullsClient, navigated: string[] = []) => (
  <RouterProvider>
    <ScreenHrefProvider href={href}>
      <IssuePageView address={ADDRESS} client={client} daemon="workstation" onNavigate={to => navigated.push(to)} />
    </ScreenHrefProvider>
  </RouterProvider>
);

const openPage = async (steps: unknown[], navigated: string[] = []) => {
  const world = scripted(...steps);
  open = await mount(pageView(world.client, navigated));
  await settleUntil(
    () => open?.container.querySelector('[data-issue-header], [data-issue-failed], [data-issue-paused]') !== null,
    'the page',
    interact,
  );
  return world;
};

const CARD = { kind: 'card', id: 'F41', existing: false, replayed: false, holder: 'lead' };

describe('the issue page', () => {
  it('shows the title, state, labels, who and when, assignees, the description as inert prose and the comments', async () => {
    const world = await openPage([
      pageOf(
        {},
        {
          state: 'open',
          labels: [{ name: 'bug' }, { name: 'help wanted' }],
          assignees: ['amy', 'bob'],
          title: 'Export is broken',
        },
      ),
    ]);
    expect(world.calls[0]).toMatchObject({
      route: 'GET /v1/pulls/:project/:repo/issues/:number',
      params: { project: PROJECT, repo: 'octo-fake~demo', number: '7' },
    });
    expect(q('[data-issue-header]').textContent).toContain('Export is broken');
    expect(q('[data-issue-header]').textContent).toContain('#7');
    expect(q('[data-issue-state]').textContent).toBe('Open');
    expect(all('[data-issue-header] [data-issue-label]').map(label => label.textContent)).toEqual([
      'bug',
      'help wanted',
    ]);
    expect(q('[data-issue-assignees]').textContent).toBe('Assigned to amy, bob');
    const conversation = q('[data-issue-conversation]');
    expect(conversation.querySelector('[data-gh-text] strong')?.textContent).toBe('export');
    expect(conversation.querySelectorAll('li')).toHaveLength(2);
    expect(conversation.textContent).toContain('I can reproduce this.');
    expect(conversation.querySelector('script, img')).toBeNull();
  });

  it('draws a stranger’s markup as text: no tag, no image request, no script', async () => {
    await openPage([
      pageOf({}, { body: '<img src=x onerror=alert(1)> ![pic](https://evil.example/p.png) <script>alert(1)</script>' }),
    ]);
    const conversation = q('[data-issue-conversation]');
    expect(conversation.querySelector('img, script')).toBeNull();
    expect(conversation.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(conversation.querySelector('[data-gh-image]')?.textContent).toContain('image: pic');
  });

  it('an empty description says so, and the issue on GitHub is one press away', async () => {
    await openPage([pageOf({}, { body: '  ' })]);
    expect(q('[data-issue-conversation]').textContent).toContain('No description provided.');
    const link = must(
      all('[data-issue-conversation] a[href="https://github.com/octo-fake/demo/issues/7"]').find(
        anchor => anchor.textContent === 'Open on GitHub',
      ),
      'the link to GitHub',
    );
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('says how an issue was closed, and nothing about a state it was not told', async () => {
    for (const [state, words] of [
      ['closed', 'Closed'],
      ['not-planned', 'Closed as not planned'],
      ['duplicate', 'Closed as a duplicate'],
    ] as const) {
      await openPage([pageOf({}, { state })]);
      expect(q('[data-issue-state]').textContent).toBe(words);
      await open?.unmount();
    }
    await openPage([pageOf()]);
    expect(all('[data-issue-state]')).toHaveLength(0);
  });

  it('writes a comment as the account on the button, by one press, and reads the issue again', async () => {
    const world = await openPage([
      pageOf(),
      { kind: 'posted', id: '9', url: 'https://github.com/octo-fake/demo/issues/7#issuecomment-9', replayed: false },
      pageOf(),
    ]);
    expect(all('textarea')).toHaveLength(0);
    await click(q('[data-compose-open]'));
    expect(q('[data-compose] h3').textContent).toBe('Comment on this issue');
    const box = q('textarea') as HTMLTextAreaElement;
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, 'The hose is new.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const send = must(
      all('[data-compose] button').find(button => button.textContent === 'Post as @me-fake'),
      'the button that posts',
    );
    await click(send);
    await settleUntil(() => world.calls.length === 3, 'the issue read again', interact);
    expect(world.calls[1]).toMatchObject({
      route: 'POST /v1/pulls/:project/:repo/issues/:number/comment',
      params: { project: PROJECT, repo: 'octo-fake~demo', number: '7' },
      body: { body: 'The hose is new.', account: { id: 'github-1', login: 'me-fake' } },
    });
    expect(world.calls[1]?.headers?.['x-fy-request-id']).toBeDefined();
    expect(world.calls[2]?.route).toBe('GET /v1/pulls/:project/:repo/issues/:number');
    expect(q('[data-compose-posted]').textContent).toContain('Posted');
  });

  it('an answer that did not come is looked up on the issue before it can be sent again', async () => {
    const world = await openPage([pageOf(), { kind: 'unknown' }, pageOf()]);
    await click(q('[data-compose-open]'));
    const box = q('textarea') as HTMLTextAreaElement;
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, 'The hose is new.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(
      must(
        all('[data-compose] button').find(button => button.textContent === 'Post as @me-fake'),
        'the button that posts',
      ),
    );
    await settleUntil(
      () => open?.container.textContent?.includes('It is not there: post again') === true,
      'the doubt',
      interact,
    );
    expect(new Set(world.calls.slice(2).map(call => call.route))).toEqual(
      new Set(['GET /v1/pulls/:project/:repo/issues/:number']),
    );
  });

  it('shows twenty comments and the rest on a press; a truncated list says so', async () => {
    const comments = Array.from({ length: 25 }, (_, at) => ({
      id: String(at + 1),
      author: { login: 'helper' },
      body: `comment ${at + 1}`,
      createdAt: '2026-02-02T10:00:00Z',
      url: 'https://github.com/octo-fake/demo/issues/7',
    }));
    await openPage([pageOf({ comments, truncated: true })]);
    expect(all('[data-pull-entry]')).toHaveLength(21);
    expect(q('[data-issue-more]').textContent).toContain('Show 5 more (5 not shown yet)');
    expect(q('[data-issue-conversation]').textContent).toContain('Only the first 25 comments are shown here.');
    await click(q('[data-issue-more] button'));
    expect(all('[data-pull-entry]')).toHaveLength(26);
    expect(all('[data-issue-more]')).toHaveLength(0);
  });

  it('goes back to the project page', async () => {
    const navigated: string[] = [];
    await openPage([pageOf()], navigated);
    await click(must(open?.container.querySelector('button.inline-flex'), 'back'));
    expect(navigated).toEqual([`/d/workstation/projects/${PROJECT}`]);
  });

  it('refresh reads again; a failed refresh keeps the page and says so', async () => {
    const world = await openPage([pageOf(), new Error('offline')]);
    await click(
      must(
        all('button').find(button => button.textContent === 'Refresh'),
        'refresh',
      ),
    );
    await settleUntil(() => open?.container.querySelector('[data-issue-stale]') !== null, 'the stale line', interact);
    expect(q('[data-issue-stale]').textContent).toContain('offline');
    expect(world.calls).toHaveLength(2);
    expect(q('[data-issue-header]')).toBeDefined();
  });

  it('says a failed first read, and a pause with when it ends', async () => {
    await openPage([new Error('GitHub could not answer')]);
    expect(q('[data-issue-failed]').textContent).toContain('GitHub could not answer');
    await open?.unmount();
    await openPage([{ kind: 'paused', until: '2026-02-03T12:20:00Z' }]);
    expect(q('[data-issue-paused]').textContent).toContain('Nothing is read until then');
  });

  describe('Make a task', () => {
    it('one press makes the card and then shows "Task &F41", who holds it, and reads the page again', async () => {
      const world = await openPage([pageOf(), CARD, pageOf({}, { card: 'F41' })]);
      expect(q('[data-issue-card-bar]').textContent).toContain('Puts this issue on the project’s board');
      await click(q('[data-issue-make-card]'));
      await settleUntil(() => open?.container.querySelector('[data-issue-card="F41"]') !== null, 'the card', interact);
      expect(q('[data-issue-card-bar]').textContent).toContain('Task &F41');
      expect(q('[data-issue-card-bar]').textContent).toContain('Held by lead.');
      expect(all('[data-issue-make-card]')).toHaveLength(0);
      const made = world.calls[1];
      expect(made).toMatchObject({
        route: 'POST /v1/pulls/:project/:repo/issues/:number/task',
        params: { project: PROJECT, repo: 'octo-fake~demo', number: '7' },
      });
      expect(made?.headers?.['x-fy-request-id']).toMatch(/^[A-Za-z0-9-]{16,}$/u);
      // The page was read again, and an issue with a card shows it after that too.
      await settleUntil(() => world.calls.length === 3, 'the second read', interact);
      expect(q('[data-issue-card-bar]').textContent).toContain('Task &F41');
    });

    it('an issue that has a card shows it and no button', async () => {
      await openPage([pageOf({}, { card: 'F9' })]);
      expect(q('[data-issue-card-bar] [data-issue-card="F9"]').textContent).toBe('Task &F9');
      expect(q('[data-issue-card-bar]').textContent).toContain('This issue is on the board.');
      expect(all('[data-issue-make-card]')).toHaveLength(0);
    });

    it('a double press sends one request while it is out', async () => {
      let release: (value: unknown) => void = () => undefined;
      const world = await openPage([pageOf(), () => new Promise(resolve => (release = resolve)), pageOf()]);
      const button = q('[data-issue-make-card]');
      await click(button);
      await click(button);
      expect(world.calls.filter(call => call.route.startsWith('POST'))).toHaveLength(1);
      expect(button.hasAttribute('disabled')).toBe(true);
      expect(button.textContent).toContain('Making the task…');
      await interact(() => release(CARD));
      await settleUntil(() => open?.container.querySelector('[data-issue-card="F41"]') !== null, 'the card', interact);
    });

    it('a refusal shows the daemon’s own words, and a new press is a new request', async () => {
      const refused = Object.assign(new Error('No ferret of this project is running to hold the card.'), {
        code: 'pulls_no_holder',
      });
      const world = await openPage([pageOf(), refused, CARD, pageOf()]);
      await click(q('[data-issue-make-card]'));
      await settleUntil(
        () => open?.container.querySelector('[data-issue-card-failed]') !== null,
        'the refusal',
        interact,
      );
      expect(q('[data-issue-card-failed]').textContent).toBe('No ferret of this project is running to hold the card.');
      expect(q('[data-issue-make-card]').hasAttribute('disabled')).toBe(false);
      await click(q('[data-issue-make-card]'));
      await settleUntil(() => open?.container.querySelector('[data-issue-card="F41"]') !== null, 'the card', interact);
      const ids = world.calls
        .filter(call => call.route.startsWith('POST'))
        .map(call => call.headers?.['x-fy-request-id']);
      expect(ids).toHaveLength(2);
      expect(ids[0]).not.toBe(ids[1]);
    });

    it('a call that may have reached the daemon is unsure, and pressing again repeats the SAME request id', async () => {
      const lost = Object.assign(new Error('the connection dropped'), { carrier: true });
      const world = await openPage([pageOf(), lost, CARD, pageOf()]);
      await click(q('[data-issue-make-card]'));
      await settleUntil(() => open?.container.querySelector('[data-issue-card-unsure]') !== null, 'unsure', interact);
      expect(q('[data-issue-card-unsure]').textContent).toContain('it will not make two');
      await click(q('[data-issue-make-card]'));
      await settleUntil(() => open?.container.querySelector('[data-issue-card="F41"]') !== null, 'the card', interact);
      const ids = world.calls
        .filter(call => call.route.startsWith('POST'))
        .map(call => call.headers?.['x-fy-request-id']);
      expect(ids[0]).toBe(ids[1]);
    });

    it('without a random-id source the request id is still unique and long enough for the daemon', async () => {
      const real = globalThis.crypto.randomUUID;
      Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
      try {
        const world = await openPage([pageOf(), CARD, pageOf()]);
        await click(q('[data-issue-make-card]'));
        await settleUntil(
          () => open?.container.querySelector('[data-issue-card="F41"]') !== null,
          'the card',
          interact,
        );
        const id = world.calls.find(call => call.route.startsWith('POST'))?.headers?.['x-fy-request-id'] ?? '';
        expect(id).toMatch(/^r[a-z0-9]{15,39}$/u);
      } finally {
        Object.defineProperty(globalThis.crypto, 'randomUUID', { value: real, configurable: true });
      }
    });

    it('a receipt that cannot answer yet (in flight, outcome unknown) is unsure too', async () => {
      const busy = Object.assign(new Error('still running'), { code: 'in_flight' });
      await openPage([pageOf(), busy]);
      await click(q('[data-issue-make-card]'));
      await settleUntil(() => open?.container.querySelector('[data-issue-card-unsure]') !== null, 'unsure', interact);
    });

    it('a refusal with no words still says something', async () => {
      await openPage([pageOf(), { not: 'an error' }]);
      await click(q('[data-issue-make-card]'));
      await settleUntil(
        () => open?.container.querySelector('[data-issue-card-failed]') !== null,
        'the failure',
        interact,
      );
      expect(q('[data-issue-card-failed]').textContent).not.toBe('');
    });
  });
});

describe('the issue screen', () => {
  const SCREENS = [{ plugin: 'pulls', id: 'issue', path: 'pulls/:project/:repo/issues/:number', label: 'Issue' }];
  const screenOf = (params: Record<string, string>, client: PullsClient, at: string | null) => {
    window.history.pushState({}, '', at ?? '/');
    const Screen = createIssueScreen(client as never) as unknown as (props: {
      params: Record<string, string>;
    }) => ReactNode;
    return (
      <RouterProvider screens={SCREENS}>
        <ScreenHrefProvider href={href}>
          <Screen params={params} />
        </ScreenHrefProvider>
      </RouterProvider>
    );
  };
  const IN = (project: string, repo: string, number: string) =>
    `/d/workstation/pulls/${project}/${repo}/issues/${number}`;

  it('refuses an address that does not parse, and never fetches it', async () => {
    const world = scripted(pageOf());
    for (const params of [
      { project: 'nope', repo: 'octo-fake~demo', number: '7' },
      { project: PROJECT, repo: 'octo-fake~demo', number: '0' },
      { project: PROJECT, repo: 'not-a-repo', number: '7' },
      { project: PROJECT, repo: 'octo-fake~demo', number: 'x' },
    ]) {
      open = await mount(screenOf(params, world.client, IN(params.project, params.repo, params.number)));
      expect(open.container.textContent).toContain('not one Ferretry can open');
      await open.unmount();
    }
    expect(world.calls).toHaveLength(0);
  });

  it('asks for a paired daemon when it is not drawn in one', async () => {
    open = await mount(
      screenOf({ project: PROJECT, repo: 'octo-fake~demo', number: '7' }, scripted(pageOf()).client, null),
    );
    expect(open.container.textContent).toContain('Open a paired daemon to see its issues.');
  });

  it('opens the page of a good address', async () => {
    const world = scripted(pageOf());
    open = await mount(
      screenOf(
        { project: PROJECT, repo: 'octo-fake~demo', number: '7' },
        world.client,
        IN(PROJECT, 'octo-fake~demo', '7'),
      ),
    );
    await settleUntil(() => open?.container.querySelector('[data-issue-header]') !== null, 'the page', interact);
    expect(q('[data-issue-page]').getAttribute('data-issue-page')).toBe('octo-fake/demo#7');
  });
});

describe('the pure half', () => {
  it('reads an age in minutes, hours then days, and a bad instant as it is', () => {
    expect(ageLabel(NOW, '2026-02-03T11:59:50Z')).toBe('just now');
    expect(ageLabel(NOW, '2026-02-03T11:30:00Z')).toBe('30 min ago');
    expect(ageLabel(NOW, '2026-02-03T00:00:00Z')).toBe('12 h ago');
    expect(ageLabel(NOW, '2026-01-30T12:00:00Z')).toBe('4 d ago');
    expect(ageLabel(NOW, 'not a time')).toBe('not a time');
  });

  it('says how long ago a check was, in seconds first, and when it turns grey', () => {
    expect(checkedLabel(NOW, '2026-02-03T11:59:20Z')).toBe('checked 40 s ago');
    expect(checkedLabel(NOW, '2026-02-03T11:30:00Z')).toBe('checked 30 min ago');
    expect(checkedLabel(NOW, '2026-02-03T07:00:00Z')).toBe('checked 5 h ago');
    expect(checkedLabel(NOW, '2026-01-30T12:00:00Z')).toBe('checked 4 d ago');
    expect(checkedLabel(NOW, 'later')).toBe('checked later');
    expect(isOld(NOW, new Date(NOW - OLD_AFTER_MS - 1000).toISOString())).toBe(true);
    expect(isOld(NOW, new Date(NOW - 1000).toISOString())).toBe(false);
    expect(isOld(NOW, 'never')).toBe(false);
  });
});
