import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { RowSlotProvider } from '../../../../app/chat/row-slots.tsx';
import { LazyForkDialog } from '../../../../app/fork/fork-control.ts';
import { MessageMenu } from '../../../../app/fork/message-menu.tsx';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { withClient } from '../../../support/app/client.tsx';

ensureDom();

const MESSAGES = 'GET /v1/ferrets/:ferretId/messages';
const page = {
  v: 1,
  ferret: 'f1',
  identity: '0123456789abcdef',
  messages: [
    { point: '10.0', role: 'user', text: 'first question', selectionBinding: 's2.one' },
    { point: '20.0', role: 'assistant', text: 'first answer', selectionBinding: 's2.a1' },
    { point: '30.0', role: 'user', text: 'second question', selectionBinding: 's2.two' },
  ],
  nextCursor: null,
  previousCursor: null,
};

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const inChat = (offsets: readonly number[], text = 'first question') => (
  <RowSlotProvider daemon="d1" ferret="f1">
    <article>
      <MessageMenu offsets={offsets} text={text} sourceIdentity="0123456789abcdef" />
    </article>
  </RowSlotProvider>
);
const trigger = (view: Mounted): HTMLButtonElement =>
  must(view.container.querySelector<HTMLButtonElement>('[data-message-more]'), 'the ⋯ button');
const menuKeys = (view: Mounted): string[] =>
  [...view.container.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(item => item.dataset.menuKey ?? '');
const choose = async (view: Mounted, key: string): Promise<void> => {
  await interact(() => trigger(view).click());
  const item = must(view.container.querySelector<HTMLElement>(`[data-menu-key="${key}"]`), `the ${key} entry`);
  await interact(() => item.click());
};
/**
 * Fork from here…, and then what it opens. The form is a piece of its own that is loaded when it is first asked for, so how many turns that takes is
 * the computer's: the wait is for the thing itself (the form on its message, or the line that says why there is none).
 */
const fork = async (view: Mounted, shown = '[data-fork-picker] input:checked'): Promise<void> => {
  await choose(view, 'fork');
  await settleUntil(
    () => view.container.querySelector(shown) !== null,
    `${shown} after Fork from here…`,
    callback => interact(callback),
  );
};

describe('the ⋯ menu on a message', () => {
  test('draws nothing outside a chat that says which ferret it is', async () => {
    const view = await mount(withClient(fakeClient({}), <MessageMenu offsets={[10]} text="hi" />));
    mounted.push(view);
    expect(view.container.querySelector('[data-message-more]')).toBeNull();
  });

  test('is ONE ⋯ button, not a Fork button, and holds Fork from here… and Copy message', async () => {
    const view = await mount(withClient(fakeClient({}), inChat([10])));
    mounted.push(view);
    const button = trigger(view);
    expect(button.getAttribute('aria-label')).toBe('Message actions');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(view.container.querySelectorAll('button')).toHaveLength(1);
    expect(view.container.querySelector('[data-fork-from-here]')).toBeNull();
    expect(view.container.querySelector('[role="menu"]')).toBeNull();

    await interact(() => button.click());

    expect(menuKeys(view)).toEqual(['fork', 'copy']);
    const labels = [...view.container.querySelectorAll('[role="menuitem"]')].map(item => item.textContent);
    expect(labels.join('|')).toContain('Fork from here…');
    expect(labels.join('|')).toContain('Copy message');
  });

  test('a right-click on the message opens the same menu, where the pointer is', async () => {
    const view = await mount(withClient(fakeClient({}), inChat([10])));
    mounted.push(view);
    const article = must(view.container.querySelector('article'), 'the message');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 });
    await interact(() => {
      article.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(menuKeys(view)).toEqual(['fork', 'copy']);
  });

  test('Copy message writes the words that were sent', async () => {
    const written: string[] = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    const view = await mount(withClient(fakeClient({}), inChat([10], 'ship the small change')));
    mounted.push(view);
    await choose(view, 'copy');
    await settle();
    expect(written).toEqual(['ship the small change']);
  });

  test('opens the form on THAT message rather than the latest', async () => {
    const client = fakeClient({ [MESSAGES]: () => page });
    const view = await mount(withClient(client, inChat([10])));
    mounted.push(view);
    expect(client.calls).toEqual([]);

    await fork(view);

    const picked = must(
      view.container.querySelector('[data-fork-picker] input:checked'),
      'the picked message',
    ) as HTMLInputElement;
    expect(picked.value).toBe('10.0');
  });

  const message = (offset: number, role: string, text: string) => ({
    point: `${String(offset)}.0`,
    role,
    text,
    selectionBinding: `s2.${String(offset)}`,
  });
  const clickFork = async (client: ReturnType<typeof fakeClient>, offsets: readonly number[], shown?: string) => {
    const view = await mount(withClient(client, inChat(offsets)));
    mounted.push(view);
    await fork(view, shown);
    return view;
  };

  test('forks the row that was clicked when another row says the very same words', async () => {
    const client = fakeClient({
      [MESSAGES]: () => ({
        ...page,
        messages: [message(10, 'user', 'continue'), message(20, 'assistant', 'done'), message(30, 'user', 'continue')],
      }),
    });

    const view = await clickFork(client, [10]);

    const picked = must(
      view.container.querySelector('[data-fork-picker] input:checked'),
      'the picked',
    ) as HTMLInputElement;
    expect(picked.value).toBe('10.0');
  });

  test('finds a row older than the newest page by reading back to it', async () => {
    const client = fakeClient({
      [MESSAGES]: call =>
        call.query.through === 'c2.back'
          ? {
              ...page,
              messages: [message(5, 'user', 'the very first thing')],
              nextCursor: 'c2.n',
              previousCursor: null,
            }
          : { ...page, messages: [message(30, 'user', 'a later thing')], nextCursor: null, previousCursor: 'c2.back' },
    });

    const view = await clickFork(client, [5]);

    const picked = must(
      view.container.querySelector('[data-fork-picker] input:checked'),
      'the picked',
    ) as HTMLInputElement;
    expect(picked.value).toBe('5.0');
    expect(view.container.textContent).not.toContain('Older messages are not listed');
  });

  test("says so, and forks nothing, when the clicked row is not among the conversation's messages", async () => {
    const client = fakeClient({ [MESSAGES]: () => page });

    const view = await clickFork(client, [999], '[role="alert"]');

    expect(view.container.querySelector('[data-fork-picker]')).toBeNull();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('could not be found');
  });
});

const pressEscape = async (): Promise<void> => {
  await interact(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
  });
  await settle();
};

