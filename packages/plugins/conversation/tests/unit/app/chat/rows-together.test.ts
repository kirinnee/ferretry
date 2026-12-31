import { expect, test } from 'bun:test';
import type { ObjectView } from '@ferretry/app';
import { rowsTogether, TOGETHER_MS } from '../../../../app/chat/rows-together.ts';
import { nextTurn, pageClock } from '../../../support/app/page-clock.ts';

const clock = pageClock();
const log = (rows: readonly string[], patch: Partial<ObjectView> = {}): ObjectView => ({
  id: 'conversation:invented',
  generation: 0,
  status: 'live',
  value: [...rows],
  version: { epoch: 1, seq: rows.length },
  asOf: 0,
  more: false,
  gaps: [],
  ...patch,
});
const rig = () => {
  const draws: unknown[] = [];
  let held: ObjectView | undefined;
  const rows = rowsTogether(
    () => held,
    object => draws.push(object.status === 'live' ? object.value : object.status),
  );
  const comes = (object: ObjectView): void => {
    held = object;
    rows.heard();
  };
  return { draws, comes, stop: rows.stop };
};

test('the first row is drawn at once, those that follow it closely in one more draw, and none is lost', async () => {
  const { draws, comes } = rig();
  comes(log(['a']));
  expect(draws).toEqual([['a']]);
  comes(log(['a', 'b']));
  comes(log(['a', 'b', 'c']));
  comes(log(['a', 'b', 'c', 'd']));
  expect(draws).toEqual([['a']]);
  await clock.wait(TOGETHER_MS);
  expect(draws).toEqual([['a'], ['a', 'b', 'c', 'd']]);
  // A row that comes later than that is drawn at once again.
  await clock.wait(TOGETHER_MS);
  comes(log(['a', 'b', 'c', 'd', 'e']));
  expect(draws).toHaveLength(3);
});

test('rows that never stop coming are drawn again and again meanwhile', async () => {
  const { draws, comes } = rig();
  const rows: string[] = [];
  for (let turn = 0; turn < 20; turn += 1) {
    rows.push(String(turn));
    comes(log([...rows]));
    await clock.wait(TOGETHER_MS / 2);
  }
  expect(draws.length).toBeGreaterThanOrEqual(8);
  expect(draws.length).toBeLessThan(20);
});

test.each([
  ['the log is gone', log([], { status: 'gone', value: undefined })],
  ['the link is lost', log(['a', 'b'], { status: 'stale' })],
  ['another log takes its place', log(['x'], { generation: 1 })],
  ['its rows are counted anew', log(['x'], { version: { epoch: 2, seq: 1 } })],
])('%s: said at once, and what waited is not drawn after it', async (_name, next) => {
  const { draws, comes } = rig();
  comes(log(['a']));
  comes(log(['a', 'b']));
  comes(next);
  expect(draws).toEqual([['a'], next.status === 'live' ? next.value : next.status]);
  await clock.wait(TOGETHER_MS * 2);
  expect(draws).toHaveLength(2);
});

test('a draw that takes longer than the wait is not followed by one for each row', async () => {
  const draws: unknown[] = [];
  let held: ObjectView | undefined;
  const clockNow = performance.now.bind(performance);
  let slow = 0;
  performance.now = () => clockNow() + slow; // the page clock puts the real one back after the test
  const rows = rowsTogether(
    () => held,
    object => {
      draws.push(object.value);
      // What React does: the draw itself comes at the end of the turn, and here it is a slow one.
      queueMicrotask(() => {
        slow += TOGETHER_MS * 2;
      });
    },
  );
  const comes = (object: ObjectView): void => {
    held = object;
    rows.heard();
  };
  comes(log(['a']));
  await nextTurn();
  comes(log(['a', 'b']));
  comes(log(['a', 'b', 'c']));
  expect(draws).toEqual([['a']]);
  await clock.wait(TOGETHER_MS);
  expect(draws).toEqual([['a'], ['a', 'b', 'c']]);
});

test('nothing is drawn once the chat has left', async () => {
  const { draws, comes, stop } = rig();
  comes(log(['a']));
  comes(log(['a', 'b']));
  stop();
  await clock.wait(TOGETHER_MS * 2);
  expect(draws).toEqual([['a']]);
});
