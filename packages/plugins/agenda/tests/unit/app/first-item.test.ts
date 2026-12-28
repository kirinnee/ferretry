/**
 * THE FIRST ITEM (`lib/first-item.ts`): the one a ferret's page opens by itself is the first the list draws, and whether it may open now is
 * one pure decision. Made-up items only.
 */
import { describe, expect, test } from 'bun:test';
import {
  askMayOpen,
  arriving,
  LEAVING_MS,
  leavingFor,
  markSpoken,
  resetSpoken,
  WAIT_FOR_LIST_MS,
  firstItem,
  forgetOpenedByItself,
  markOpenedByItself,
  oldestFirst,
  openedByItself,
} from '../../../app/lib/first-item.ts';
import { groupAsks } from '../../../app/lib/group-asks.ts';
import { row } from '../../support/app/ask-world.ts';

const at = (minute: number) => `2026-12-09T10:${String(minute).padStart(2, '0')}:00.000Z`;
const mine = (n: number, over: Parameters<typeof row>[1] = {}) => row(n, { from: 'ferret-1', at: at(n), ...over });

describe('the first item', () => {
  test('is the first the list draws: questions before Got its, urgent first, then the one that waited longest', () => {
    const rows = [
      mine(1, { type: 'notice', noticeAs: 'counts' }),
      mine(2, { urgency: 1 }),
      mine(3, { urgency: 5 }),
      mine(4, { urgency: 1 }),
    ];
    expect(oldestFirst(rows).map(each => each.id)).toEqual(['A3', 'A2', 'A4', 'A1']);
    expect(firstItem(groupAsks(rows))?.id).toBe('A3');
    // The list and the first item can never disagree: the list draws exactly this order.
    expect(oldestFirst(groupAsks(rows)[0]?.rows ?? []).map(each => each.id)[0]).toBe(firstItem(groupAsks(rows))?.id);
  });

  test('is nothing while nothing needs them: a new answer, a notice for information, Later and a wait on a ferret do not count', () => {
    const rows = [
      mine(1, { type: 'notice', noticeAs: 'info' }),
      mine(2, { waiting: 'snoozed' }),
      mine(3, { waiting: 'ferret' }),
      mine(4, { type: 'agenda', waiting: 'ferret' }),
    ];
    expect(firstItem(groupAsks(rows))).toBeUndefined();
    expect(firstItem(groupAsks([]))).toBeUndefined();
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
  test('is the same one when its page comes again at once (drawn anew under an item), and a new one after the ferret was left', async () => {
    resetSpoken();
    expect(arriving('m/f')).toBe(false);
    markSpoken('m/f');
    leavingFor('m/f');
    expect(arriving('m/f'), 'the page came back within a moment').toBe(true);
    leavingFor('m/f');
    await new Promise(resolve => setTimeout(resolve, LEAVING_MS + 100));
    expect(arriving('m/f'), 'left for longer: a fresh opening').toBe(false);
    resetSpoken();
  });

  test('is still the same opening ten seconds on, while an item of the ferret stands on the screen and its chat page is down', async () => {
    resetSpoken();
    let here = true;
    markSpoken('m/g');
    leavingFor('m/g', () => here);
    await new Promise(resolve => setTimeout(resolve, LEAVING_MS * 2 + 200));
    expect(arriving('m/g'), 'the item still stands: the chat comes back as the chat').toBe(true);
    here = false;
    leavingFor('m/g', () => here);
    await new Promise(resolve => setTimeout(resolve, LEAVING_MS + 100));
    expect(arriving('m/g'), 'gone elsewhere: forgotten').toBe(false);
    resetSpoken();
  });
});
