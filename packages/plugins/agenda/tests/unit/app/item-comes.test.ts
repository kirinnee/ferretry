/** MAY AN ITEM THAT COMES STAND UP NOW (`lib/item-comes.ts`): one pure decision, a row for each thing that keeps it down. */
import { describe, expect, test } from 'bun:test';
import { type ComingNow, GIVE_UP_MS, mayStandUp, QUIET_MS } from '../../../app/lib/item-comes.ts';

const now = (over: Partial<ComingNow> = {}): ComingNow => ({
  hidden: false,
  bare: true,
  busy: false,
  writing: false,
  reading: false,
  window: false,
  quietMs: QUIET_MS,
  sinceMs: 0,
  ...over,
});

describe('an item that comes while the person sits in the chat', () => {
  test('stands up when nothing was touched for five seconds', () => {
    expect(mayStandUp(now())).toBe('open');
  });

  test('is only the number over words or a file in the box, a call, an open window, another item, and a reader who scrolled up', () => {
    for (const each of [
      { writing: true },
      { busy: true },
      { window: true },
      { bare: false },
      { reading: true },
    ] satisfies Partial<ComingNow>[])
      expect(mayStandUp(now(each)), JSON.stringify(each)).toBe('number');
  });

  test('waits for the quiet, but not for ever: later it would come out of nowhere', () => {
    expect(mayStandUp(now({ quietMs: QUIET_MS - 1 }))).toBe('wait');
    expect(mayStandUp(now({ quietMs: QUIET_MS - 1, sinceMs: GIVE_UP_MS }))).toBe('number');
  });

  test('a page out of sight decides nothing, whatever stands on it', () => {
    expect(mayStandUp(now({ hidden: true, writing: true, sinceMs: GIVE_UP_MS }))).toBe('wait');
  });
});
