/**
 * `‹ 3 of 8 ›` over an open item (owner, 27 Dec 2026: "moving between agendas < > is gone? that existed in v4"), and the arrow keys that do the
 * same: never while a person types, and what they typed stays with its item.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { AskHead } from '../../../../app/features/agenda/ask-head.tsx';
import { AskStepsContext } from '../../../../app/features/agenda/ask-steps.tsx';
import { DeckHeadContext } from '../../../../app/features/deck/deck-head.ts';
import { createAgendaAskScreen } from '../../../../app/views/agenda-ask-screen.tsx';
import { createAgendaScreen } from '../../../../app/views/agenda-screen.tsx';
import { useRouter } from '../../../../app/shell.ts';
import {
  AGENDA_SCREENS,
  click,
  goTo,
  here,
  mountShell,
  spin,
  tableOf,
  typeInto,
} from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let mounted: Mounted | null = null;
beforeEach(() => globalThis.localStorage?.clear());
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const each of document.querySelectorAll('[data-test-extra]')) each.remove();
});

/** Four items that need an answer: the second one is of another ferret. */
const open = async (path: string, next: string | null = null, closed: number | null = null): Promise<HTMLElement> => {
  const from = (n: number) => (n === 2 ? 'ferret-2' : 'ferret-1');
  const numbers = [1, 2, 3, 4];
  const world = askWorld({ '': page(numbers.map(n => row(n, { type: 'reply', from: from(n) }))) });
  if (next !== null)
    world.daemon.pages[''] = page(
      numbers.map(n => row(n, { type: 'reply', from: from(n) })),
      next,
    );
  for (const n of numbers)
    world.daemon.asks[`A${n}`] = full(n, {
      type: 'reply',
      from: from(n),
      ...(n === closed ? { state: 'answered' as const } : {}),
    });
  const table = tableOf(world, DAEMON);
  const AskScreen = createAgendaAskScreen(table.runtime);
  const ListScreen = createAgendaScreen(table.runtime);
  const Pages = () => {
    useRouter();
    const [, ferret, ask] = /\/agenda\/([^/]+)\/([^/]+)$/u.exec(window.location.pathname) ?? [];
    return ask === undefined ? (
      <ListScreen {...({ params: {} } as unknown as ScreenProps)} />
    ) : (
      <AskScreen {...({ params: { ferret, ask } } as unknown as ScreenProps)} />
    );
  };
  goTo(path);
  mounted = await mountShell(<Pages />, AGENDA_SCREENS);
  await spin();
  return mounted.container;
};
const place = (root: ParentNode) => root.querySelector('[data-ask-place]')?.textContent;
const shown = (root: ParentNode) => root.querySelector('[data-ask-page]')?.getAttribute('data-ask');
const press = async (key: string, over: KeyboardEventInit = {}, target: EventTarget = document.body): Promise<void> => {
  await interact(() =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over })),
  );
  await spin();
};

describe('the way to the items beside it', () => {
  it('walks the Inbox over every ferret, in place, and stops at the ends', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A1`);
    expect(place(root)).toBe('1 of 4');
    expect(root.querySelector<HTMLButtonElement>('[data-ask-before]')?.disabled).toBe(true);
    const steps = window.history.length;
    await click(root, '[data-ask-after]');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-2/A2`);
    expect(shown(root)).toBe('A2');
    expect(place(root)).toBe('2 of 4');
    await click(root, '[data-ask-after]');
    await click(root, '[data-ask-after]');
    expect(place(root)).toBe('4 of 4');
    expect(root.querySelector<HTMLButtonElement>('[data-ask-after]')?.disabled).toBe(true);
    await click(root, '[data-ask-before]');
    expect(shown(root)).toBe('A3');
    // Back is the way out, not the last item.
    expect(window.history.length).toBe(steps);
  });

  it('from a ferret’s chat it is that ferret’s list, and the chat stays the way back', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A1?from=chat`);
    expect(place(root)).toBe('1 of 3');
    await click(root, '[data-ask-after]');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A3?from=chat&chat=ferret-1`);
    expect(place(root)).toBe('2 of 3');
  });

  it('stands on the page a buzz opens too', async () => {
    const root = await open(`/d/${DAEMON}/agenda?ask=A3`);
    expect(place(root)).toBe('3 of 4');
    await click(root, '[data-ask-before]');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-2/A2`);
  });

  it('keeps the words that were typed with their item', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A3`);
    await typeInto(root.querySelector('textarea') as HTMLTextAreaElement, 'the roof first');
    await click(root, '[data-ask-after]');
    expect(root.querySelector('textarea')?.value).toBe('');
    await click(root, '[data-ask-before]');
    expect(root.querySelector('textarea')?.value).toBe('the roof first');
  });
});

describe('the arrow keys', () => {
  it('step too, again and again, though no part of the new page has the focus', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A1`);
    await press('ArrowRight');
    await press('ArrowRight');
    expect(shown(root)).toBe('A3');
    await press('ArrowLeft');
    expect(shown(root)).toBe('A2');
    await press('ArrowLeft');
    await press('ArrowLeft');
    expect(shown(root)).toBe('A1');
    await press('Enter');
    expect(shown(root)).toBe('A1');
  });

  it('do nothing while a person types, with another key held, under an open menu or window, or on a table that scrolls sideways', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A1`);
    await press('ArrowRight', {}, root.querySelector('textarea') as HTMLTextAreaElement);
    for (const held of [{ altKey: true }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }])
      await press('ArrowRight', held);
    const table = document.createElement('div');
    table.tabIndex = 0;
    table.setAttribute('data-test-extra', '');
    Object.defineProperty(table, 'scrollWidth', { value: 900 });
    Object.defineProperty(table, 'clientWidth', { value: 300 });
    document.body.append(table);
    await press('ArrowRight', {}, table);
    table.remove();
    for (const [name, value] of [
      ['role', 'menu'],
      ['aria-modal', 'true'],
    ] as const) {
      const over = document.createElement('div');
      over.setAttribute(name, value);
      over.setAttribute('data-test-extra', '');
      document.body.append(over);
      await press('ArrowRight');
      over.remove();
    }
    expect(shown(root)).toBe('A1');
    await press('ArrowRight');
    expect(shown(root)).toBe('A2');
  });
});

