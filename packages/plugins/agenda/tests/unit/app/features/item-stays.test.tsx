/**
 * ANY REPLY MOVES ON, typed words like a pressed option: to the next item, or back to where the item was opened. That holds for words that press nothing
 * too: the item is with its ferret then, and its buttons stay. One press on "Back to it" opens the item again; on an answered one what is typed there
 * follows the answer and is never a second one. Made-up content.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import { type ReactNode, useState } from 'react';
import type { AskRow } from '../../../../contract/index.ts';
import { PressedBefore } from '../../../../app/components/answered-line.tsx';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { Deck } from '../../../../app/features/deck/deck.tsx';
import { onwardTo } from '../../../../app/hooks/use-next-item.ts';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { peekKept, putKept } from '../../../../app/hooks/use-kept.ts';
import { moreWordsKey, TOO_OLD_FOR_MORE } from '../../../../app/lib/ask-answers.ts';
import { click, keepsNothing, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, row } from '../../../support/app/ask-world.ts';
import { FERRET, openWithBox } from '../../../support/app/item-box.tsx';

ensureDom();

let page: { readonly mounted: Mounted; readonly release: () => void } | undefined;
let clock: ManualClock | undefined;
afterEach(async () => {
  clock?.restore();
  clock = undefined;
  await page?.mounted.unmount();
  page?.release();
  page = undefined;
  answeredNotice.leftIt();
  answeredNotice.clear();
  globalThis.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const FORM = {
  type: 'form',
  fields: [
    { id: 'bed', type: 'one', label: 'Which bed?', options: [{ label: 'North' }, { label: 'South' }] },
    { id: 'note', type: 'text', label: 'Anything else?' },
  ],
};
const COLOUR = {
  type: 'choice',
  options: [
    { id: 'green', label: 'Green' },
    { id: 'blue', label: 'Blue' },
  ],
};
const roundOf = (action: object, over: object = {}) => ({
  id: 'A1',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'The garden door',
    topic: 'A7',
    premise: 'The door is bare.',
    context: '',
    whereWeAre: 'Nothing is painted.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action }],
  },
  action,
  ...over,
});

const itemOf = (action: object = COLOUR) => {
  const table = tableOf(askWorld());
  table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', title: 'The garden door' });
  table.world.daemon.agendas.A1 = roundOf(action);
  return table;
};
const open = async (table = itemOf(), next: string | null = 'Oil the gate', view?: ReactNode) => {
  const went: string[] = [];
  const opened = await openWithBox(
    table,
    true,
    view ?? (
      <AskPage
        ask="A1"
        onAnswering={() => onwardTo(next === null ? undefined : { title: next }, () => went.push(next ?? 'back'))}
        onBack={() => went.push('back')}
        runtime={table.runtime}
      />
    ),
  );
  page = opened;
  const line = async (words: string): Promise<void> => {
    await opened.type(words);
    await interact(opened.send);
  };
  return { ...opened, table, went, line, sent: () => opened.posts().map(each => each.body) };
};
/** The answer door holds what it is sent until it is told to refuse it. */
const refuseLater = (table: ReturnType<typeof tableOf>, as: object, words: string): (() => void) => {
  let refuse: () => void = () => undefined;
  const held = new Promise<void>(resolve => (refuse = resolve));
  table.world.daemon.routes = {
    'POST /v1/agendas/:id/answer': () => held.then(() => Promise.reject(Object.assign(new Error(words), as))),
  };
  return refuse;
};
/** He answered with words, the page went on, and he pressed "Back to it" on the line that said so. */
const cameBack = async (table = itemOf(), next: string | null = 'Oil the gate') => {
  window.history.replaceState(null, '', '/d/home/agenda/ferret-1/A1?from=chat');
  const first = await open(table, next);
  await first.line('Green, please.');
  await spin();
  const item = answeredNotice.item();
  if (item === undefined) throw new Error('no way back was offered');
  await first.mounted.unmount();
  first.release();
  answeredNotice.comeBack(item);
  const again = await open(table, next);
  return { ...again, first, item };
};
const says = (root: ParentNode): string => root.querySelector('[data-ask-stays]')?.textContent ?? '';
const wayOn = (root: ParentNode): string => root.querySelector('[data-ask-onward]')?.textContent ?? '';
const answer = (text: string) => ({ etag: 'etag-1', reply: { type: 'words', text } });

