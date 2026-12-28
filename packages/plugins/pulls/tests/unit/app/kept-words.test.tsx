import { describe, expect, it } from 'bun:test';
import { ScreenHrefProvider, FerretWorkspaceActionsProvider } from '@ferretry/app';
import type { ReactNode } from 'react';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { PullAddress, PullsClient } from '../../../app/lib/client.ts';
import { ComposeDock } from '../../../app/features/compose/index.ts';
import { useCompose } from '../../../app/features/compose/context.tsx';
import {
  clearSent,
  dropKept,
  forgetKeptWords,
  keptKey,
  keptWordsOf,
  markFailed,
  markSending,
  markUnknown,
  setDraftWords,
  setPendingWords,
  setReviewWords,
} from '../../../app/features/compose/kept-words.ts';
import { FerretPrStrip } from '../../../app/features/ferret-pr/strip.tsx';
import { forgetPullsOf } from '../../../app/lib/forget.ts';
import { closeThing, openThing, openThings, openThingsKey } from '../../../app/features/project-side/open-things.ts';
import type { PullThing } from '../../../app/lib/thing.ts';
import type { FerretPull } from '../../../contract/index.ts';

const ADDRESS: PullAddress = {
  project: '11111111-1111-4111-8111-111111111111',
  owner: 'octo',
  name: 'demo',
  number: 7,
};
const THING: PullThing = { kind: 'pull', ...ADDRESS };
const client: PullsClient = { call: (async () => ({ id: 'github-4242', login: 'octo-fake' })) as PullsClient['call'] };

