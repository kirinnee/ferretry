import { expect, test } from 'bun:test';
import { exactCohorts } from '../../../daemon/lib/attempts/exact-cohorts.ts';

const sends = (...ids: string[]) => ids.map(sendId => ({ sendId, ready: true }));
const record = (recordId: string, ...sendIds: string[]) => ({ recordId, sendIds });

test('one record proves a unique candidate; a group without a record has no verdict', () => {
  expect(exactCohorts(sends('a', 'b'), [record('r', 'b')])[0]!.assignment).toEqual(new Map([['b', 'r']]));
  expect(exactCohorts(sends('a', 'b'), [])).toEqual([]);
});

test('one record never chooses the oldest equal-word candidate; two distinct records prove both', () => {
  const one = exactCohorts(sends('a', 'b'), [record('r1', 'a', 'b')]);
  expect(one).toEqual([{ sendIds: ['a', 'b'], recordIds: ['r1'] }]);
  const two = exactCohorts(sends('a', 'b'), [record('r1', 'a', 'b'), record('r2', 'a', 'b')]);
  expect([...two[0]!.assignment!.keys()].sort()).toEqual(['a', 'b']);
  expect(new Set(two[0]!.assignment!.values()).size).toBe(2);
});

test('a proof available to only one send forces a complete compatible assignment', () => {
  const [group] = exactCohorts(sends('a', 'b'), [record('r1', 'a', 'b'), record('r2', 'a')]);
  expect(group!.assignment).toEqual(
    new Map([
      ['b', 'r1'],
      ['a', 'r2'],
    ]),
  );
});

test('a connected group with enough records but no complete assignment proves none', () => {
  const [group] = exactCohorts(sends('a', 'b', 'c'), [
    record('r1', 'a', 'b', 'c'),
    record('r2', 'c'),
    record('r3', 'c'),
  ]);
  expect(group!.sendIds).toEqual(['a', 'b', 'c']);
  expect(group!.recordIds).toHaveLength(3);
  expect(group!.assignment).toBeUndefined();
});

test('canonical duplicates stay one record even with different possible owners', () => {
  const [group] = exactCohorts(sends('a', 'b'), [record('same', 'a'), record('same', 'b')]);
  expect(group!.recordIds).toEqual(['same']);
  expect(group!.assignment).toBeUndefined();
});

test('an unanswered member holds the whole joined group until its answer is known', () => {
  const [group] = exactCohorts(
    [
      { sendId: 'a', ready: true },
      { sendId: 'b', ready: false },
    ],
    [record('r1', 'a', 'b'), record('r2', 'b')],
  );
  expect(group!.assignment).toBeUndefined();
});

test('independent groups do not withhold one another and foreign candidates do not count', () => {
  const result = exactCohorts(sends('a', 'b', 'c'), [
    record('r1', 'a', 'b', 'foreign'),
    record('r2', 'c'),
    record('foreign-only', 'foreign'),
  ]);
  expect(result).toHaveLength(2);
  expect(result[0]!.assignment).toBeUndefined();
  expect(result[1]!.assignment).toEqual(new Map([['c', 'r2']]));
});

test('a shared record connects through candidates to all the records in its group', () => {
  const [group] = exactCohorts(sends('a', 'b', 'c'), [
    record('r1', 'a', 'b'),
    record('r2', 'b', 'c'),
    record('r3', 'c'),
  ]);
  expect(group!.sendIds).toEqual(['a', 'b', 'c']);
  expect(group!.assignment!.size).toBe(3);
});

test('32 candidates can be proved together; 33 candidates receive no verdict', () => {
  for (const count of [32, 33]) {
    const candidates = sends(...Array.from({ length: count }, (_, at) => `s${at}`));
    const records = candidates.map((_, at) => record(`r${at}`, ...candidates.map(item => item.sendId)));
    const [group] = exactCohorts(candidates, records);
    expect(group!.assignment?.size).toBe(count === 32 ? 32 : undefined);
  }
});