describe('the fork dialog a message opens', () => {
  test('opens with focus ON the dialog itself (a focusable container), so the first Tab stays inside it', async () => {
    const view = await mount(withClient(fakeClient({ [MESSAGES]: () => page }), inChat([10])));
    mounted.push(view);
    await interact(() => trigger(view).focus());
    await fork(view);

    const dialog = must(view.container.querySelector<HTMLElement>('[data-fork-dialog]'), 'the dialog');
    expect(dialog.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(dialog);
  });

  test('Escape closes it and focus goes back to the ⋯ button that opened it', async () => {
    const view = await mount(withClient(fakeClient({ [MESSAGES]: () => page }), inChat([10])));
    mounted.push(view);
    await interact(() => trigger(view).focus());
    await fork(view);
    const dialog = must(view.container.querySelector<HTMLElement>('[data-fork-dialog]'), 'the dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);

    await pressEscape();

    expect(view.container.querySelector('[data-fork-dialog]')).toBeNull();
    expect(document.activeElement).toBe(trigger(view));
  });

  test('its Close button closes it and returns focus the same way', async () => {
    const view = await mount(withClient(fakeClient({ [MESSAGES]: () => page }), inChat([10])));
    mounted.push(view);
    await interact(() => trigger(view).focus());
    await fork(view);

    const close = must(view.container.querySelector<HTMLButtonElement>('[data-fork-dialog] header button'), 'Close');
    await interact(() => close.click());
    await settle();

    expect(view.container.querySelector('[data-fork-dialog]')).toBeNull();
    expect(document.activeElement).toBe(trigger(view));
  });
});

describe('when the fork dialog chunk cannot be fetched', () => {
  const quiet = {
    spies: [] as { mockRestore: () => void }[],
  };
  const restores: (() => void)[] = [];
  afterEach(() => {
    for (const restore of restores.splice(0)) restore();
    for (const spy of quiet.spies.splice(0)) spy.mockRestore();
  });
  const lose = (): { n: number } => {
    const loads = { n: 0 };
    quiet.spies.push(
      spyOn(console, 'warn').mockImplementation(() => undefined),
      spyOn(console, 'error').mockImplementation(() => undefined),
    );
    restores.push(
      LazyForkDialog.swapLoader(async () => {
        loads.n += 1;
        throw new Error('Failed to fetch dynamically imported module');
      }),
    );
    return loads;
  };
  const alertOf = (view: Mounted): HTMLElement | null =>
    view.container.querySelector<HTMLElement>('[data-lazy-piece-failed]');
  const press = async (view: Mounted, label: string): Promise<void> => {
    const button = [...view.container.querySelectorAll<HTMLButtonElement>('[data-lazy-piece-failed] button')].find(
      candidate => candidate.textContent === label,
    );
    await interact(() => must(button, label).click());
    await settle();
  };

  test('the row shows one inline could-not-load line and keeps its message and its ⋯ button', async () => {
    const loads = lose();
    const view = await mount(withClient(fakeClient({ [MESSAGES]: () => page }), inChat([10])));
    mounted.push(view);

    await fork(view, '[data-lazy-piece-failed]');

    expect(loads.n).toBeGreaterThan(0);
    expect(must(alertOf(view), 'the inline line').textContent).toContain('Could not load the fork form.');
    expect(view.container.querySelector('article')).not.toBeNull();
    expect(trigger(view)).toBeDefined();
  });

  test('Reload reloads the page (a failed import stays failed in the browser), and the chat keeps its line until then', async () => {
    const reloads = spyOn(window.location, 'reload').mockImplementation(() => undefined);
    restores.push(() => reloads.mockRestore());
    const loads = lose();
    const view = await mount(withClient(fakeClient({ [MESSAGES]: () => page }), inChat([10])));
    mounted.push(view);
    await fork(view, '[data-lazy-piece-failed]');
    const before = loads.n;

    await press(view, 'Reload');

    expect(reloads).toHaveBeenCalledTimes(1);
    expect(loads.n).toBe(before);
    expect(alertOf(view)).not.toBeNull();
  });

  test('Dismiss takes the line away', async () => {
    lose();
    const view = await mount(withClient(fakeClient({ [MESSAGES]: () => page }), inChat([10])));
    mounted.push(view);
    await fork(view, '[data-lazy-piece-failed]');

    await press(view, 'Dismiss');

    expect(alertOf(view)).toBeNull();
    expect(view.container.querySelector('article')).not.toBeNull();
  });
});
