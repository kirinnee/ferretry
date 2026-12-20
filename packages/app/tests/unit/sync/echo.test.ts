import { expect, test } from 'bun:test';
import { EchoLedger } from '../../../src/sync/echo.ts';

test('an action is drawn at once, keyed by its request id, and the same id twice is one entry', () => {
  let now = 100;
  const ledger = new EchoLedger(() => now);
  const seen: number[] = [];
  ledger.subscribe(() => seen.push(ledger.entries().length));
  const first = ledger.begin('r1', 'send', 'ferret-a', 'hello');
  now = 200;
  expect(ledger.begin('r1', 'send', 'ferret-a', 'other')).toBe(first);
  ledger.begin('r2', 'stop', 'ferret-b');
  expect(first).toEqual({
    requestId: 'r1',
    kind: 'send',
    target: 'ferret-a',
    body: 'hello',
    state: 'pending',
    madeAt: 100,
  });
  expect(ledger.forTarget('ferret-a')).toHaveLength(1);
  expect(ledger.entries().map(entry => entry.requestId)).toEqual(['r1', 'r2']);
  expect(seen).toEqual([1, 2]);
});

test('an answer settles it; the daemon showing the act confirms it away; an unknown id changes nothing', () => {
  const ledger = new EchoLedger(() => 0);
  ledger.begin('r1', 'approval', 'ap-1');
  ledger.begin('r2', 'send', 'ferret-a');
  ledger.settle('r1', 'accepted');
  ledger.settle('r2', { failed: 'the ferret has ended' });
  ledger.settle('nope', 'accepted');
  expect(ledger.entries().map(entry => [entry.state, entry.reason])).toEqual([
    ['accepted', undefined],
    ['failed', 'the ferret has ended'],
  ]);
  ledger.confirm('r1');
  ledger.confirm('nope');
  ledger.dismiss('r2');
  expect(ledger.entries()).toEqual([]);
});

test('a link lost under a pending action leaves it unknown, and nothing is ever replayed by the ledger', () => {
  const ledger = new EchoLedger(() => 0);
  let heard = 0;
  const stop = ledger.subscribe(() => (heard += 1));
  ledger.begin('r1', 'send', 'ferret-a');
  ledger.begin('r2', 'send', 'ferret-a');
  ledger.settle('r2', 'accepted');
  ledger.linkLost();
  expect(ledger.entries().map(entry => entry.state)).toEqual(['unknown', 'accepted']);
  const before = heard;
  ledger.linkLost();
  expect(heard).toBe(before);
  stop();
  ledger.begin('r3', 'stop', 'x');
  expect(heard).toBe(before);
  expect(Object.keys(ledger).includes('send')).toBe(false);
});