describe('a typed answer', () => {
  it('goes on to the next item like a press, and the line over it says where the words went', async () => {
    const { box, line, sent, went } = await open();
    await line('Green, please.');
    await spin();
    expect(sent()).toEqual([answer('Green, please.')]);
    expect(box.draft).toBe('');
    expect(went).toEqual(['Oil the gate']);
    expect(answeredNotice.snapshot()).toMatch(/^Sent to .+, about “The garden door”\.$/u);
  });

  it('with nothing left it goes back to where the item was opened', async () => {
    const { line, went } = await open(itemOf(), null);
    await line('Green, please.');
    await spin();
    expect(went).toEqual(['back']);
  });

  it('where this device keeps nothing and the machine says no, the words stand in the box again, with why, and nothing moved on', async () => {
    const table = itemOf();
    keepsNothing(table);
    table.backend.put = () => Promise.reject(new Error('private window'));
    const refuse = refuseLater(table, { status: 409, code: 'refused' }, 'Not now.');
    const { root, box, line, went } = await open(table);
    await line('Green, please.');
    refuse();
    await spin(40);
    expect(root.querySelector('[data-ask-refused]')?.textContent).toContain('Not now.');
    expect(box.draft).toBe('Green, please.');
    expect(went).toEqual([]);
  });

  it('the first one that a full device can not store goes on too; the machine says no, and the words are with the item again, with why', async () => {
    const table = itemOf();
    await table.runtime.answers.start();
    table.backend.put = () => Promise.reject(new Error('This device is full.'));
    const refuse = refuseLater(table, { status: 409, code: 'refused' }, 'Not now.');
    const { root, box, line, went } = await open(table);
    await line('Green, please.');
    expect(went).toEqual(['Oil the gate']);
    expect(box.draft).toBe('');
    refuse();
    await spin(40);
    // The page of the item stands here yet, so it says so itself and its box has the words back.
    expect(root.querySelector('[data-ask-refused]')?.textContent).toContain('Not now.');
    expect(box.draft).toBe('Green, please.');
    expect(table.runtime.answers.outbox.stores, 'from now on an answer waits for the machine').toBe(false);
  });

  it('words whose page was closed in the very moment before this device had stored them stand with their item again', async () => {
    const table = itemOf();
    await table.runtime.answers.start();
    table.backend.put = () => new Promise(() => undefined);
    const first = await open(table);
    await first.line('Green, please.');
    expect(first.went).toEqual(['Oil the gate']);
    expect(first.sent()).toEqual([]);
    await first.mounted.unmount();
    first.release();
    // The page is loaded anew: nothing of the one before is there but what this device holds.
    const { box, sent } = await open(itemOf());
    await spin(20);
    expect(box.draft).toBe('Green, please.');
    expect(sent()).toEqual([]);
  });

  it('a line whose page closed before this device had stored it stands with its own item again, once', async () => {
    const table = itemOf();
    putKept(table.runtime.store, moreWordsKey(table.runtime.connection.daemonId, 'A1'), 'And the frame too.');
    const { box, sent } = await open(table);
    await spin(20);
    expect(box.draft).toBe('And the frame too.');
    expect(sent()).toEqual([]);
    expect(peekKept(table.runtime.store, moreWordsKey(table.runtime.connection.daemonId, 'A1'))).toBe('');
  });

  it('a picked field sent by the arrow goes on, with words beside it and without', async () => {
    for (const words of ['But not before May.', '']) {
      const { root, line, send, sent, went, mounted, release } = await open(itemOf(FORM));
      await interact(() => root.querySelector<HTMLInputElement>('label input')?.click());
      await spin();
      if (words === '') await interact(send);
      else await line(words);
      await spin();
      expect(sent()).toEqual([
        {
          etag: 'etag-1',
          reply: { type: 'form', values: { bed: 'North' }, ...(words === '' ? {} : { text: words }) },
        },
      ]);
      expect(went).toEqual(['Oil the gate']);
      await mounted.unmount();
      release();
      answeredNotice.clear();
    }
  });

  it('an older form does the same', async () => {
    const table = itemOf();
    table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'form' });
    const fields = [{ id: '1', type: 'one', label: 'Which bed?', options: [{ label: 'North' }, { label: 'South' }] }];
    table.world.daemon.routes = { 'GET /v1/ferrets/:ferretId/agenda/:id': () => ({ id: 'A1', fields }) };
    const { send, line, sent, went } = await open(table);
    expect(send).toThrow('Fill in a field or write something first.');
    await line('Before May.');
    await spin();
    expect(sent()).toEqual([
      expect.objectContaining({
        response: { kind: 'open-question', answer: '1. Which bed: (skipped)\n\nBefore May.' },
      }),
    ]);
    expect(went).toEqual(['Oil the gate']);
  });

  it('a press on a button goes on by itself, with words in the box too', async () => {
    const { root, type, sent, went } = await open();
    await type('Only the outside.');
    await click(root, { text: 'Green' });
    await spin();
    expect(sent()).toEqual([{ etag: 'etag-1', reply: { type: 'choice', choice: 'green', text: 'Only the outside.' } }]);
    expect(went).toEqual(['Oil the gate']);
  });

  it('refused, it stands in the box again and Send answers the item once more', async () => {
    const { box, line, sent, table } = await open();
    table.world.daemon.answer = { status: 409, code: 'ask_changed', message: 'changed' } as never;
    await line('Green, please.');
    await spin(20);
    expect(box.draft).toBe('Green, please.');
    table.world.daemon.answer = { status: 200 };
    await line('Green, please.');
    await spin();
    expect(sent()).toEqual([answer('Green, please.'), answer('Green, please.')]);
  });
});