function Hands() {
  const compose = useCompose();
  return (
    <>
      <button
        data-add-line=""
        onClick={() => compose.addPending({ body: 'line words', path: 'a.ts', side: 'right', line: 3 })}
        type="button"
      >
        add
      </button>
      <button data-open-comment="" onClick={compose.openComment} type="button">
        comment
      </button>
      <span data-pending-count="">{compose.pending.length}</span>
    </>
  );
}
const dock = (key: string, children: ReactNode = <Hands />) => (
  <ComposeDock
    address={ADDRESS}
    client={client}
    headSha={'b'.repeat(40)}
    keepKey={key}
    onChanged={() => undefined}
    pullUrl="https://github.com/octo/demo/pull/7"
  >
    {children}
  </ComposeDock>
);
const type = async (box: HTMLTextAreaElement, text: string): Promise<void> => {
  await interact(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    set?.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const press = async (mounted: Mounted, selector: string): Promise<void> => {
  const button = must(mounted.container.querySelector<HTMLButtonElement>(selector), selector);
  await interact(() => button.click());
};

describe('unsent words stay when the page goes away', () => {
  it('a half comment and waiting line comments are all there when the PR is opened again, and not in another PR or computer', async () => {
    const key = keptKey('studio', ADDRESS);
    const first = await mount(dock(key));
    await press(first, '[data-add-line]');
    await press(first, '[data-add-line]');
    await press(first, '[data-open-comment]');
    await type(must(first.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box'), 'half a comment');
    await first.unmount();
    const again = await mount(dock(key));
    expect(again.container.querySelector('[data-pending-count]')?.textContent).toBe('2');
    expect(must(again.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box again').value).toBe(
      'half a comment',
    );
    await again.unmount();
    // Another computer or another PR has nothing of it.
    const other = await mount(dock(keptKey('laptop', ADDRESS)));
    expect(other.container.querySelector('[data-pending-count]')?.textContent).toBe('0');
    expect(other.container.querySelector('[data-compose-box]')).toBeNull();
    await other.unmount();
    // Unpairing takes them.
    forgetKeptWords('studio');
    const gone = await mount(dock(key));
    expect(gone.container.querySelector('[data-pending-count]')?.textContent).toBe('0');
    await gone.unmount();
  });

  it('forgetting a computer takes its open PRs (store and memory) and its unsent words, and leaves another computer alone', async () => {
    openThing('studio', 'zoe', THING);
    const id = openThing('laptop', 'zoe', THING);
    const key = keptKey('studio', ADDRESS);
    const mounted = await mount(dock(key));
    await press(mounted, '[data-add-line]');
    await mounted.unmount();
    forgetPullsOf('studio');
    expect(window.localStorage.getItem(openThingsKey('studio', 'zoe'))).toBeNull();
    expect(openThings('studio', 'zoe').things).toEqual([]);
    expect(window.localStorage.getItem(openThingsKey('laptop', 'zoe'))).not.toBeNull();
    const after = await mount(dock(key));
    expect(after.container.querySelector('[data-pending-count]')?.textContent).toBe('0');
    await after.unmount();
    closeThing('laptop', 'zoe', id);
  });
});

describe('the strip beside a workspace without the panel', () => {
  const pull: Extract<FerretPull, { outcome: 'pull' }> = {
    outcome: 'pull',
    project: ADDRESS.project,
    repo: { provider: 'github', owner: 'octo', name: 'demo' },
    branch: 'feat/x',
    number: 7,
    url: 'https://github.com/octo/demo/pull/7',
    state: 'open',
    review: 'none',
    ci: 'passing',
    headSha: 'a'.repeat(40),
    checks: { total: 1, passed: 1, failed: 0, running: 0, queued: 0 },
    failedJobs: [],
    fetchedAt: '2026-12-14T10:00:00.000Z',
  };
  it('the press stays a link (not taken) where the layout does not hold project-side', async () => {
    const mounted = await mount(
      <RouterProvider>
        <ScreenHrefProvider href={() => '/d/pulls/pull/x'}>
          <FerretWorkspaceActionsProvider
            canControl
            daemon="studio"
            ferret="zoe"
            shows={() => false}
            showPanel={() => undefined}
          >
            <FerretPrStrip daemon="studio" ferret="zoe" pull={pull} />
          </FerretWorkspaceActionsProvider>
        </ScreenHrefProvider>
      </RouterProvider>,
    );
    const link = must(mounted.container.querySelector('a'), 'the PR link');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    await interact(() => link.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    await mounted.unmount();
  });
});

describe('a send outlives its page: the end of the send x where the page is', () => {
  const deferred = () => {
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<unknown>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  };
  let posts = 0;
  const sender = (post: () => Promise<unknown>): PullsClient => ({
    call: (async (route: string) => {
      if (route.startsWith('POST')) posts += 1;
      return route.startsWith('POST') ? post() : { id: 'github-4242', login: 'octo-fake' };
    }) as PullsClient['call'],
  });
  const dockWith = (key: string, client: PullsClient) => (
    <ComposeDock
      address={ADDRESS}
      client={client}
      headSha={'b'.repeat(40)}
      keepKey={key}
      onChanged={() => undefined}
      pullUrl="https://github.com/octo/demo/pull/7"
    >
      <Hands />
    </ComposeDock>
  );
  const postButton = (mounted: Mounted): HTMLButtonElement | undefined =>
    [...mounted.container.querySelectorAll('button')].find(b => b.textContent?.startsWith('Post as'));
  const send = async (mounted: Mounted): Promise<void> => {
    await press(mounted, '[data-open-comment]');
    await type(must(mounted.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box'), 'my comment');
    await settleUntil(() => postButton(mounted)?.disabled === false, 'the Post button', interact);
    await interact(() => postButton(mounted)?.click());
  };
  const boxValue = (mounted: Mounted): string =>
    mounted.container.querySelector<HTMLTextAreaElement>('[data-compose-box]')?.value ?? '';
  const ends = {
    yes: (answer: ReturnType<typeof deferred>) => answer.resolve({ kind: 'posted', id: '1', replayed: false }),
    no: (answer: ReturnType<typeof deferred>) =>
      answer.reject(Object.assign(new Error('GitHub refused: the commit is gone'), { code: 'refused' })),
    'not sure': (answer: ReturnType<typeof deferred>) =>
      answer.reject(Object.assign(new Error('the carrier went'), { carrier: true })),
  } as const;
  const wheres = ['stays open', 'closed, opened after the answer', 'closed, opened before the answer'] as const;

  for (const end of Object.keys(ends) as (keyof typeof ends)[]) {
    for (const where of wheres) {
      it(`${end}, page ${where}`, async () => {
        const key = keptKey('studio', ADDRESS);
        posts = 0;
        dropKept(key);
        const answer = deferred();
        let view = await mount(
          dockWith(
            key,
            sender(() => answer.promise),
          ),
        );
        await send(view);
        if (where !== 'stays open') await view.unmount();
        if (where === 'closed, opened before the answer') {
          view = await mount(
            dockWith(
              key,
              sender(() => answer.promise),
            ),
          );
          // On its way: it says so, and offers no second Send.
          expect(view.container.textContent).toContain('Sending');
          expect(postButton(view)?.disabled ?? true).toBe(true);
        }
        ends[end](answer);
        await interact(async () => {
          await answer.promise.catch(() => undefined);
        });
        await settleUntil(() => keptWordsOf(key)?.sending.length !== 1, 'the answer to settle', interact);
        if (where === 'closed, opened after the answer')
          view = await mount(
            dockWith(
              key,
              sender(() => answer.promise),
            ),
          );
        const words = keptWordsOf(key);
        if (end === 'yes') {
          // Spent: nothing left to be posted a second time, whatever the page did.
          expect(words?.draft?.text ?? '').toBe('');
          expect(words?.sending ?? []).toEqual([]);
          expect(boxValue(view)).toBe('');
        } else if (end === 'no') {
          expect(words?.draft?.text).toBe('my comment');
          expect(words?.sending).toEqual([]);
          expect(boxValue(view)).toBe('my comment');
          expect(view.container.querySelector('[data-compose-failed]')?.textContent).toContain('the commit is gone');
          // ONE VOICE: the box says it inside itself, the page draws no line.
          expect(view.container.querySelector('[data-send-line]')).toBeNull();
        } else {
          expect(words?.draft?.text).toBe('my comment');
          expect(words?.sending).toEqual([]);
          expect(words?.unknown).toEqual(['comment']);
          expect(boxValue(view)).toBe('my comment');
          expect(view.container.querySelector('[data-compose-unknown]')).not.toBeNull();
          expect(view.container.querySelector('[data-send-line]')).toBeNull();
          // ONE button posts: the ordinary one is off beside the doubt; "It is not there: post again" sends once more.
          expect(postButton(view)?.disabled ?? true).toBe(true);
          const again = [...view.container.querySelectorAll('button')].find(b => b.textContent?.includes('post again'));
          if (where !== 'stays open') {
            expect(again?.disabled).toBe(false);
            const before = posts;
            await interact(() => again?.click());
            await settleUntil(() => posts === before + 1, 'one more POST', interact);
            expect(posts).toBe(before + 1);
          }
        }
        await view.unmount();
      });
    }
  }
});

describe('the doubt: inside the open box, a short line with a Look when the sheet is closed', () => {
  const key = keptKey('studio', ADDRESS);
  it('an open comment box carries the doubt inside itself, with "post again", and the page draws no line', async () => {
    setDraftWords(key, () => ({ kind: 'comment', text: 'words' }));
    markSending(key, 'comment');
    markUnknown(key, 'comment');
    const view = await mount(dock(key));
    expect(view.container.querySelector('[data-send-line]')).toBeNull();
    expect(view.container.querySelector('[data-compose-unknown="kept"]')?.textContent ?? '').toContain('post again');
    await view.unmount();
    dropKept(key);
  });
  it('a closed review sheet: the page says it in one short line with a Look', async () => {
    setReviewWords(key, () => ({ body: 'summary', event: 'COMMENT' }));
    markSending(key, 'review');
    markUnknown(key, 'review');
    const view = await mount(dock(key));
    expect(view.container.querySelector('[data-send-line="review"]')?.textContent ?? '').toContain(
      'Not sure your review was sent.',
    );
    await view.unmount();
    dropKept(key);
  });
});

describe('a doubt goes with the words it was about', () => {
  const key = keptKey('studio', ADDRESS);
  const entry = {
    key: 'k1',
    commitId: 'b'.repeat(40),
    comment: { body: 'l', path: 'a.ts', side: 'right' as const, line: 1 },
  };
  it('not sure, then Discard: no doubt left, also when opened again', () => {
    setDraftWords(key, () => ({ kind: 'comment', text: 'words' }));
    markSending(key, 'comment');
    markUnknown(key, 'comment');
    setDraftWords(key, () => undefined);
    expect(keptWordsOf(key)).toBeUndefined();
  });
  it('Discard while on its way, then not sure: no doubt', () => {
    setDraftWords(key, () => ({ kind: 'comment', text: 'words' }));
    markSending(key, 'comment');
    setDraftWords(key, () => undefined);
    markUnknown(key, 'comment');
    expect(keptWordsOf(key)).toBeUndefined();
  });
  it('a review emptied (lines removed, summary emptied) after a refusal: no reason left', () => {
    setPendingWords(key, () => [entry]);
    setReviewWords(key, () => ({ body: 'summary', event: 'COMMENT' }));
    markSending(key, 'review');
    markFailed(key, 'review', 'refused');
    setPendingWords(key, () => []);
    setReviewWords(key, () => ({ body: '', event: 'COMMENT' }));
    expect(keptWordsOf(key)).toBeUndefined();
  });
  it('an approval without words keeps its doubt', () => {
    setReviewWords(key, () => ({ body: '', event: 'APPROVE' }));
    markSending(key, 'review');
    markUnknown(key, 'review');
    expect(keptWordsOf(key)?.unknown).toEqual(['review']);
    dropKept(key);
  });
});

describe('what was sent is spent and what came after stays', () => {
  const key = keptKey('studio', ADDRESS);
  const entry = (n: number) => ({
    key: 'k' + String(n),
    commitId: 'b'.repeat(40),
    comment: { body: 'line ' + String(n), path: 'a.ts', side: 'right' as const, line: n },
  });
  it('words typed on while the comment is on its way stay, and only they', () => {
    setDraftWords(key, () => ({ kind: 'comment', text: 'first' }));
    markSending(key, 'comment');
    setDraftWords(key, draft => (draft === undefined ? draft : { ...draft, text: draft.text + ' and more' }));
    clearSent(key, 'comment');
    expect(keptWordsOf(key)?.draft?.text).toBe('and more');
    dropKept(key);
  });
  it('line comments added while the review is on its way stay; the summary is spent with the review', () => {
    setPendingWords(key, () => [entry(1), entry(2)]);
    setReviewWords(key, () => ({ body: 'summary', event: 'APPROVE' }));
    markSending(key, 'review');
    setPendingWords(key, current => [...current, entry(3)]);
    clearSent(key, 'review');
    expect(keptWordsOf(key)?.pending.map(each => each.key)).toEqual(['k3']);
    expect(keptWordsOf(key)?.review).toEqual({ body: '', event: 'COMMENT' });
    dropKept(key);
  });
  it('the review summary and the verdict outlive the sheet, and unpairing takes them all', () => {
    setPendingWords(key, () => [entry(1)]);
    setReviewWords(key, () => ({ body: 'summary typed', event: 'REQUEST_CHANGES' }));
    setDraftWords(key, () => ({ kind: 'comment', text: 'half' }));
    expect(keptWordsOf(key)?.review).toEqual({ body: 'summary typed', event: 'REQUEST_CHANGES' });
    forgetKeptWords('studio');
    expect(keptWordsOf(key)).toBeUndefined();
  });
});
