/** When a Claude Code update is said to have made every start larger: what is compared, what proves nothing, and the words. */
import { describe, expect, test } from 'bun:test';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { instantFromEpochMs } from '@ferretry/std';
import { type StartSizeFile, StartSizeFileSchema } from '../../../contract/start-size.ts';
import {
  isDue,
  largerStart,
  largerStartWords,
  startSizeFor,
  withStart,
} from '../../../daemon/features/start-size/rule.ts';

const at = (minute: number) => instantFromEpochMs(Date.UTC(2026, 11, 20, 9, minute));
const installed = (version: string, minute = 0, build = 1) => ({ version, build, at: at(minute) });
const ferrets = { next: 0 };
const counted = (file: StartSizeFile, group: string, ...tokens: number[]): StartSizeFile =>
  tokens.reduce((into, size) => {
    ferrets.next += 1;
    return withStart(into, { ferret: `f${String(ferrets.next)}`, group, tokens: size });
  }, file);

const first = (...tokens: number[]) => counted(startSizeFor(undefined, installed('1.0')), 'lead', ...tokens);
const updated = (was: StartSizeFile, ...tokens: number[]) =>
  counted(startSizeFor(was, installed('1.1', 30)), 'lead', ...tokens);

describe('an update', () => {
  test('that adds more than 3,000 tokens to every start is found, by the smallest start of each version', () => {
    const file = updated(first(20_500, 20_000, 31_000), 40_000, 24_000, 23_001);
    expect(largerStart(file)).toEqual({ version: '1.1', before: '1.0', tokens: 3_001 });
    expect(StartSizeFileSchema.safeParse(file).success).toBe(true);
  });

  test('that adds 3,000 or less, or takes away, is not', () => {
    expect(largerStart(updated(first(20_000, 20_000, 20_000), 23_000, 23_000, 23_000))).toBeUndefined();
    expect(largerStart(updated(first(20_000, 20_000, 20_000), 9_000, 9_000, 9_000))).toBeUndefined();
  });

  test('is not judged before three starts of each version', () => {
    expect(largerStart(updated(first(20_000, 20_000, 20_000), 30_000, 30_000))).toBeUndefined();
    expect(largerStart(updated(first(20_000, 20_000), 30_000, 30_000, 30_000))).toBeUndefined();
    expect(largerStart(first(20_000, 20_000, 20_000))).toBeUndefined();
  });

  test('is judged only between starts that can be compared, and by the group with the most of them', () => {
    const was = counted(first(20_000, 20_000, 20_000), 'helper', 10_000, 10_000, 10_000);
    const other = counted(startSizeFor(was, installed('1.1', 30)), 'new servers', 40_000, 40_000, 40_000);
    expect(largerStart(other)).toBeUndefined();
    const both = counted(counted(other, 'lead', 29_000, 29_000, 29_000), 'helper', 15_000, 15_000, 15_000, 15_000);
    expect(largerStart(both)?.tokens).toBe(5_000);
  });

  test('is said once', () => {
    const file = updated(first(20_000, 20_000, 20_000), 30_000, 30_000, 30_000);
    expect(largerStart({ ...file, told: true })).toBeUndefined();
  });
});

describe('what the file keeps', () => {
  test('the same version and build: the very file, so nothing is written for nothing', () => {
    const file = first(20_000);
    expect(startSizeFor(file, installed('1.0', 50))).toBe(file);
  });

  test('a version with too few starts is passed over, and the one before it stays', () => {
    const short = updated(first(20_000, 20_000, 20_000), 21_000);
    const third = startSizeFor(short, installed('1.2', 40));
    expect(third.before?.version).toBe('1.0');
    expect(third.now).toEqual({ version: '1.2', since: at(40), groups: [] });
    // Going back to 1.0 compares it with nothing: a version is no update of itself.
    expect(startSizeFor(short, installed('1.0', 40)).before).toBeUndefined();
  });

  test('a new build of Ferretry forgets both versions: nobody can say whose change it was', () => {
    const file = startSizeFor(first(20_000, 20_000, 20_000), installed('1.1', 30, 2));
    expect(file.before).toBeUndefined();
    expect(startSizeFor(first(20_000), installed('1.0', 30, 2)).now.groups).toEqual([]);
  });

  test('a ferret counts once, and only when it was made after the version was seen', () => {
    const file = startSizeFor(first(20_000, 20_000, 20_000), installed('1.1', 30));
    expect(isDue(file, { id: 'x', createdAt: at(30) })).toBe(false);
    expect(isDue(file, { id: 'x', createdAt: at(31) })).toBe(true);
    const seen = withStart(file, { ferret: 'x', group: 'lead', tokens: 1 });
    expect(isDue(seen, { id: 'x', createdAt: at(31) })).toBe(false);
  });

  test('stays small: 64 groups and 200 ferrets, the oldest go', () => {
    let file = startSizeFor(undefined, installed('1.0'));
    for (let n = 0; n < 250; n += 1) file = counted(file, `g${String(n)}`, 1);
    expect(file.now.groups).toHaveLength(64);
    expect(file.now.groups.at(-1)?.key).toBe('g249');
    expect(file.counted).toHaveLength(200);
    expect(StartSizeFileSchema.safeParse(file).success).toBe(true);
  });
});

test('the notice fits an agenda notice, rounds what is an estimate, and says that nothing is to be done', () => {
  const words = largerStartWords({ version: '2.1.360', before: '2.1.353', tokens: 5_260 });
  expect(words.title.length).toBeLessThanOrEqual(NOTICE_TITLE_LENGTH);
  expect(words.why.length).toBeLessThanOrEqual(NOTICE_LINE_LENGTH);
  expect(words.why).toBe('About 5,500 tokens more with every start since version 2.1.360.');
  expect(words.context).toStartWith('The version before was 2.1.353. ');
  expect(words.context).toContain('you need do nothing');
});

test('the notice is understandable and whole with the longest names of two versions that are kept', () => {
  const [version, before] = [`9.${'1'.repeat(62)}`, `8.${'1'.repeat(62)}`];
  const words = largerStartWords({ version, before, tokens: 999_999_999 });
  checkNoticeWords(words);
  expect(words.why).toContain(version);
  expect(words.context).toContain(before);
});