describe('the head', () => {
  const steps = { at: 3, of: 25, more: true, before: () => undefined, after: undefined };
  const draw = async (deck?: unknown, given: typeof steps | undefined = steps) => {
    mounted = await mountShell(
      <AskStepsContext.Provider value={given}>
        <DeckHeadContext.Provider value={deck as never}>
          <AskHead closeLabel="Close" onClose={() => undefined} title="A title" />
        </DeckHeadContext.Provider>
      </AskStepsContext.Provider>,
    );
    return mounted.container;
  };

  it('says that more items wait behind what was read', async () => {
    expect(place(await draw())).toBe('3 of 25+');
  });

  it('has none in Answer quickly, whose own count stands there, and none without a list', async () => {
    const root = await draw({ at: 1, of: 2 });
    expect(root.querySelector('[data-ask-steps]')).toBeNull();
    expect(root.querySelector('[data-deck-count]')).not.toBeNull();
    await mounted?.unmount();
    mounted = await mountShell(<AskHead closeLabel="Close" onClose={() => undefined} title="A title" />);
    expect(mounted.container.querySelector('[data-ask-steps]')).toBeNull();
  });

  it('shows the words of a title, not their marks', async () => {
    mounted = await mountShell(
      <AskHead closeLabel="Close" onClose={() => undefined} title="**Ship** the `relay` from [the plan](plan.md)" />,
    );
    expect(mounted.container.querySelector('.fy-ask-head__words')?.textContent).toBe('Ship the relay from the plan');
  });
});

describe('on a phone the head is ONE line and the steps stand in its "…" menu', () => {
  // The width the page hears of: the way the other tests of a phone set it (happy-dom's own viewport), and put back after.
  const viewport = (width: number): void =>
    (window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }).happyDOM.setViewport({ width });
  let wide = window.innerWidth;
  beforeEach(() => {
    wide = window.innerWidth;
    viewport(390);
  });
  afterEach(() => viewport(wide));
  const entries = () =>
    [...document.body.querySelectorAll('[role="menuitem"]')].map(each => each.textContent?.trim() ?? '');
  const choose = async (label: string): Promise<void> => {
    const entry = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      each => each.textContent?.trim() === label,
    );
    await interact(() => entry?.click());
    await spin();
  };

  it('draws no row of arrows and no clock in the head: the head is the title, "…" and the X', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A1`);
    expect(root.querySelector('.fy-ask-head [data-ask-before]')).toBeNull();
    expect(root.querySelector('.fy-ask-head [data-ask-after]')).toBeNull();
    expect(root.querySelector('.fy-ask-head [data-ask-place]')).toBeNull();
    expect(root.querySelector('.fy-ask-head [data-ask-later]')).toBeNull();
    expect(root.querySelector('.fy-ask-head [data-ask-more]')).not.toBeNull();
    expect(root.querySelector('.fy-ask-head [data-ask-close]')).not.toBeNull();
  });

  it('keeps Previous, Next, where it stands and Later in the menu, and Next goes to the next item', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A1`);
    await click(root, '[data-ask-more]');
    expect(entries().slice(0, 4)).toEqual(['Item 1 of 4', 'Previous item', 'Next item', 'Later']);
    await choose('Next item');
    expect(shown(root)).toBe('A2');
    await click(root, '[data-ask-more]');
    expect(entries()[0]).toBe('Item 2 of 4');
  });

  it('a CLOSED item keeps the "…" too: Menu, its place, Previous and Next, and Copy link', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A1`, null, 1);
    expect(root.querySelector('.fy-ask-head [data-ask-more]'), 'the dots on an answered item').not.toBeNull();
    await click(root, '[data-ask-more]');
    expect(entries()).toContain('Next item');
    expect(entries()).toContain('Previous item');
    expect(entries()).toContain('Copy link');
    await choose('Next item');
    expect(shown(root)).toBe('A2');
  });

  it('the arrow keys step', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A1`);
    await press('ArrowRight');
    expect(shown(root)).toBe('A2');
  });
});

describe('on a wide screen the arrows stay beside the title', () => {
  it('draws Previous, "1 of 4" and Next in the head, and no Menu in the "…" menu', async () => {
    const root = await open(`/d/${DAEMON}/agenda/ferret-1/A1`);
    expect(root.querySelector('.fy-ask-head [data-ask-before]')).not.toBeNull();
    await click(root, '[data-ask-more]');
    const labels = [...document.body.querySelectorAll('[role="menuitem"]')].map(each => each.textContent?.trim());
    expect(labels).not.toContain('Menu');
    expect(labels).not.toContain('Next item');
  });
});

describe('the title over an item', () => {
  it('stands letter by letter where somebody says yes to it, and loses its marks everywhere else', async () => {
    const written = 'Push **all** to feat/__init__';
    const head = async (asWritten: boolean): Promise<string | null | undefined> => {
      await mounted?.unmount();
      mounted = await mountShell(
        <AskHead asWritten={asWritten} closeLabel="Back" onClose={() => {}} title={written} />,
        AGENDA_SCREENS,
      );
      return mounted.container.querySelector('h1')?.textContent;
    };
    expect(await head(true)).toBe(written);
    expect(await head(false)).toBe('Push all to feat/__init__');
  });
});
