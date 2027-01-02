import { afterEach, describe, expect, it } from 'bun:test';
import { useLoginReads } from '../../../app/lib/use-login-reads.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { scripted } from './support/client.ts';

// Reads of the logins that overlap: every answer is given by hand, in any order.

type View = Awaited<ReturnType<typeof mount>>;
let view: View | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const start = async (holding?: { current: ReadonlySet<string> }) => {
  const answers: { readonly give: (list: unknown) => void; readonly fail: (error: Error) => void }[] = [];
  const listeners: (() => void)[] = [];
  const client = {
    ...scripted({
      'GET /v1/logins': () => new Promise((give, fail) => answers.push({ give, fail })),
    }),
    subscribe: ((_event: unknown, listener: () => void) => {
      listeners.push(listener);
      return () => undefined;
    }) as never,
  };
  let reload: () => Promise<void> = async () => undefined;
  let settled: () => void = () => undefined;
  function Page() {
    const [state, again, settle] = useLoginReads(client, holding);
    settled = settle;
    reload = again;
    if (state.kind !== 'ready') return <p>{state.kind}</p>;
    return (
      <p>
        {state.list.logins.map(each => `${each.id} ${each.usage.fiveHour.usedPercent}`).join(', ')}
        {` | ${state.list.logins.map(each => `${each.id} ${each.status.word}`).join(', ')}`}
      </p>
    );
  }
  view = await mount(<Page />);
  const container = view.container;
  return {
    shows: () => container.textContent?.split(' | ')[0],
    statuses: () => container.textContent?.split(' | ')[1],
    reload: () => interact(() => void reload()),
    changed: () =>
      interact(() => {
        for (const listener of listeners) listener();
      }),
    answer: (read: number, id: string, usedPercent: number) =>
      interact(() =>
        must(answers[read], `read ${read}`).give(
          loginList(login({ id, usage: { fiveHour: { usedPercent }, weekly: {} } })),
        ),
      ),
    fail: (read: number) => interact(() => must(answers[read], `read ${read}`).fail(new Error('gone'))),
    reads: () => answers.length,
    /** Answer a read with several logins at once (id, used percent). */
    answerAll: (read: number, ...rows: readonly (readonly [string, number])[]) =>
      interact(() =>
        must(answers[read], `read ${read}`).give(
          loginList(
            ...rows.map(([id, usedPercent]) => login({ id, usage: { fiveHour: { usedPercent }, weekly: {} } })),
          ),
        ),
      ),
    settle: () => interact(() => settled()),
    /** Answer a read with logins by (id, status word). */
    answerStatus: (read: number, ...rows: readonly (readonly [string, 'ready' | 'needs_sign_in' | 'refresh_due'])[]) =>
      interact(() =>
        must(answers[read], `read ${read}`).give(
          loginList(
            ...rows.map(([id, word]) =>
              login({
                id,
                status: {
                  ...login().status,
                  word,
                  ...(word === 'refresh_due' ? { reason: 'access_expired_refreshable' as const } : {}),
                },
              }),
            ),
          ),
        ),
      ),
  };
};

describe('a read in the background brings a login that was added or removed', () => {
  it('adds a login the page does not hold yet, and leaves the shown ones where they are', async () => {
    const page = await start();
    await page.answerAll(0, ['one', 10], ['two', 20]);
    await page.changed();
    await page.answerAll(1, ['one', 15], ['two', 25], ['three', 5]);
    expect(page.shows()).toBe('one 15, two 25, three 5');
    expect(page.reads()).toBe(2);
  });

  it('takes away a login the machine no longer has, unless its page or a box of its card is open', async () => {
    const holding = { current: new Set<string>(['two']) } as { current: ReadonlySet<string> };
    const page = await start(holding);
    await page.answerAll(0, ['one', 10], ['two', 20], ['three', 30]);
    await page.changed();
    await page.answerAll(1, ['one', 10]);
    // `three` is gone; `two` stays while it is open, keeping what it showed.
    expect(page.shows()).toBe('one 10, two 20');
    // Leaving the page is the moment the held-back change is shown.
    holding.current = new Set();
    await page.settle();
    expect(page.shows()).toBe('one 10');
  });
});