describe('words on an item that only a press answers', () => {
  /** A Request hangs on it: a yes waits, and words are never that yes. */
  const waiting = () => {
    const table = itemOf();
    table.world.daemon.agendas.A1 = roundOf(COLOUR, {
      requests: [{ id: 'A3', state: 'open', kind: 'merge', title: 'Merge it' }],
    });
    return table;
  };
  const inChat = (table: ReturnType<typeof tableOf>) =>
    table.runtime.answers.replies.hookFor(table.runtime.connection.daemonId).entries(FERRET);
  const given = (table: ReturnType<typeof tableOf>) =>
    table.runtime.answers.given
      .of(table.runtime.connection.daemonId)
      .map(({ row: each }) => [String(each.id), each.reply?.state]);

  it('go on in the same press: the box is empty, the words stand in the chat, and the item is with its ferret, before the machine says a word', async () => {
    const table = waiting();
    const refuse = refuseLater(table, { status: 409, code: 'ask_changed' }, 'It changed.');
    const { box, line, went, sent, root } = await open(table);
    await line('Which shade of blue?');
    expect(went).toEqual(['Oil the gate']);
    expect(box.draft).toBe('');
    expect(inChat(table)).toHaveLength(1);
    expect(inChat(table)[0]?.message).toMatch(
      /^The owner wrote about \^A1 \(The garden door\):\nWhich shade of blue\?\n/u,
    );
    expect(given(table)).toEqual([['A1', 'awaiting']]);
    expect(root.querySelector('[data-ask-replied]')?.textContent).toMatch(/^Awaiting /u);
    await spin();
    expect(sent()).toEqual([{ more: 'Which shade of blue?', etag: 'etag-1' }]);
    // The machine did not take it: the words stand on the item again, with why, and it is with nobody.
    await interact(refuse);
    await spin();
    expect(box.draft).toBe('Which shade of blue?');
    expect(given(table)).toEqual([]);
    expect(root.querySelector('[data-ask-replied]')).toBeNull();
    expect(root.textContent).toContain('this changed in the meantime');
  });

  it('with nothing left go back to where it was opened, and Back to it is an item like any other, not one that was answered', async () => {
    window.history.replaceState(null, '', '/d/home/agenda/ferret-1/A1?from=chat');
    const { line, went, root } = await open(waiting(), null);
    await line('Which shade of blue?');
    await spin();
    expect(went).toEqual(['back']);
    const item = answeredNotice.item();
    expect(item?.open).toBe(true);
    await page?.mounted.unmount();
    page?.release();
    if (item !== undefined) answeredNotice.comeBack(item);
    const again = await open(waiting());
    expect(says(again.root)).toBe('');
    await again.line('And which brush?');
    await spin();
    expect(again.sent()).toEqual([{ more: 'And which brush?', etag: 'etag-1' }]);
    expect(says(root)).toBe('');
  });

  it('needs words', async () => {
    const { send, sent } = await open(waiting());
    expect(send).toThrow('Write something first.');
    expect(sent()).toEqual([]);
  });
});

