/**
 * THE FIRST ITEM (`lib/first-item.ts`): the one a ferret's page opens by itself is the first the list draws, and whether it may open now is
 * one pure decision. Made-up items only.
 */
import { describe, expect, test } from 'bun:test';
import {
  askMayOpen,
  arriving,
  leaving,
  markSpoken,
  resetSpoken,
  WAIT_FOR_LIST_MS,
  forgetOpenedByItself,
  markOpenedByItself,
  oldestFirst,
  openedByItself,
} from '../../../app/lib/first-item.ts';
import { ferretItems, ferretOrder } from '../../../app/lib/ferret-order.ts';
import { itemPlace } from '../../../app/lib/item-steps.ts';
import { nextItem } from '../../../app/lib/next-item.ts';
import { row } from '../../support/app/ask-world.ts';

const at = (minute: number) => `2026-12-09T10:${String(minute).padStart(2, '0')}:00.000Z`;
const mine = (n: number, over: Parameters<typeof row>[1] = {}) => row(n, { from: 'ferret-1', at: at(n), ...over });

const first = (rows: readonly ReturnType<typeof mine>[], refusals: readonly { itemId: string }[] = []) =>
  ferretItems(rows, 'ferret-1', 'needs', refusals)[0];

describe('the first item', () => {
  test('is the first the list draws: questions before Got its, urgent first, then the one that waited longest', () => {
    const rows = [
      mine(1, { type: 'notice', noticeAs: 'counts' }),
      mine(2, { urgency: 1 }),
      mine(3, { urgency: 3 }),
      mine(4, { urgency: 1 }),
    ];
    expect(oldestFirst(rows).map(each => String(each.id))).toEqual(['A3', 'A2', 'A4', 'A1']);
    expect(String(first(rows)?.id)).toBe('A3');
  });

  test('is number 1 of the count, and the next items follow in the same row, in whatever order the machine gave the list', () => {
    const rows = [
      mine(4),
      mine(3, { type: 'notice', noticeAs: 'counts' }),
      mine(2),
      mine(1),
      row(5, { from: 'ferret-2' }),
    ];
    const order = ferretItems(rows, 'ferret-1', 'needs', []).map(each => String(each.id));
    expect(order).toEqual(['A1', 'A2', 'A4', 'A3']);
    expect(order.map(id => itemPlace(rows, id, [], 'ferret-1')?.at)).toEqual([1, 2, 3, 4]);
    expect(order.map(id => String(nextItem(rows, id, [], 'ferret-1')?.id))).toEqual(['A2', 'A4', 'A3', 'A1']);
    // What the machine did not take stands first everywhere.
    const refusals = [{ itemId: 'A4' }];
    expect(String(first(rows, refusals)?.id)).toBe('A4');
    expect(itemPlace(rows, 'A4', refusals, 'ferret-1')?.at).toBe(1);
    expect(ferretOrder(rows.slice(0, 1), refusals)).toHaveLength(1);
  });

  test('what he skipped is no next item, and the item he stands on keeps its place', () => {
    const rows = [mine(1), mine(2), mine(3)];
    const next = (id: string, ...skipped: string[]) =>
      nextItem(rows, id, [], 'ferret-1', new Set(skipped))?.id as string | undefined;
    expect(next('A1', 'A2')).toBe('A3');
    expect(next('A2', 'A2')).toBe('A3');
    expect(next('A3', 'A1', 'A3')).toBe('A2');
    expect(next('A3', 'A1', 'A2', 'A3')).toBeUndefined();
  });

  test('is nothing while nothing needs them: a new answer, a notice for information, Later and a wait on a ferret do not count', () => {
    const rows = [
      mine(1, { type: 'notice', noticeAs: 'told' }),
      mine(2, { waiting: 'snoozed' }),
      mine(3, { waiting: 'ferret' }),
      mine(4, { type: 'agenda', waiting: 'ferret', gotIt: 'first' }),
    ];
    expect(first(rows)).toBeUndefined();
    expect(first([])).toBeUndefined();
  });
});

const base = {
  done: false,
  settled: true,
  bare: true,
  busy: false,
  touched: false,
  editing: false,
  hidden: false,
  item: mine(1),
  waitedMs: 0,
};

describe('whether it may open now', () => {
  test('opens when the list is real, nothing was touched, the address is bare and something needs them', () => {
    expect(askMayOpen(base)).toBe('open');
  });
  test('waits for a list that is not real yet (held on this device, failed, not read) and never opens from it', () => {
    expect(askMayOpen({ ...base, settled: false })).toBe('wait');
  });
  test('waits while the page is out of sight, and opens when it is in front and nothing was touched', () => {
    expect(askMayOpen({ ...base, hidden: true })).toBe('wait');
  });
  test('is the chat for good once something was pressed, typed or scrolled, or the caret stands in a box', () => {
    expect(askMayOpen({ ...base, touched: true })).toBe('chat');
    expect(askMayOpen({ ...base, editing: true })).toBe('chat');
  });
  test('is the chat for good when the address names something, or a call or dictation runs', () => {
    expect(askMayOpen({ ...base, bare: false })).toBe('chat');
    expect(askMayOpen({ ...base, busy: true })).toBe('chat');
  });
  test('is the chat for good when the real list has nothing that needs them: an item that comes later opens nothing', () => {
    expect(askMayOpen({ ...base, item: undefined })).toBe('chat');
  });
  test('is the chat for good when the machine’s own list took longer than three seconds: the person is reading by then', () => {
    expect(askMayOpen({ ...base, waitedMs: WAIT_FOR_LIST_MS })).toBe('open');
    expect(askMayOpen({ ...base, waitedMs: WAIT_FOR_LIST_MS + 1 })).toBe('chat');
    expect(askMayOpen({ ...base, settled: false, waitedMs: WAIT_FOR_LIST_MS + 1 })).toBe('chat');
  });
  test('has said its word once: nothing happens again for this opening of the ferret', () => {
    expect(askMayOpen({ ...base, done: true })).toBe('chat');
  });
});

describe('an item that opened by itself', () => {
  test('is remembered for its own page until it is forgotten', () => {
    expect(openedByItself('A1')).toBe(false);
    markOpenedByItself('A1');
    expect(openedByItself('A1')).toBe(true);
    forgetOpenedByItself('A1');
    expect(openedByItself('A1')).toBe(false);
  });
});

describe('the opening of a ferret', () => {
  test('is the same one when its page comes again at once, or after ten seconds, under an item; a new one only after the ferret was left', () => {
    resetSpoken();
    expect(arriving('m/f')).toBe(false);
    markSpoken('m/f');
    leaving('m/f', () => true);
    expect(arriving('m/f'), 'the page was taken down while the address was still the ferret’s (an item over it)').toBe(
      true,
    );
    leaving('m/f', () => false);
    expect(arriving('m/f'), 'the person went elsewhere: a fresh opening').toBe(false);
    resetSpoken();
  });

  test('forgets every other ferret when a page comes for one: who went from an item straight to another ferret opens the first one afresh later', () => {
    resetSpoken();
    markSpoken('m/a');
    markSpoken('m/b');
    expect(arriving('m/b')).toBe(true);
    expect(arriving('m/a'), 'a page that came for b forgot a').toBe(false);
    resetSpoken();
  });
});
