import { expect, test } from 'bun:test';
import { EarlySends, type EarlySend } from '../../../../contract/early-sends.ts';
import { joinEarly } from '../../../../app/queue/join-early.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';

const AT = '2026-12-27T12:00:00.000Z';
const card = (sendId: string, over: Partial<EarlySend> = {}): EarlySend => ({
  sendId,
  daemonId: 'd1',
  ferretId: 'f1',
  message: 'The owner answered ^A1 (Pick): chose\nnow',
  at: AT,
  ...over,
});
const row = (sendId: string, over: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId,
  acceptedAt: AT,
  message: 'x',
  attachmentIds: [],
  fate: 'accepted',
  ...over,
});

test('a press stands at once: the card is a row on its way, nothing can be edited, cancelled or tried again from it', () => {
  const joined = joinEarly([], [card('deliver:an_a')]);
  expect(joined.landed).toEqual([]);
  expect(joined.rows).toHaveLength(1);
  expect(joined.rows[0]).toMatchObject({
    sendId: 'deliver:an_a',
    fate: 'accepted',
    message: 'The owner answered ^A1 (Pick): chose\nnow',
    outbox: { phase: 'sending', reason: 'on its way', early: true },
  });
});

test("confirmed: the machine's own row with the same id IS the card, so one: the card is landed and not drawn", () => {
  const real = row('deliver:an_a');
  const joined = joinEarly([real], [card('deliver:an_a')]);
  expect(joined.rows).toEqual([real]);
  expect(joined.landed).toEqual(['deliver:an_a']);
});

test('a second try goes under <id>~2, and a turn the answer was delivered inside names it: both are the same card', () => {
  expect(joinEarly([row('deliver:an_a~2')], [card('deliver:an_a')]).landed).toEqual(['deliver:an_a']);
  const inTurn = row('other', { queue: { state: 'delivered', stateAt: AT, revision: 1, deliveredAs: 'deliver:an_a' } });
  expect(joinEarly([inTurn], [card('deliver:an_a')]).landed).toEqual(['deliver:an_a']);
});

test('another id is another card: an_b does not take the card of an_a, nor a longer id that only starts like it', () => {
  const joined = joinEarly([row('deliver:an_b'), row('deliver:an_ab')], [card('deliver:an_a')]);
  expect(joined.landed).toEqual([]);
  expect(joined.rows.map(each => each.sendId)).toEqual(['deliver:an_b', 'deliver:an_ab', 'deliver:an_a']);
});

test('three presses on three items are three cards, in the order they were pressed', () => {
  const store = new EarlySends();
  store.put(card('deliver:an_1'));
  store.put(card('deliver:an_2'));
  store.put(card('deliver:an_3'));
  expect(joinEarly([], store.snapshot()).rows.map(each => each.sendId)).toEqual([
    'deliver:an_1',
    'deliver:an_2',
    'deliver:an_3',
  ]);
});

test('a ferret that is stopped says it waits until it runs, not "on its way" for ever', () => {
  const joined = joinEarly([], [card('deliver:an_a', { waits: 'waits until it runs' })]);
  expect(joined.rows[0]?.outbox?.reason).toBe('waits until it runs');
});

test('the store: the same send id replaces its card, remove takes it away, and the snapshot is one array until something changes', () => {
  const store = new EarlySends();
  let heard = 0;
  const stop = store.subscribe(() => (heard += 1));
  const empty = store.snapshot();
  expect(store.snapshot()).toBe(empty);
  store.put(card('deliver:an_a'));
  store.put(card('deliver:an_a', { message: 'again' }));
  expect(store.snapshot().map(each => each.message)).toEqual(['again']);
  store.remove('deliver:an_zzz');
  expect(heard).toBe(2);
  store.remove('deliver:an_a');
  expect(store.snapshot()).toEqual([]);
  stop();
  store.put(card('deliver:an_a'));
  expect(heard).toBe(3);
});
