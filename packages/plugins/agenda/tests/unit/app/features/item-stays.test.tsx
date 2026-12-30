/**
 * MANY SHORT LINES, ONE AFTER THE OTHER, ALL FOR THE SAME ITEM: Send with words in the box answers the item and the page STAYS, so the next line belongs to
 * it too and arrives after the answer. Only a press on a button goes on by itself. Made-up content.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import { type ReactNode, useState } from 'react';
import type { AskRow } from '../../../../contract/index.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { Deck } from '../../../../app/features/deck/deck.tsx';
import { onwardTo } from '../../../../app/hooks/use-next-item.ts';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { peekKept, putKept } from '../../../../app/hooks/use-kept.ts';
import { moreWordsKey, TOO_OLD_FOR_MORE } from '../../../../app/lib/ask-answers.ts';
import { click, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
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
  answeredNotice.clear();
  globalThis.localStorage.clear();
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
const says = (root: ParentNode): string => root.querySelector('[data-ask-stays]')?.textContent ?? '';
const wayOn = (root: ParentNode): string => root.querySelector('[data-ask-onward]')?.textContent ?? '';
const answer = (text: string) => ({ etag: 'etag-1', reply: { type: 'words', text } });

describe('a typed answer', () => {
  it('stays on its item: two lines one right after the other are both of the first item, in that order', async () => {
    const { root, box, line, sent, posts, went } = await open();
    await line('Green, please.');
    await line('And the frame too.');
    await line('Not the hinges.');
    await spin();
    expect(sent()).toEqual([answer('Green, please.'), { more: 'And the frame too.' }, { more: 'Not the hinges.' }]);
    expect(new Set(posts().map(each => each.params?.id))).toEqual(new Set(['A1']));
    expect(new Set(posts().map(each => each.route))).toEqual(new Set(['POST /v1/agendas/:id/answer']));
    expect(box.draft).toBe('');
    expect(went).toEqual([]);
    expect(says(root)).toMatch(/^Sent to .+\.$/u);
  });

  it('the box is empty AT the press: a line typed while the first is still being kept is whole, and goes after it', async () => {
    const { root, box, type, send, sent, table } = await open();
    let store: () => void = () => undefined;
    const slow = new Promise<void>(resolve => (store = resolve));
    const put = table.backend.put.bind(table.backend);
    table.backend.put = async entry => {
      await slow;
      await put(entry);
    };
    await type('Green, please.');
    await interact(send);
    expect(box.draft).toBe('');
    await type('And the frame too.');
    await interact(send);
    expect([box.draft, sent().length]).toEqual(['', 0]);
    expect(says(root)).toBe('Sending…');
    store();
    await spin(20);
    expect(sent()).toEqual([answer('Green, please.'), { more: 'And the frame too.' }]);
  });

  it('where this device keeps nothing and the machine says no, both lines stand in the box again in their order, with why', async () => {
    const table = itemOf();
    table.backend.put = () => Promise.reject(new Error('private window'));
    let refuse: () => void = () => undefined;
    const held = new Promise<void>(resolve => (refuse = resolve));
    const no = (message: string, code: string) =>
      Promise.reject(Object.assign(new Error(message), { status: 409, code }));
    let asked = 0;
    table.world.daemon.routes = {
      // The answer first, then the line after it: this device sends them in the order they were written.
      'POST /v1/agendas/:id/answer': () => {
        asked += 1;
        return asked === 1 ? held.then(() => no('Not now.', 'refused')) : no('This item waits again.', 'not_answered');
      },
    };
    const { root, box, line, type } = await open(table);
    await line('Green, please.');
    await line('And the frame too.');
    await type('Not sent yet.');
    refuse();
    await spin(40);
    expect(root.querySelector('[data-ask-refused]')?.textContent).toContain('Not now.');
    expect(root.querySelector('[data-dock-stays]')).toBeNull();
    expect(box.draft).toBe('Green, please.\n\nAnd the frame too.\n\nNot sent yet.');
  });

  it('left while the first line is still being kept: both go to their own item, and the next page stays as it is', async () => {
    const { root, line, sent, posts, table } = await open();
    let store: () => void = () => undefined;
    const slow = new Promise<void>(resolve => (store = resolve));
    const put = table.backend.put.bind(table.backend);
    table.backend.put = async entry => {
      await slow;
      await put(entry);
    };
    await line('Green, please.');
    await line('And the frame too.');
    await click(root, '[data-ask-onward]');
    await page?.mounted.unmount();
    store();
    await spin(20);
    expect(sent()).toEqual([answer('Green, please.'), { more: 'And the frame too.' }]);
    expect(new Set(posts().map(each => each.params?.id))).toEqual(new Set(['A1']));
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

  it('one line leads on, by the title of the next item, and the next page says what was answered', async () => {
    const { root, line, went } = await open();
    expect(root.querySelector('[data-dock-stays]')).toBeNull();
    await line('Green, please.');
    await spin();
    expect(wayOn(root)).toBe('Next: Oil the gate');
    await click(root, '[data-ask-onward]');
    expect(went).toEqual(['Oil the gate']);
    expect(answeredNotice.snapshot()).toBe('Answered “The garden door”.');
  });

  it('with nothing left the line leads back to where the item was opened', async () => {
    const { root, line, went } = await open(itemOf(), null);
    await line('Green, please.');
    await spin();
    expect(wayOn(root)).toBe('Back to the agenda');
    await click(root, '[data-ask-onward]');
    expect(went).toEqual(['back']);
  });

  it('a picked field sent by the arrow stays with words beside it and goes on without', async () => {
    const pick = async (root: ParentNode): Promise<void> => {
      await interact(() => root.querySelector<HTMLInputElement>('label input')?.click());
      await spin();
    };
    const withWords = await open(itemOf(FORM));
    await pick(withWords.root);
    await withWords.line('But not before May.');
    await spin();
    expect(withWords.sent()).toEqual([
      { etag: 'etag-1', reply: { type: 'form', values: { bed: 'North' }, text: 'But not before May.' } },
    ]);
    expect(withWords.went).toEqual([]);
    await withWords.mounted.unmount();
    withWords.release();
    const alone = await open(itemOf(FORM));
    await pick(alone.root);
    await interact(alone.send);
    await spin();
    expect(alone.went).toEqual(['Oil the gate']);
  });

  it('an older form does the same: words beside the picks stay, the picks alone go on', async () => {
    const older = () => {
      const table = itemOf();
      table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'form' });
      const fields = [{ id: '1', type: 'one', label: 'Which bed?', options: [{ label: 'North' }, { label: 'South' }] }];
      table.world.daemon.routes = { 'GET /v1/ferrets/:ferretId/agenda/:id': () => ({ id: 'A1', fields }) };
      return table;
    };
    const withWords = await open(older());
    expect(withWords.send).toThrow('Fill in a field or write something first.');
    await withWords.line('Before May.');
    await withWords.line('The south one after.');
    await spin();
    expect(withWords.sent()).toEqual([
      expect.objectContaining({
        response: { kind: 'open-question', answer: '1. Which bed: (skipped)\n\nBefore May.' },
      }),
      { more: 'The south one after.' },
    ]);
    expect(withWords.went).toEqual([]);
    await withWords.mounted.unmount();
    withWords.release();
    const alone = await open(older());
    await interact(() => alone.root.querySelector<HTMLInputElement>('label input')?.click());
    await spin();
    await interact(alone.send);
    await spin();
    expect(alone.went).toEqual(['Oil the gate']);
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
    const { root, box, line, sent, table } = await open();
    table.world.daemon.answer = { status: 409, code: 'ask_changed', message: 'changed' } as never;
    await line('Green, please.');
    await spin(20);
    expect(root.querySelector('[data-dock-stays]')).toBeNull();
    expect(box.draft).toBe('Green, please.');
    table.world.daemon.answer = { status: 200 };
    await line('Green, please.');
    await spin();
    expect(sent()).toEqual([answer('Green, please.'), answer('Green, please.')]);
  });

  it('a question asked anew by the ferret is answered by the next line, not followed up', async () => {
    const { root, line, sent, table } = await open();
    await line('Green, please.');
    await spin();
    table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', title: 'The garden door', version: 2 });
    table.world.daemon.agendas.A1 = roundOf(COLOUR, { etag: 'etag-2' });
    await interact(table.world.changed);
    await spin(20);
    expect(root.querySelector('[data-dock-stays]')).toBeNull();
    await line('Dark green.');
    await spin();
    expect(sent().at(-1)).toEqual({ etag: 'etag-2', reply: { type: 'words', text: 'Dark green.' } });
  });
});

describe('a further line', () => {
  it('needs words, and says so', async () => {
    const { line, send, type } = await open();
    await line('Green, please.');
    await spin();
    expect(send).toThrow('Write something first.');
    await type('x'.repeat(2_050));
    expect(send).toThrow('2 characters too long');
  });

  it('that this device cannot keep stays in the box, and the page says why', async () => {
    const { root, box, line, table } = await open();
    await line('Green, please.');
    await spin();
    table.runtime.answers.post = () => Promise.reject(new Error('This device is full.'));
    await line('And the frame too.');
    await spin();
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe('This device is full.');
    expect(box.draft).toBe('And the frame too.');
  });

  it('that this computer does not know comes back into the box, with the reason, and the item stays answered', async () => {
    const { root, box, line, table } = await open();
    await line('Green, please.');
    await spin();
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
      title: () => root.querySelector('.fy-ask-head__words')?.textContent,
      key: async (name: string) => {
        await interact(() => {
          root.querySelector('[data-deck]')?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
        });
        await spin();
      },
    };
  };
  const wide = (): (() => void) => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('min-width'),
      addEventListener() {},
      removeEventListener() {},
    })) as never;
    return () => {
      window.matchMedia = before;
    };
  };

  it('the card stays for a further line, and the line under it leads to the next card', async () => {
    const { root, line, sent, title, leaves } = await deck();
    await line('Green, please.');
    await leaves();
    await line('And the frame too.');
    await spin();
    expect(sent()).toEqual([answer('Green, please.'), { more: 'And the frame too.' }]);
    expect(title()).toBe('The garden door');
    expect(wayOn(root)).toBe('Next: Oil the gate');
    await click(root, '[data-ask-onward]');
    await spin();
    expect(title()).toBe('Oil the gate');
  });

  for (const arrow of ['ArrowLeft', 'ArrowRight'])
    it(`${arrow} leads on from it too: nothing is put off and nothing counts as skipped`, async () => {
      const back = wide();
      try {
        const { root, line, sent, title, leaves, key, settle } = await deck();
        await line('Green, please.');
        await leaves();
        await spin();
        await key(arrow);
        expect(title()).toBe('Oil the gate');
        expect(sent()).toEqual([answer('Green, please.')]);
        await settle();
        await key('ArrowLeft');
        expect(root.querySelector('[data-deck-stay]')?.textContent).toBe('1 stays open.');
      } finally {
        back();
      }
    });

  it('a line refused after he went on is told, and the answered card does not come again', async () => {
    const { root, line, title, leaves, table } = await deck();
    await line('Green, please.');
    await leaves();
    await spin();
    const refuse = refuseLater(table, { status: 409, code: 'closed' }, 'That did not go.');
    await line('And the frame too.');
    await click(root, '[data-ask-onward]');
    refuse();
    await spin(20);
    expect(root.querySelector('[data-deck-notice]')?.textContent).toBe(
      'Your answer to “The garden door” was not taken. That did not go.',
    );
    expect(title()).toBe('Oil the gate');
  });
});
