/**
 * A PRESS GOES ON AT ONCE (the owner, 2026-12-25: "when replying, it should be instant ... it should close on move on to the next agenda
 * immediately"): the machine has not answered in any of these rows when the next item stands there. What the machine refuses comes back
 * into the list with the owner's words and the reason, also after a reload.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type Mounted } from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { peekKept, putKept } from '../../../../app/hooks/use-kept.ts';
import { forgetOpenedByItself, markOpenedByItself } from '../../../../app/lib/first-item.ts';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { useRouter } from '../../../../app/shell.ts';
import { createAgendaAskScreen } from '../../../../app/views/agenda-ask-screen.tsx';
import { createAgendaScreen } from '../../../../app/views/agenda-screen.tsx';
import { askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import {
  AGENDA_SCREENS,
  type AgendaTable,
  click,
  goTo,
  here,
  mountShell,
  spin,
  tableOf,
} from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let mounted: Mounted | null = null;
beforeEach(() => {
  if (typeof globalThis.localStorage !== 'undefined') localStorage.clear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const choice = (n: number, over: Parameters<typeof full>[1] = {}) =>
  full(n, { type: 'choice', options: [{ label: 'Blue' }, { label: 'Red' }], ...over });

/** A machine whose answer to a POST waits until the test gives it. */
interface Slow {
  readonly table: AgendaTable;
  readonly sent: { readonly route: string; readonly body: unknown; readonly id: string | undefined }[];
  /** The answers in the order they went out. */
  readonly say: (index: number, refusal?: { status: number; code: string; message: string }) => Promise<void>;
}

