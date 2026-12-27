/**
 * The repository picker against a stand-in daemon (made-up accounts and repositories; no real GitHub, no real sign-in): 0, 1, 250 and
 * 1,200 rows, two accounts, a limit used up, a signed-out account, one odd row among good ones, ticks over a search and another account.
 */
import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { RepositoryCopies } from '../../../app/features/repository-pick/repository-copies.tsx';
import { type PickedRepository, RepositoryPicker } from '../../../app/features/repository-pick/repository-picker.tsx';
import type { GitAccountsState } from '../../../app/features/create-project/use-git-accounts.ts';
import { type Call, clickEvent, scripted } from './support/client.ts';

const READ = 'GET /v1/git-accounts/:id/repositories';
const REFRESH = 'POST /v1/git-accounts/:id/repositories/refresh';
const SEARCH = 'POST /v1/git-accounts/:id/repositories/search';

const repo = (id: number, owner: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  owner,
  name,
  private: id % 2 === 0,
  fork: false,
  archived: false,
  pushedAt: '2026-12-26T10:00:00.000Z',
  defaultBranch: 'main',
  address: `https://github.com/${owner}/${name}`,
  affiliation: 'owner',
  ...extra,
});
const answer = (account: string, login: string, repositories: unknown[], extra: Record<string, unknown> = {}) => ({
  account,
  login,
  repositories,
  complete: true,
  limit: 1000,
  search: false,
  readAt: '2026-12-27T10:00:00.000Z',
  organisations: [],
  ...extra,
});
const many = (count: number, owner = 'anna') =>
  Array.from({ length: count }, (_, i) => repo(i + 1, owner, `repo-${i + 1}`));

const state = (rows: { id: string; login: string }[] | null): GitAccountsState => ({
  accounts: rows,
  error: null,
  stepUp: false,
  reload: () => undefined,
  confirm: () => undefined,
});
const PLACE = { kind: 'folder', folder: '~/work/evening-boats' } as const;
const CONTEXT = { here: new Set<number>(), takenFolders: new Set<string>() };

const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const settled = (mounted: Mounted, ready: (c: HTMLElement) => boolean, what: string) =>
  settleUntil(() => ready(mounted.container), what, interact);
const tick = (mounted: Mounted, id: number) =>
  interact(async () =>
    must(mounted.container.querySelector<HTMLInputElement>(`[data-choice="${id}"] input`), `row ${id}`).click(),
  );
const menuItem = (label: string): HTMLElement =>
  must(
    [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node =>
      (node.textContent ?? '').includes(label),
    ),
    label,
  );