describe('Back to it', () => {
  it('stands with the line over the next item and over the list, and opens the item under its own address', async () => {
    window.history.replaceState(null, '', '/d/home/agenda/ferret-1/A1?from=chat');
    const { line, mounted, release } = await open();
    await line('Green, please.');
    await spin();
    await mounted.unmount();
    release();
    const table = tableOf(askWorld());
    const { root } = await openWithBox(table, true, <PressedBefore />).then(opened => (page = opened));
    expect(root.querySelector('[data-agenda-answered]')?.textContent).toMatch(/“The garden door”\.Back to it$/u);
    window.history.replaceState(null, '', '/d/home/agenda/ferret-1/A2');
    await click(root, '[data-answered-back]');
    expect(window.location.pathname + window.location.search).toBe('/d/home/agenda/ferret-1/A1?from=chat');
    const daemon = table.runtime.connection.daemonId;
    expect(answeredNotice.cameBackTo(daemon, 'A1')).toBeDefined();
    expect(answeredNotice.cameBackTo(daemon, 'A2')).toBeUndefined();
    expect(answeredNotice.snapshot()).toBeNull();
  });

  it('a screen whose address names no item (the chat) offers no way back', async () => {
    window.history.replaceState(null, '', '/d/home/ferrets/ferret-1/chat');
    const { line } = await open();
    await line('Green, please.');
    await spin();
    expect(answeredNotice.snapshot()).not.toBeNull();
    expect(answeredNotice.item()).toBeUndefined();
  });

  it('what is typed there follows the answer, line by line, and is never a second answer; one press leads on', async () => {
    const { root, box, line, sent, went } = await cameBack();
    expect(says(root)).toMatch(/^Sent to .+\.$/u);
    expect(wayOn(root)).toBe('Next: Oil the gate');
    await line('And the frame too.');
    await line('Not the hinges.');
    await spin();
    expect(sent()).toEqual([answer('Green, please.'), { more: 'And the frame too.' }, { more: 'Not the hinges.' }]);
    expect(box.draft).toBe('');
    expect(went).toEqual([]);
    await click(root, '[data-ask-onward]');
    expect(went).toEqual(['Oil the gate']);
  });

  it('ends with that page: the item opened once more is answered like any other, never followed up', async () => {
    const first = await cameBack();
    await first.mounted.unmount();
    first.release();
    const { root, line, sent } = await open();
    expect(root.querySelector('[data-dock-stays]')).toBeNull();
    await line('Blue, after all.');
    await spin();
    expect(sent()).toEqual([answer('Blue, after all.')]);
  });

  it('a question the ferret asked anew meanwhile is answered, not followed up', async () => {
    const table = itemOf();
    window.history.replaceState(null, '', '/d/home/agenda/ferret-1/A1');
    const first = await open(table);
    await first.line('Green, please.');
    await spin();
    const item = answeredNotice.item();
    await first.mounted.unmount();
    first.release();
    table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', title: 'The garden door', version: 2 });
    table.world.daemon.agendas.A1 = roundOf(COLOUR, { etag: 'etag-2' });
    if (item !== undefined) answeredNotice.comeBack(item);
    const { root, line, sent } = await open(table);
    expect(root.querySelector('[data-dock-stays]')).toBeNull();
    await line('Dark green.');
    await spin();
    expect(sent().at(-1)).toEqual({ etag: 'etag-2', reply: { type: 'words', text: 'Dark green.' } });
  });
});

describe('a further line', () => {
  it('needs words, and says so', async () => {
    const { send, type } = await cameBack();
    expect(send).toThrow('Write something first.');
    await type('x'.repeat(16_002));
    expect(send).toThrow('2 characters too long');
  });

  it('that this device cannot keep stays in the box, and the page says why', async () => {
    const { root, box, line, table } = await cameBack();
    table.runtime.answers.post = () => Promise.reject(new Error('This device is full.'));
    await line('And the frame too.');
    await spin();
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe('This device is full.');
    expect(box.draft).toBe('And the frame too.');
  });

  it('that this computer does not know comes back into the box, with the reason, and the item stays answered', async () => {
    const { root, box, line, table } = await cameBack();
    const refuse = refuseLater(table, { status: 400, code: 'invalid_request' }, 'the request body is invalid');
    await line('And the frame too.');
    await line('Not the hinges.');
    refuse();
    await spin(20);
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe(TOO_OLD_FOR_MORE);
    expect(box.draft).toBe('And the frame too.\n\nNot the hinges.');
    expect(wayOn(root)).toBe('Next: Oil the gate');
    // The item was answered: it does not come back into the lists.
    expect(table.runtime.answers.onItsWay(table.runtime.connection.daemonId, 'A1')).toBe(false);
  });
});

