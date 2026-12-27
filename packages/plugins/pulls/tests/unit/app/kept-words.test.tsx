import { describe, expect, it } from 'bun:test';
import { ScreenHrefProvider, FerretWorkspaceActionsProvider } from '@ferretry/app';
import type { ReactNode } from 'react';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { PullAddress, PullsClient } from '../../../app/lib/client.ts';
import { ComposeDock } from '../../../app/features/compose/index.ts';
import { useCompose } from '../../../app/features/compose/context.tsx';
import { forgetKeptWords, keptKey, keptWordsOf } from '../../../app/features/compose/kept-words.ts';
import { FerretPrStrip } from '../../../app/features/ferret-pr/strip.tsx';
import { forgetPullsOf } from '../../../app/lib/forget.ts';
import { openPrKey, setOpenPull } from '../../../app/features/project-side/open-pr.ts';
import type { FerretPull } from '../../../contract/index.ts';

const ADDRESS: PullAddress = {
  project: '11111111-1111-4111-8111-111111111111',
  owner: 'octo',
  name: 'demo',
  number: 7,
};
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
    const key = keptKey('studio', ADDRESS, 'side');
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
    const other = await mount(dock(keptKey('laptop', ADDRESS, 'side')));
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
    setOpenPull('studio', 'zoe', ADDRESS, { byPress: true });
    setOpenPull('laptop', 'zoe', ADDRESS);
    const key = keptKey('studio', ADDRESS, 'side');
    const mounted = await mount(dock(key));
    await press(mounted, '[data-add-line]');
    await mounted.unmount();
    forgetPullsOf('studio');
    expect(window.localStorage.getItem(openPrKey('studio', 'zoe'))).toBeNull();
    expect(window.localStorage.getItem(openPrKey('laptop', 'zoe'))).not.toBeNull();
    const after = await mount(dock(key));
    expect(after.container.querySelector('[data-pending-count]')?.textContent).toBe('0');
    await after.unmount();
    setOpenPull('laptop', 'zoe', undefined);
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

describe('a send outlives its page', () => {
  const deferred = () => {
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<unknown>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  };
  const sender = (post: () => Promise<unknown>): PullsClient => ({
    call: (async (route: string) =>
      route.startsWith('POST') ? post() : { id: 'github-4242', login: 'octo-fake' }) as PullsClient['call'],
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
  const send = async (mounted: Mounted): Promise<void> => {
    await press(mounted, '[data-open-comment]');
    await type(must(mounted.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box'), 'my comment');
    await settleUntil(
      () =>
        [...mounted.container.querySelectorAll('button')].some(
          b => b.textContent?.startsWith('Post as') && !b.disabled,
        ),
      'the Post button',
      interact,
    );
    const post = [...mounted.container.querySelectorAll('button')].find(b => b.textContent?.startsWith('Post as'));
    await interact(() => (post as HTMLButtonElement).click());
  };

  it('send, close, GitHub says yes, open: the words are gone and cannot be posted twice', async () => {
    const key = keptKey('studio', ADDRESS, 'side');
    const answer = deferred();
    const first = await mount(
      dockWith(
        key,
        sender(() => answer.promise),
      ),
    );
    await send(first);
    await first.unmount();
    // Opened again while it is on its way: it says so and offers no second Send.
    const between = await mount(
      dockWith(
        key,
        sender(() => answer.promise),
      ),
    );
    expect(
      between.container.querySelector('[data-compose-stale], [data-compose-blocked]')?.textContent ?? '',
    ).toContain('Sending');
    await between.unmount();
    answer.resolve({ kind: 'posted', id: '1', replayed: false });
    await interact(async () => {
      await answer.promise;
    });
    expect(keptWordsOf(key)).toBeUndefined();
    const after = await mount(
      dockWith(
        key,
        sender(() => answer.promise),
      ),
    );
    expect(after.container.querySelector('[data-compose-box]')).toBeNull();
    await after.unmount();
  });

  it('send, close, GitHub says no: the words are all there, with the reason', async () => {
    const key = keptKey('studio', ADDRESS, 'page');
    const answer = deferred();
    const first = await mount(
      dockWith(
        key,
        sender(() => answer.promise),
      ),
    );
    await send(first);
    await first.unmount();
    answer.reject(Object.assign(new Error('GitHub refused: the commit is gone'), { code: 'refused' }));
    await interact(async () => {
      await answer.promise.catch(() => undefined);
    });
    const kept = keptWordsOf(key);
    expect(kept?.draft?.text).toBe('my comment');
    expect(kept?.sending).toEqual([]);
    const after = await mount(
      dockWith(
        key,
        sender(() => answer.promise),
      ),
    );
    expect(must(after.container.querySelector<HTMLTextAreaElement>('[data-compose-box]'), 'box').value).toBe(
      'my comment',
    );
    expect(after.container.querySelector('[data-send-failed]')?.textContent).toContain('the commit is gone');
    await after.unmount();
  });
});