const slowWorld = (
  asks: readonly ReturnType<typeof full>[],
  unlisted: readonly ReturnType<typeof full>[] = [],
): Slow => {
  const world = askWorld({
    '': page(asks.map(({ id, type, title, from }) => row(Number(id.slice(1)), { type, title, from }))),
  });
  for (const each of [...asks, ...unlisted]) world.daemon.asks[each.id] = each;
  const table = tableOf(world, DAEMON);
  const waits: ((refusal?: { status: number; code: string; message: string }) => void)[] = [];
  const sent: { route: string; body: unknown; id: string | undefined }[] = [];
  const call = table.runtime.client.call;
  table.runtime.client.call = (async (
    route: string,
    init: { body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    if (!route.startsWith('POST ')) return await call.call(table.runtime.client, route as never, init as never);
    sent.push({ route, body: init.body, id: Object.values(init.headers ?? {})[0] });
    return await new Promise((resolve, reject) =>
      waits.push(refusal =>
        refusal === undefined ? resolve({ ok: true }) : reject(Object.assign(new Error(refusal.message), refusal)),
      ),
    );
  }) as never;
  return {
    table,
    sent,
    say: async (index, refusal) => {
      await interact(() => waits[index]?.(refusal));
      await spin();
    },
  };
};

let router: ReturnType<typeof useRouter>;
/** The two screens behind the shell's own address, as the app draws them. */
const open = async ({ table }: Slow, path: string): Promise<HTMLElement> => {
  const AskScreen = createAgendaAskScreen(table.runtime);
  const ListScreen = createAgendaScreen(table.runtime);
  const Pages = () => {
    router = useRouter();
    const [, ferret, ask] = /\/agenda\/([^/]+)\/([^/]+)$/u.exec(window.location.pathname) ?? [];
    return ask === undefined ? (
      window.location.pathname.endsWith('/agenda') ? (
        <ListScreen {...({ params: {} } as unknown as ScreenProps)} />
      ) : (
        <p data-elsewhere="" />
      )
    ) : (
      <AskScreen {...({ params: { ferret, ask } } as unknown as ScreenProps)} />
    );
  };
  goTo(path);
  mounted = await mountShell(<Pages />, AGENDA_SCREENS);
  return mounted.container;
};
const item = (n: number) => `/d/${DAEMON}/agenda/ferret-1/A${n}`;
const shown = (root: ParentNode) => root.querySelector('[data-ask-page]')?.getAttribute('data-ask');
const REFUSED = { status: 409, code: 'closed', message: 'No.' };
const CHOSEN = { route: 'act', body: { action: 'dismiss', id: 'A1' } } as const;
const CHANGED = { status: 409, code: 'ask_changed', message: 'It changed.' };

describe('a press while the machine has not answered', () => {
  it('stands on the next item, whole, says what was pressed, and sends one answer', async () => {
    const clock = installManualClock();
    try {
      const slow = slowWorld([choice(1), choice(2, { title: 'The second question' }), choice(3)]);
      const root = await open(slow, item(1));
      // Only the frame of the press: no read of the next item is waited for.
      await interact(() => root.querySelector<HTMLElement>('[data-answer="choice-0"]')?.click());
      await spin(3);
      expect(shown(root)).toBe('A2');
      expect(here()).toBe(item(2));
      expect(root.textContent).toContain('The second question');
      expect(root.querySelector('[data-answer="choice-0"]')).not.toBeNull();
      expect(root.textContent).not.toContain('Reading');
      // It can be answered in that same frame: its notes were read ahead too.
      expect(root.querySelector<HTMLButtonElement>('[data-answer="choice-0"]')?.disabled).toBe(false);
      expect(root.querySelector('[data-agenda-answered]')?.textContent).toBe('Answered “Ask 1”: BlueBack to it');
      expect(slow.sent).toHaveLength(1);
      // The second tap of a double tap does not answer it: it takes no touch for half a second.
      expect(root.querySelector('[data-ask-page]')?.hasAttribute('inert')).toBe(true);
      await interact(() => clock.advance(550));
      expect(root.querySelector('[data-ask-page]')?.hasAttribute('inert')).toBe(false);
      await slow.say(0);
      expect(shown(root)).toBe('A2');
      expect(slow.sent).toHaveLength(1);
    } finally {
      clock.restore();
    }
  });

  it('goes on before this device has stored the answer, and the page that is left never says that it sends; the machine hears it once it is stored', async () => {
    const slow = slowWorld([choice(1), choice(2)]);
    const root = await open(slow, item(1));
    await interact(() => slow.table.runtime.answers.start());
    const { backend } = slow.table;
    const store = backend.put.bind(backend);
    let stored = (): void => undefined;
    backend.put = async entry => {
      await new Promise<void>(resolve => {
        stored = resolve;
      });
      await store(entry);
    };
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(`${shown(root) ?? ''} ${root.textContent ?? ''}`));
    watch.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    await interact(() => root.querySelector<HTMLElement>('[data-answer="choice-0"]')?.click());
    await spin(3);
    watch.disconnect();
    expect(shown(root)).toBe('A2');
    expect(slow.sent, 'nothing leaves before it is stored').toHaveLength(0);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter(each => each.includes('Sending') || each.startsWith('A1'))).toEqual([]);
    stored();
    await spin();
    expect(slow.sent).toHaveLength(1);
  });

  it('an answer that could not even be put on its way says so on the page he is on, and its item can be answered again', async () => {
    const slow = slowWorld([choice(1), choice(2)]);
    const root = await open(slow, item(1));
    await interact(() => slow.table.runtime.answers.start());
    slow.table.runtime.answers.outbox.submit = () => Promise.reject(new Error('This device is full.'));
    await click(root, '[data-answer="choice-0"]');
    await spin();
    expect(shown(root)).toBe('A2');
    expect(root.querySelector('[data-agenda-answered]')?.textContent).toBe(
      'Your answer to “Ask 1” was not taken. This device is full.',
    );
    await interact(() => router.navigate(`/d/${DAEMON}/agenda`));
    await spin();
    expect(root.querySelector('[data-ask="A1"]'), 'it stands in the Inbox as before').not.toBeNull();
  });

  it('an item that opened by itself takes no touch for half a second; one that a person opened takes it at once', async () => {
    const clock = installManualClock();
    const inert = (root: ParentNode) => root.querySelector('[data-ask-page]')?.hasAttribute('inert');
    try {
      markOpenedByItself('A1');
      const root = await open(slowWorld([choice(1)]), item(1));
      expect(shown(root)).toBe('A1');
      expect(inert(root)).toBe(true);
      await interact(() => clock.advance(550));
      expect(inert(root)).toBe(false);
      await mounted?.unmount();
      forgetOpenedByItself('A1');
      expect(inert(await open(slowWorld([choice(1)]), item(1)))).toBe(false);
    } finally {
      forgetOpenedByItself('A1');
      clock.restore();
    }
  });

  it('refused, the next item no longer says "Answered": it says that the answer was not taken, and why', async () => {
    const slow = slowWorld([choice(1), choice(2)]);
    const root = await open(slow, item(1));
    await click(root, '[data-answer="choice-0"]');
    expect(shown(root)).toBe('A2');
    expect(root.querySelector('[data-agenda-answered]')?.textContent).toBe('Answered “Ask 1”: BlueBack to it');
    await slow.say(0, { status: 403, code: 'forbidden', message: 'This device may not answer.' });
    expect(shown(root), 'the page he reads stays').toBe('A2');
    expect(root.querySelector('[data-agenda-answered]')?.textContent).toBe(
      'Your answer to “Ask 1” was not taken. This device may not answer.',
    );
    expect(root.textContent).not.toContain('Answered “Ask 1”');
  });

  it('refused after the last one, the list drops the line: the row says why', async () => {
    const slow = slowWorld([choice(1)]);
    const root = await open(slow, item(1));
    await click(root, '[data-answer="choice-1"]');
    expect(root.querySelector('[data-agenda-answered]')?.textContent).toContain('Red');
    await slow.say(0, REFUSED);
    expect(root.querySelector('[data-agenda-answered]')).toBeNull();
    expect(root.querySelector('[data-ask="A1"] [data-row-refused]')).not.toBeNull();
  });

  it('goes back to the chat the first item came from, when that ferret has nothing else, and never on to another ferret', async () => {
    const slow = slowWorld([choice(1), choice(2, { from: 'ferret-2' })]);
    const root = await open(slow, `${item(1)}?from=chat`);
    await click(root, '[data-answer="choice-0"]');
    // Kirin, 2026-12-26: from a ferret's chat the next item is of THAT ferret only. Without a chat plugin a chat is the Agenda page.
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
  });

  it('goes on to the next item of the same ferret from its chat, and keeps that chat for the one after', async () => {
    const slow = slowWorld([choice(1), choice(2, { from: 'ferret-2' }), choice(3)]);
    const root = await open(slow, `${item(1)}?from=chat`);
    await click(root, '[data-answer="choice-0"]');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A3?from=chat&chat=ferret-1`);
  });

  it('opened from the Inbox it goes on in the Inbox’s order, over every ferret, three times at once, and after the last one the Inbox stands there', async () => {
    const slow = slowWorld([choice(1), choice(2, { from: 'ferret-2' }), choice(3, { from: 'ferret-3' })]);
    const clock = installManualClock();
    const root = await open(slow, `/d/${DAEMON}/agenda`);
    try {
      await click(root, '[data-ask="A1"] button');
      expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A1`);
      for (const next of ['/agenda/ferret-2/A2', '/agenda/ferret-3/A3', '/agenda']) {
        await interact(() => clock.advance(600));
        await click(root, '[data-answer="choice-0"]');
        expect(here(), 'in the frame of the press').toBe(`/d/${DAEMON}${next}`);
      }
    } finally {
      clock.restore();
    }
    expect(slow.sent, 'the machine has answered none of them').toHaveLength(3);
    expect(root.querySelectorAll('[data-ask]')).toHaveLength(0);
  });

  it('goes to the Inbox after a Request, never on to an item of the Agenda', async () => {
    const request = choice(9, { raisedBy: 'daemon', request: 'own' });
    for (const press of ['[data-answer="choice-0"]', '[data-ask-later]']) {
      // The Agenda's own list holds two items that need the owner; the Request is in none of its lists.
      const slow = slowWorld([choice(1), choice(2)], [request]);
      const root = await open(slow, item(9));
      await click(root, press);
      expect(slow.sent, press).toHaveLength(1);
      expect(here(), press).toBe(`/d/${DAEMON}/agenda`);
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('is the list with the line, and no answered row in it, after the last one', async () => {
    const slow = slowWorld([choice(1)]);
    const root = await open(slow, item(1));
    await click(root, '[data-answer="choice-1"]');
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
    expect(root.querySelector('[data-ask="A1"]')).toBeNull();
    expect(answeredNotice.snapshot()).toBe('Answered “Ask 1”: Red');
    // Inside the page, not beside it: Answer quickly fills the page, and a line beside it would push the message box off the screen.
    expect(root.querySelector('[data-asks-page] [data-agenda-answered]')?.textContent).toContain('Red');
  });

  it('leaves by a real step back after the last one, so Back never opens the answered item', async () => {
    const slow = slowWorld([choice(1)]);
    const root = await open(slow, `/d/${DAEMON}/agenda`);
    await interact(() => router.navigate(item(1)));
    await spin();
    expect(shown(root)).toBe('A1');
    const steps: string[] = [];
    const { back, pushState } = window.history;
    window.history.back = () => void steps.push('back');
    window.history.pushState = () => void steps.push('push');
    try {
      await click(root, '[data-answer="choice-0"]');
    } finally {
      window.history.back = back;
      window.history.pushState = pushState;
    }
    expect(steps).toEqual(['back']);
  });

  it('Later goes on too, and the line says when it is back', async () => {
    const slow = slowWorld([choice(1), choice(2)]);
    const root = await open(slow, item(1));
    await click(root, '[data-ask-later]');
    expect(shown(root)).toBe('A2');
    expect(root.querySelector('[data-agenda-answered]')?.textContent).toMatch(/^Later: Ask 1\. Back at 9:00 AM/u);
    const acts = () => slow.sent.map(each => (each.body as { action: string }).action);
    expect(acts()).toEqual(['snooze']);
    // Its Undo is in that line; it goes out only after the Later has arrived.
    await click(root, '[data-answered-undo]');
    expect(acts()).toEqual(['snooze']);
    await slow.say(0);
    expect(acts()).toEqual(['snooze', 'unsnooze']);
    await slow.say(1);
    expect(root.querySelector('[data-agenda-answered]')?.textContent).toBe('Undone. It is back in your list.');
    expect(shown(root)).toBe('A2');
  });

  it('opened again meanwhile, the item says its answer is on its way and takes no second one', async () => {
    const slow = slowWorld([choice(1), choice(2)]);
    const root = await open(slow, item(1));
    await click(root, '[data-answer="choice-0"]');
    await mounted?.unmount();
    const again = await open(slow, item(1));
    expect(again.querySelector('[data-ask-away]')?.textContent).toBe('Your answer is on its way.');
    expect(again.querySelector<HTMLButtonElement>('[data-answer="choice-1"]')?.disabled).toBe(true);
    await slow.say(0);
    expect(again.querySelector('[data-ask-away]')).toBeNull();
    expect(slow.sent).toHaveLength(1);
  });
});

describe('the item opened again while its answer is on its way', () => {
  const KEY = `${DAEMON}/A1/words`;
  const again = async (slow: Slow): Promise<HTMLElement> => {
    const { store, answers } = slow.table.runtime;
    putKept(store, KEY, 'the roof first');
    await answers.post(DAEMON as never, row(1, { type: 'choice' }), CHOSEN, { [KEY]: 'the roof first' });
    return await open(slow, item(1));
  };

  it('lets the words go when they arrived: they are not in the box as if unsent', async () => {
    const slow = slowWorld([choice(1), choice(2)]);
    const root = await again(slow);
    await slow.say(0);
    expect(root.querySelector('[data-ask-away]')).toBeNull();
    expect(root.querySelector('textarea')?.value ?? '').toBe('');
    expect(peekKept(slow.table.runtime.store, KEY)).toBe('');
  });

  it('refused, then closed without an answer: it stands in the list again, and the words are kept', async () => {
    const slow = slowWorld([choice(1), choice(2)]);
    const root = await again(slow);
    await slow.say(0, REFUSED);
    expect(root.querySelector('[data-ask-refused]')?.textContent).toContain('No.');
    expect(root.querySelector('textarea')?.value).toBe('the roof first');
    await click(root, '[data-ask-close]');
    expect([...root.querySelectorAll('[data-ask]')].map(each => each.getAttribute('data-ask'))).toContain('A1');
    expect(peekKept(slow.table.runtime.store, KEY)).toBe('the roof first');
  });

  it('nobody knows whether it arrived: it says so, with the words in the box', async () => {
    const slow = slowWorld([choice(1), choice(2)]);
    const root = await again(slow);
    await slow.say(0, { status: 409, code: 'outcome_unknown', message: 'unknown' });
    expect(root.querySelector('[data-ask-refused]')?.textContent).toContain('Not sure this arrived.');
    expect(root.querySelector('textarea')?.value).toBe('the roof first');
    expect(slow.sent).toHaveLength(1);
  });
});

describe('an answer the machine does not take', () => {
  it('two in two seconds, the first refused: only the first comes back, first in the list, with the reason; seen once opened', async () => {
    const slow = slowWorld([choice(1), choice(2), choice(3)]);
    const root = await open(slow, item(1));
    await click(root, '[data-answer="choice-0"]');
    await click(root, '[data-answer="choice-1"]');
    expect(shown(root)).toBe('A3');
    await slow.say(0, CHANGED);
    // The page he is on by then stays his.
    expect(shown(root)).toBe('A3');
    // The machine took the second: its next list is without it.
    slow.table.world.daemon.pages[''] = page([row(1, { type: 'choice' }), row(3, { type: 'choice' })]);
    await slow.say(1);
    expect(slow.sent).toHaveLength(2);
    await click(root, '[data-ask-close]');
    const rows = [...root.querySelectorAll('[data-ask]')].map(each => each.getAttribute('data-ask'));
    expect(rows).toEqual(['A1', 'A3']);
    expect(root.textContent).toContain('Your answer did not count: this changed in the meantime. Look at it again.');
    await click(root, '[data-ask="A1"] button');
    expect(shown(root)).toBe('A1');
    expect(root.querySelector('[data-ask-refused]')?.textContent).toContain(
      'Your answer did not count: this changed in the meantime. Look at it again.',
    );
    expect(slow.table.runtime.answers.outbox.refusals()).toEqual([]);
    // It can be answered again, and that is a new press with a new id.
    await click(root, '[data-answer="choice-0"]');
    expect(slow.sent).toHaveLength(3);
    expect(slow.sent[2]?.id).not.toBe(slow.sent[0]?.id);
  });

  it('is still there after a reload, with its reason, until it is seen', async () => {
    const slow = slowWorld([choice(1), choice(2)]);
    const root = await open(slow, item(1));
    await click(root, '[data-answer="choice-0"]');
    await slow.say(0, REFUSED);
    // The next page over the same device store.
    const next = new AgendaAnswers(
      new AskStore(),
      () => slow.table.runtime.client,
      () => undefined,
      { backend: slow.table.backend },
    );
    await next.start();
    expect(next.refusalOf(DAEMON as never, 'A1')?.itemId).toBe('A1');
    expect(slow.sent).toHaveLength(1);
  });
});