describe('Send on an item the ferret rewrites', () => {
  it('waits for the notes of the new version, and sends nothing before they are read', async () => {
    const { send, type, sent, table } = await open();
    table.world.daemon.routes = { 'GET /v1/agenda/asks/:ask/:child': () => new Promise(() => undefined) };
    table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', title: 'The garden door', version: 2 });
    await interact(table.world.changed);
    await spin();
    await type('Green, please.');
    expect(send).toThrow('Still reading the ferret’s notes. Try again in a moment.');
    expect(sent()).toEqual([]);
  });
});

describe('the item a press led to', () => {
  it('takes no Send for half a second, then as ever', async () => {
    clock = installManualClock();
    const first = await open();
    await click(first.root, { text: 'Blue' });
    await spin();
    await first.mounted.unmount();
    first.release();
    const { box, line, sent } = await open();
    await line('Sent by the same double tap');
    await spin();
    expect(sent()).toEqual([]);
    expect(box.draft).toBe('Sent by the same double tap');
    await interact(() => clock?.advance(520));
    await line('Green, please.');
    await spin();
    expect(sent()).toEqual([answer('Green, please.')]);
  });
});

describe('Answer quickly', () => {
  const deck = async () => {
    const table = itemOf();
    table.world.daemon.asks.A2 = full(2, { type: 'reply', title: 'Oil the gate' });
    const rows = [
      row(1, { from: FERRET, type: 'agenda', title: 'The garden door' }),
      row(2, { title: 'Oil the gate' }),
    ];
    const timers: (() => void)[] = [];
    const list: { set: (rows: readonly AskRow[]) => void } = { set: () => undefined };
    const settle = async (): Promise<void> =>
      await interact(() => {
        for (const fire of timers.splice(0)) fire();
      });
    const after = (_ms: number, fn: () => void) => {
      timers.push(fn);
      return () => undefined;
    };
    const Place = () => {
      const [now, setNow] = useState<readonly AskRow[]>(rows);
      list.set = setNow;
      return (
        <Deck after={after} onClose={() => undefined} place="Inbox" rows={now} runtime={table.runtime} start={rows} />
      );
    };
    const opened = await open(table, null, <Place />);
    await settle();
    const { root } = opened;
    return {
      ...opened,
      settle,
      /** The answered item leaves the list, as it does in the Inbox. */
      leaves: async () => await interact(() => list.set(rows.slice(1))),
      /** The item is in the list again (an Undo of a Later brought it back). */
      returns: async () => await interact(() => list.set(rows)),
      title: () => root.querySelector('.fy-ask-head__words')?.textContent,
      key: async (name: string) => {
        await interact(() => {
          root.querySelector('[data-deck]')?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
        });
        await spin();
      },
    };
  };
  it('a typed answer passes the card like a press: the next card stands there', async () => {
    const { root, line, sent, title, leaves } = await deck();
    await line('Green, please.');
    await leaves();
    await spin();
    expect(sent()).toEqual([answer('Green, please.')]);
    expect(title()).toBe('Oil the gate');
    expect(root.querySelector('[data-dock-stays]')).toBeNull();
    // The bar says where the words went, and offers the way back; the deck keeps no card of its own for it.
    expect(root.querySelector('[data-deck-sent]')?.textContent).toMatch(/^Sent to .+\.Back to it$/u);
  });

  it('the bar offers Back to it also when the list dropped the item before the answer was told to the deck', async () => {
    const d = await deck();
    const post = d.table.runtime.answers.post.bind(d.table.runtime.answers);
    d.table.runtime.answers.post = async (...args: Parameters<typeof post>) => {
      await d.leaves();
      return post(...args);
    };
    await d.line('Green, please.');
    await spin();
    await d.settle();
    expect(d.root.querySelector('[data-deck-sent]')?.textContent).toMatch(/^Sent to .+\.Back to it$/u);
  });

  const backToIt = async (d: Awaited<ReturnType<typeof deck>>) => {
    await d.line('Green, please.');
    await d.leaves();
    await spin();
    await d.settle();
    await click(d.root, '[data-deck-back-to-it]');
    await spin();
    await d.settle();
  };

  it('Back to it shows the answered card again before anything else; a further line goes out as more and the card waits for the way on', async () => {
    const d = await deck();
    await backToIt(d);
    expect(d.title()).toBe('The garden door');
    expect(d.root.querySelector('[data-deck-sent]')).toBeNull();
    await d.line('And the frame too.');
    await spin();
    expect(d.sent()).toEqual([answer('Green, please.'), { more: 'And the frame too.' }]);
    expect(d.title()).toBe('The garden door');
    expect(d.root.querySelector('[data-ask-onward]')?.textContent).toBe('Next: Oil the gate');
    await click(d.root, '[data-ask-onward]');
    await spin();
    await d.settle();
    expect(d.title()).toBe('Oil the gate');
  });

  it('back to an item that asks anew: the words are its answer, not a further line', async () => {
    const d = await deck();
    await d.line('Green, please.');
    await d.leaves();
    await spin();
    await d.settle();
    // The ferret read the answer and asked a new question on the same item.
    d.table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', title: 'The garden door', version: 2 });
    d.table.world.daemon.agendas.A1 = roundOf(COLOUR, { etag: 'etag-2' });
    await click(d.root, '[data-deck-back-to-it]');
    await spin();
    await d.settle();
    await d.line('Dark green.');
    await spin();
    expect(d.sent().at(-1)).toEqual({ etag: 'etag-2', reply: { type: 'words', text: 'Dark green.' } });
  });

  it('a Later on the card he came back to passes it: the next card stands there, and Undo brings it back', async () => {
    const d = await deck();
    await d.line('Green, please.');
    await d.leaves();
    await spin();
    await d.settle();
    // The ferret read the answer and asked a new question on the same item: it has a Later.
    d.table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', title: 'The garden door', version: 2 });
    d.table.world.daemon.agendas.A1 = roundOf(COLOUR, { etag: 'etag-2' });
    await click(d.root, '[data-deck-back-to-it]');
    await spin();
    await d.settle();
    expect(d.title()).toBe('The garden door');
    await click(d.root, 'button[aria-label="Later"]');
    await spin();
    await d.settle();
    expect(d.title()).toBe('Oil the gate');
    await click(d.root, '[data-deck-undo-button]');
    await d.returns();
    await spin();
    await d.settle();
    expect(d.title()).toBe('The garden door');
  });

  it('the mark ends with the card: once the deck went on, the item opened again is an item like any other', async () => {
    const d = await deck();
    await backToIt(d);
    const daemon = d.table.runtime.connection.daemonId;
    expect(answeredNotice.cameBackTo(daemon, 'A1')).toBeDefined();
    await click(d.root, '[data-ask-onward]');
    await spin();
    expect(answeredNotice.cameBackTo(daemon, 'A1')).toBeUndefined();
  });

  it('a further line the machine refuses is told on that card, and the answered card does not come again at the end', async () => {
    const d = await deck();
    await backToIt(d);
    const refuse = refuseLater(d.table, { status: 409, code: 'closed' }, 'That did not go.');
    await d.line('And the frame too.');
    refuse();
    await spin(20);
    expect(d.root.querySelector('[data-ask-refused]')?.textContent).toContain('That did not go.');
    expect(d.title()).toBe('The garden door');
  });

  it('a further line refused after he went on is told by name on the card that stands, and the answered card does not come again', async () => {
    const d = await deck();
    await backToIt(d);
    const refuse = refuseLater(d.table, { status: 409, code: 'closed' }, 'That did not go.');
    await d.line('And the frame too.');
    await click(d.root, '[data-ask-onward]');
    refuse();
    await spin(20);
    expect(d.root.querySelector('[data-deck-notice]')?.textContent).toBe(
      'Your answer to “The garden door” was not taken. That did not go.',
    );
    expect(d.title()).toBe('Oil the gate');
  });

  it('typed words pass the card and a card skipped after them is the only one the end asks about', async () => {
    const { root, line, leaves, settle } = await deck();
    await line('Green, please.');
    await leaves();
    await spin();
    await settle();
    await click(root, '[data-ask-more]');
    await click(document.body, { text: 'Skip' });
    await spin();
    await settle();
    expect(root.querySelector('[data-deck-done] h2')?.textContent).toBe('You skipped 1. Look at it again?');
  });
});