describe('a login the background added is not yet held by the page', () => {
  it('goes from "needs sign-in" to ready when the person signs in at the terminal, with no reload', async () => {
    const page = await start();
    await page.answerStatus(0, ['one', 'ready']);
    await page.changed();
    await page.answerStatus(1, ['one', 'ready'], ['new', 'needs_sign_in']);
    expect(page.statuses()).toBe('one ready, new needs_sign_in');
    await page.changed();
    await page.answerStatus(2, ['one', 'ready'], ['new', 'ready']);
    expect(page.statuses()).toBe('one ready, new ready');
  });

  it('keeps a login it holds open as it is, and the logins that were there before, still', async () => {
    const holding = { current: new Set<string>() } as { current: ReadonlySet<string> };
    const page = await start(holding);
    await page.answerStatus(0, ['one', 'ready']);
    await page.changed();
    await page.answerStatus(1, ['one', 'ready'], ['new', 'needs_sign_in']);
    holding.current = new Set(['new']);
    await page.changed();
    await page.answerStatus(2, ['one', 'needs_sign_in'], ['new', 'ready']);
    // `one` was there before: it keeps still but its numbers; `new` is open: it keeps what it shows.
    expect(page.statuses()).toBe('one ready, new needs_sign_in');
  });

  it('says "resting" and "ready" as they are now, with its number, and still moves no login that needs a person', async () => {
    const page = await start();
    await page.answerStatus(0, ['one', 'refresh_due']);
    expect(page.statuses()).toBe('one refresh_due');
    await page.changed();
    await page.answerStatus(1, ['one', 'ready']);
    expect(page.statuses()).toBe('one ready');
    await page.changed();
    await page.answerStatus(2, ['one', 'refresh_due']);
    expect(page.statuses()).toBe('one refresh_due');
    await page.changed();
    await page.answerStatus(3, ['one', 'needs_sign_in']);
    expect(page.statuses()).toBe('one refresh_due');
  });

  it('is held by the page after a whole read: later background reads take only its numbers', async () => {
    const page = await start();
    await page.answerStatus(0, ['one', 'ready']);
    await page.changed();
    await page.answerStatus(1, ['one', 'ready'], ['new', 'needs_sign_in']);
    await page.reload();
    await page.answerStatus(2, ['one', 'ready'], ['new', 'needs_sign_in']);
    await page.changed();
    await page.answerStatus(3, ['one', 'ready'], ['new', 'ready']);
    expect(page.statuses()).toBe('one ready, new needs_sign_in');
  });
});

describe('reads of the logins that overlap', () => {
  it('an older whole list that arrives late never replaces the newer one', async () => {
    const page = await start();
    await page.reload();
    await page.answer(1, 'new', 20);
    await page.answer(0, 'old', 10);
    expect(page.shows()).toBe('new 20');
  });

  it('an older read that fails late never takes the newer list away', async () => {
    const page = await start();
    await page.reload();
    await page.answer(1, 'new', 20);
    await page.fail(0);
    expect(page.shows()).toBe('new 20');
  });

  it('an older read that fails first says nothing while the newer one is on its way', async () => {
    const page = await start();
    await page.reload();
    await page.fail(0);
    expect(page.shows()).toBe('loading');
    await page.answer(1, 'new', 20);
    expect(page.shows()).toBe('new 20');
  });

  it('newer numbers outlive an older whole list, and no third read is needed for them', async () => {
    const page = await start();
    await page.changed();
    await page.answer(1, 'one', 30);
    await page.answer(0, 'one', 10);
    expect(page.shows()).toBe('one 30');
    expect(page.reads()).toBe(2);
  });

  it('older numbers never replace those of a newer whole list', async () => {
    const page = await start();
    await page.answer(0, 'one', 10);
    await page.changed();
    await page.reload();
    await page.answer(2, 'one', 40);
    await page.answer(1, 'one', 20);
    expect(page.shows()).toBe('one 40');
  });

  it('the newest read says so when it fails', async () => {
    const page = await start();
    await page.answer(0, 'one', 10);
    await page.changed();
    await page.fail(1);
    expect(page.shows()).toBe('one 10');
    await page.reload();
    await page.fail(2);
    expect(page.shows()).toBe('failed');
  });
});