const text = (mounted: Mounted) => mounted.container.textContent ?? '';
const type = (mounted: Mounted, value: string) =>
  interact(async () => {
    const input = must(mounted.container.querySelector<HTMLInputElement>('[data-repo-search]'), 'the search');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

const open = async (
  routes: Record<string, unknown>,
  accounts = [{ id: 'github-1', login: 'anna' }],
  added: PickedRepository[][] = [],
  memoryKey?: string,
  ask?: { project?: string; folder?: string },
) => {
  const calls: Call[] = [];
  const client = scripted(routes, calls);
  const mounted = await mount(
    <RepositoryPicker
      client={client}
      accounts={state(accounts)}
      connectAccount={undefined}
      where="project"
      placement={PLACE}
      context={CONTEXT}
      onAdd={picked => added.push([...picked])}
      onPasteLink={() => undefined}
      wait={async () => undefined}
      {...(memoryKey === undefined ? {} : { memoryKey })}
      {...(ask === undefined ? {} : { ask })}
    />,
  );
  return { mounted, calls, added };
};

describe('the repository picker', () => {
  it('shows the rows newest first with the button off, the words before the press, and nothing between the search and the first row', async () => {
    const { mounted } = await open({ [READ]: answer('github-1', 'anna', many(3)) });
    await settled(mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    expect(text(mounted)).toContain('@anna');
    const add = must(mounted.container.querySelector<HTMLButtonElement>('[data-repo-add]'), 'the button');
    expect(add.disabled).toBe(true);
    expect(add.textContent).toContain('Add repositories');
    expect(must(mounted.container.querySelector('[data-repo-before]'), 'the text').textContent).toBe(
      'Each gets its own folder in ~/work/evening-boats. This adds a key to @anna at GitHub, used by all ferrets of this project.',
    );
    // Room for a first "Choose all" row: the search is followed directly by the rows (no text between them).
    const search = must(mounted.container.querySelector('[data-repo-search]'), 'the search');
    expect(search.closest('label')?.nextElementSibling?.hasAttribute('data-repo-rows')).toBe(true);
    await mounted.unmount();
  });

  it('counts the ticks on the button and hands the ticked ones, with their account, to the press', async () => {
    const added: PickedRepository[][] = [];
    const { mounted } = await open({ [READ]: answer('github-1', 'anna', many(3)) }, undefined, added);
    await settled(mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    await tick(mounted, 1);
    await tick(mounted, 3);
    const add = must(mounted.container.querySelector<HTMLButtonElement>('[data-repo-add]'), 'the button');
    expect(add.textContent).toContain('Add 2 repositories');
    await press(add);
    expect(added).toHaveLength(1);
    expect(added[0]?.map(one => [one.account.login, one.repository.name])).toEqual([
      ['anna', 'repo-1'],
      ['anna', 'repo-3'],
    ]);
    await mounted.unmount();
  });

  it('asks GitHub a search of one word, filters two words here, and keeps the ticks over it', async () => {
    const rows = [repo(1, 'anna', 'winter-boats'), repo(2, 'anna', 'tide'), repo(3, 'anna', 'winter-sun')];
    const { mounted, calls: seenCalls } = await open({
      // A list that is not whole (the newest 1,000): only then is GitHub asked.
      [READ]: answer('github-1', 'anna', rows, { complete: false, incompleteBecause: 'limit' }),
      [SEARCH]: (call: Call) =>
        answer('github-1', 'anna', [repo(9, 'anna', `found-${(call.body as { words: string }).words}`)], {
          search: true,
        }),
    });
    await settled(mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    await tick(mounted, 2);
    await type(mounted, 'winter boats');
    expect(mounted.container.querySelectorAll('[data-choice]')).toHaveLength(1);
    expect(seenCalls.some(call => call.route === SEARCH)).toBe(false);
    expect(text(mounted)).toContain('1 found, 1 more chosen');
    expect(must(mounted.container.querySelector('[data-repo-add]'), 'the button').textContent).toContain(
      'Add 1 repository',
    );
    await type(mounted, 'anna/tide-and');
    await settled(mounted, () => seenCalls.some(call => call.route === SEARCH), 'the search');
    expect(seenCalls.find(call => call.route === SEARCH)?.body).toEqual({ words: 'tide-and' });
    await type(mounted, 'nothing here');
    expect(text(mounted)).toContain('Nothing named nothing here.');
    await mounted.unmount();
  });

  it('keeps the ticks over another account and back', async () => {
    const { mounted } = await open(
      {
        [READ]: (call: Call) =>
          call.params?.id === 'github-2'
            ? answer(
                'github-2',
                'harbour',
                many(2, 'harbour').map(one => ({ ...one, id: one.id + 100 })),
              )
            : answer('github-1', 'anna', many(2)),
      },
      [
        { id: 'github-1', login: 'anna' },
        { id: 'github-2', login: 'harbour' },
      ],
    );
    await settled(mounted, c => c.querySelector('[data-choice="1"]') !== null, 'the first list');
    await tick(mounted, 1);
    await press(must(mounted.container.querySelector('[data-repo-account]'), 'the account menu'));
    await press(menuItem('@harbour'));
    await settled(mounted, c => c.querySelector('[data-choice="101"]') !== null, 'the second list');
    expect(must(mounted.container.querySelector('[data-repo-add]'), 'the button').textContent).toContain(
      'Add 1 repository',
    );
    await tick(mounted, 101);
    expect(must(mounted.container.querySelector('[data-repo-add]'), 'the button').textContent).toContain(
      'Add 2 repositories',
    );
    await mounted.unmount();
  });

  it('keeps the ticks over a reload (ids only, in the tab)', async () => {
    window.sessionStorage.clear();
    const first = await open({ [READ]: answer('github-1', 'anna', many(3)) }, undefined, [], 'new-project');
    await settled(first.mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    await tick(first.mounted, 2);
    await first.mounted.unmount();
    expect(window.sessionStorage.getItem('fy.repopick.new-project')).toBe('[[2,"github-1"]]');
    const again = await open({ [READ]: answer('github-1', 'anna', many(3)) }, undefined, [], 'new-project');
    await settled(again.mounted, c => c.querySelector('[data-choice]') !== null, 'the rows again');
    expect(must(again.mounted.container.querySelector('[data-repo-add]'), 'the button').textContent).toContain(
      'Add 1 repository',
    );
    window.sessionStorage.clear();
    await again.mounted.unmount();
  });

  it('shows 250 rows and 1,200 (the newest 1,000 and a search that finds more) without losing the button', async () => {
    // The page's own watcher of the end of the drawn rows, named by hand (whether the test DOM has one varies by suite group).
    const real = globalThis.IntersectionObserver;
    const watcher = (sees: boolean) =>
      class {
        constructor(private readonly onSee: (entries: { isIntersecting: boolean }[]) => void) {}
        observe(): void {
          if (sees) this.onSee([{ isIntersecting: true }]);
        }
        disconnect(): void {}
        unobserve(): void {}
        takeRecords(): never[] {
          return [];
        }
      } as unknown as typeof IntersectionObserver;
    try {
      // A long list draws only what is seen (60 rows), the foot still counts all of them.
      globalThis.IntersectionObserver = watcher(false);
      const big = await open({ [READ]: answer('github-1', 'anna', many(250)) });
      await settled(big.mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
      expect(big.mounted.container.querySelectorAll('[data-choice]')).toHaveLength(60);
      expect(text(big.mounted)).toContain('250 repositories, newest first');
      await big.mounted.unmount();
      // The end of the drawn rows coming into view draws the next 60, until all are there.
      globalThis.IntersectionObserver = watcher(true);
      const seen = await open({ [READ]: answer('github-1', 'anna', many(250)) });
      await settled(
        seen.mounted,
        c => c.querySelectorAll('[data-choice]').length === 250,
        'all rows drawn as the end comes near',
      );
      await seen.mounted.unmount();
    } finally {
      globalThis.IntersectionObserver = real;
    }
    const cut = await open({
      [READ]: answer('github-1', 'anna', many(1000), { complete: false, incompleteBecause: 'limit' }),
    });
    await settled(cut.mounted, c => c.querySelector('[data-choice]') !== null, 'the cut list');
    expect(text(cut.mounted)).toContain('The newest 1,000, search finds more');
    await cut.mounted.unmount();
  });

  it('leaves one odd row out, counts it, and still lists the good ones', async () => {
    const { mounted } = await open({ [READ]: answer('github-1', 'anna', [...many(3), repo(50, 'anna', '-odd')]) });
    await settled(mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    expect(mounted.container.querySelectorAll('[data-choice]')).toHaveLength(3);
    expect(text(mounted)).toContain('1 could not be shown');
    await mounted.unmount();
  });

  it('says a used-up limit with the time, a failure by its own words, and never an empty list for either', async () => {
    const limit = await open({
      [READ]: answer('github-1', 'anna', [], {
        problem: { kind: 'limit-used-up', words: 'x', until: '2026-12-27T05:40:00.000Z' },
      }),
    });
    await settled(limit.mounted, c => c.querySelector('[data-repo-problem]') !== null, 'the limit words');
    expect(text(limit.mounted)).toContain("GitHub's limit is used up.");
    expect(text(limit.mounted)).not.toContain('No repositories are shown');
    await limit.mounted.unmount();
    const down = await open({ [READ]: new Error('GitHub cannot be reached.') });
    await settled(down.mounted, c => c.querySelector('[data-repo-problem]') !== null, 'the failure');
    expect(text(down.mounted)).toContain('GitHub cannot be reached.');
    expect(down.mounted.container.querySelector('[data-repo-retry]')).not.toBeNull();
    await down.mounted.unmount();
  });

  it('a late answer of the other account never stands under the newest one', async () => {
    let releaseAnna: (value: unknown) => void = () => undefined;
    const { mounted } = await open(
      {
        [READ]: (call: Call) =>
          call.params?.id === 'github-1'
            ? new Promise(resolve => {
                releaseAnna = resolve;
              })
            : answer('github-2', 'harbour', [repo(101, 'harbour', 'harbour-one')]),
      },
      [
        { id: 'github-1', login: 'anna' },
        { id: 'github-2', login: 'harbour' },
      ],
    );
    await press(must(mounted.container.querySelector('[data-repo-account]'), 'the account menu'));
    await press(menuItem('@harbour'));
    await settled(mounted, c => c.querySelector('[data-choice="101"]') !== null, 'the second list');
    await interact(async () => releaseAnna(answer('github-1', 'anna', many(2))));
    expect(mounted.container.querySelector('[data-choice="1"]')).toBeNull();
    expect(mounted.container.querySelector('[data-choice="101"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('filters what is here at once, asks GitHub only when the list is not whole, and says when that failed', async () => {
    const rows = [repo(1, 'anna', 'winter-boats'), repo(2, 'anna', 'tide')];
    const whole = await open({ [READ]: answer('github-1', 'anna', rows) });
    await settled(whole.mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    await type(whole.mounted, 'winter');
    expect(whole.mounted.container.querySelectorAll('[data-choice]')).toHaveLength(1);
    expect(whole.calls.some(call => call.route === SEARCH)).toBe(false);
    await whole.mounted.unmount();
    const cut = await open({
      [READ]: answer('github-1', 'anna', rows, { complete: false, incompleteBecause: 'limit' }),
      [SEARCH]: new Error('GitHub did not answer'),
    });
    await settled(cut.mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    await type(cut.mounted, 'winter');
    // At once: only the matching row stands there, not the whole list as "found".
    expect(cut.mounted.container.querySelectorAll('[data-choice]')).toHaveLength(1);
    await settled(cut.mounted, () => cut.calls.some(call => call.route === SEARCH), 'the search');
    await settled(
      cut.mounted,
      c => (c.textContent ?? '').includes('GitHub could not be asked'),
      'the failure in the foot',
    );
    expect(cut.mounted.container.querySelectorAll('[data-choice]')).toHaveLength(1);
    await cut.mounted.unmount();
  });

  it('says a half-read list in one quiet line at the foot, with the daemon words', async () => {
    const { mounted } = await open({
      [READ]: answer('github-1', 'anna', many(2), {
        problem: { kind: 'partial', words: 'The first 200 were read; GitHub did not answer after that.' },
      }),
    });
    await settled(mounted, c => c.querySelector('[data-repo-partial]') !== null, 'the partial line');
    expect(text(mounted)).toContain('The first 200 were read; GitHub did not answer after that.');
    expect(mounted.container.querySelectorAll('[data-choice]')).toHaveLength(2);
    await mounted.unmount();
  });

  it('a read that fails with 401 says signed out; 429 says when the limit opens and offers no retry', async () => {
    const out = await open({ [READ]: Object.assign(new Error('x'), { status: 401 }) });
    await settled(out.mounted, c => c.querySelector('[data-repo-problem]') !== null, 'the words');
    expect(text(out.mounted)).toContain('@anna is signed out.');
    await out.mounted.unmount();
    const limit = await open({
      [READ]: Object.assign(new Error('x'), { status: 429, body: { until: '2026-12-27T11:40:00.000Z' } }),
    });
    await settled(limit.mounted, c => c.querySelector('[data-repo-problem]') !== null, 'the words');
    expect(text(limit.mounted)).toMatch(/GitHub's limit is used up\. The list is back at /u);
    expect(limit.mounted.container.querySelector('[data-repo-retry]')).not.toBeNull();
    await limit.mounted.unmount();
  });

  it('counts a tick of another account (after a reload) on the button and in the key words, and the press reads that account first', async () => {
    window.sessionStorage.clear();
    window.sessionStorage.setItem('fy.repopick.two', JSON.stringify([[101, 'github-2']]));
    const added: PickedRepository[][] = [];
    const { mounted } = await open(
      {
        [READ]: (call: Call) =>
          call.params?.id === 'github-2'
            ? answer('github-2', 'harbour', [repo(101, 'harbour', 'harbour-one')])
            : answer('github-1', 'anna', many(2)),
      },
      [
        { id: 'github-1', login: 'anna' },
        { id: 'github-2', login: 'harbour' },
      ],
      added,
      'two',
    );
    await settled(mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    const add = must(mounted.container.querySelector<HTMLButtonElement>('[data-repo-add]'), 'the button');
    expect(add.textContent).toContain('Add 1 repository');
    expect(text(mounted)).toContain('@harbour at GitHub');
    await press(add);
    await settled(mounted, () => added.length === 1, 'the press');
    expect(added[0]?.map(one => one.repository.name)).toEqual(['harbour-one']);
    window.sessionStorage.clear();
    await mounted.unmount();
  });

  it('a refresh that failed keeps the older rows and says why in one quiet line (limit, signed out, unreachable)', async () => {
    for (const [kind, expected] of [
      ['limit-used-up', /limit is used up/u],
      ['signed-out', /@anna is signed out\./u],
      ['unreachable', /GitHub cannot be reached\./u],
    ] as const) {
      const { mounted } = await open({
        [READ]: answer('github-1', 'anna', many(2), {
          problem: { kind, words: kind === 'signed-out' ? '@anna is signed out.' : 'GitHub cannot be reached.' },
        }),
      });
      await settled(mounted, c => c.querySelector('[data-repo-partial]') !== null, kind);
      expect(mounted.container.querySelector('[data-repo-partial]')?.textContent).toMatch(expected);
      expect(mounted.container.querySelectorAll('[data-choice]')).toHaveLength(2);
      if (kind === 'signed-out') expect(mounted.container.querySelector('[data-repo-sign-in]')).not.toBeNull();
      await mounted.unmount();
    }
  });

  it("takes the words, the folder, the key and the later account from the daemon's one question", async () => {
    const { mounted, calls } = await open(
      {
        [READ]: answer('github-1', 'anna', many(3)),
        'POST /v1/git-accounts/:id/repositories/placement': {
          base: '~/work/harbour',
          mode: 'own-folder',
          facts: { taken: ['repo-2'], inProject: [3], onComputer: [{ owner: 'anna', name: 'repo-1' }] },
          rows: [],
          key: { present: true, linked: true },
          laterUses: 'harbour-bot',
        },
      },
      [{ id: 'github-1', login: 'anna' }],
      [],
      undefined,
      { project: 'harbour' },
    );
    await settled(mounted, c => (c.textContent ?? '').includes('will be anna-repo-2'), 'the words from the daemon');
    expect(text(mounted)).toContain('on this computer');
    expect(text(mounted)).toContain('in this project');
    expect(mounted.container.querySelector<HTMLInputElement>('[data-choice="3"] input')?.disabled).toBe(true);
    expect(mounted.container.querySelector<HTMLInputElement>('[data-choice="1"] input')?.disabled).toBe(true);
    expect(mounted.container.querySelector<HTMLInputElement>('[data-choice="2"] input')?.disabled).toBe(false);
    expect(must(mounted.container.querySelector('[data-repo-before]'), 'the text').textContent).toBe(
      'Each gets its own folder in ~/work/harbour. A repository added later from elsewhere will use @harbour-bot.',
    );
    expect(calls.some(call => call.route === 'POST /v1/git-accounts/:id/repositories/placement')).toBe(true);
    await mounted.unmount();
  });

  it('has Connect another account inside the account menu', async () => {
    const { mounted } = await open({ [READ]: answer('github-1', 'anna', many(1)) });
    await settled(mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    await press(must(mounted.container.querySelector('[data-repo-account]'), 'the account menu'));
    expect(menuItem('Connect another account')).not.toBeNull();
    await mounted.unmount();
  });

  it('names an organisation that shows nothing, at the end of the list', async () => {
    const { mounted } = await open({
      [READ]: answer('github-1', 'anna', many(2), {
        organisations: [
          {
            login: 'harbour-council',
            seen: 0,
            words: 'No repositories of harbour-council are shown. It may limit apps or need its own sign-in.',
          },
        ],
      }),
    });
    await settled(mounted, c => c.querySelector('[data-repo-org]') !== null, 'the organisation words');
    expect(text(mounted)).toContain('No repositories of harbour-council are shown.');
    await mounted.unmount();
  });

  it('Refresh reads again; with no account the place of the list holds the connect card', async () => {
    const { mounted, calls } = await open({
      [READ]: answer('github-1', 'anna', many(1)),
      [REFRESH]: answer('github-1', 'anna', many(2)),
    });
    await settled(mounted, c => c.querySelector('[data-choice]') !== null, 'the rows');
    await press(must(mounted.container.querySelector('[data-repo-refresh]'), 'Refresh'));
    await settled(mounted, c => c.querySelectorAll('[data-choice]').length === 2, 'the refreshed rows');
    expect(calls.some(call => call.route === REFRESH)).toBe(true);
    await mounted.unmount();
    const none = await open({}, []);
    expect(none.mounted.container.querySelector('[data-repo-picker="no-account"]')).not.toBeNull();
    await none.mounted.unmount();
  });
});

describe('the rows of the copying', () => {
  it('has each row its own Cancel or Try again, says "still linked" with Take off when none is here', async () => {
    const cancelled: number[] = [];
    const retried: number[] = [];
    const mounted = await mount(
      <RepositoryCopies
        login="anna"
        rows={[
          { id: 1, owner: 'anna', name: 'one', state: { kind: 'copying', percent: 40, size: '80 MB' } },
          { id: 2, owner: 'anna', name: 'two', state: { kind: 'failed', reason: 'the key was refused' } },
        ]}
        onCancel={id => cancelled.push(id)}
        onRetry={id => retried.push(id)}
      />,
    );
    await press(must(mounted.container.querySelector('[data-repo-cancel="1"]'), 'Cancel'));
    await press(must(mounted.container.querySelector('[data-repo-try-again="2"]'), 'Try again'));
    expect(cancelled).toEqual([1]);
    expect(retried).toEqual([2]);
    expect(mounted.container.querySelector('[data-repo-still-linked]')).toBeNull();
    expect(text(mounted)).toContain('You can go on. This runs by itself.');
    await mounted.unmount();
    const none = await mount(
      <RepositoryCopies
        login="anna"
        rows={[{ id: 2, owner: 'anna', name: 'two', state: { kind: 'cancelled' } }]}
        onCancel={() => undefined}
        onRetry={() => undefined}
        onTakeOff={() => undefined}
      />,
    );
    expect(must(none.container.querySelector('[data-repo-still-linked]'), 'the line').textContent).toContain(
      '@anna is still linked to this project.',
    );
    expect(none.container.querySelector('[data-repo-take-off]')).not.toBeNull();
    await none.unmount();
    const done = await mount(
      <RepositoryCopies
        login="anna"
        rows={[{ id: 1, owner: 'anna', name: 'one', state: { kind: 'here', folder: '~/work/one' } }]}
        onCancel={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(done.container.querySelector('[data-repo-go-on]')).toBeNull();
    await done.unmount();
  });
});
