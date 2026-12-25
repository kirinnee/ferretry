import { describe, expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { BARE_FERRET_ID, cleanFerretName, ferretNamed, ferretWho } from '../../contract/ferret-words.ts';
import {
  decideMoney,
  MONEY_UNKNOWN_GRACE_MS,
  type MoneyInput,
  type MoneySession,
} from '../../daemon/lib/rounds/money.ts';
import { moneyWorld } from '../support/money-world.ts';

const run = { task: 'F12', generation: 1, project: 'invented-project', startedAt: 100 };
const other = { task: 'F99', generation: 1, project: 'invented-project', startedAt: 100 };
const limits = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
const ID = 'my2374dk-49177e34';
const input = (patch: Partial<MoneyInput> = {}): MoneyInput => ({
  run,
  runs: [run, other],
  sessions: [],
  limits,
  now: 1000,
  day: { startMs: 0, endMs: 10_000 },
  start: true,
  unknownForMs: 0,
  next: 'lead',
  ...patch,
});
const unread = (patch: Partial<MoneySession> = {}): MoneySession => ({
  id: ID,
  ...other,
  startedAt: 100,
  endedAt: null,
  live: true,
  unknown: 'Not read yet: its transcript is queued for the background reader.',
  notReadYet: true,
  ...patch,
});
const sentenceOf = (patch: Partial<MoneyInput>): string => {
  const result = decideMoney(input(patch));
  if (result.kind === 'allow') throw new Error('expected a refusal');
  return result.sentence;
};

describe('a ferret named in a money sentence is named by its call name, never by a bare id', () => {
  test('the call name, in plain words', () => {
    expect(sentenceOf({ sessions: [unread({ name: 'peggie' })] })).toBe(
      'No new ferret may start until spend is known. We do not know yet what peggie has spent. We check again by ourselves.',
    );
  });

  test('no name known: the id in backticks', () => {
    expect(sentenceOf({ sessions: [unread()] })).toBe(
      `No new ferret may start until spend is known. We do not know yet what \`${ID}\` has spent. We check again by ourselves.`,
    );
  });

  test('the five-minute stop names it the same way', () => {
    const words = sentenceOf({ sessions: [unread({ name: 'peggie', ...run })], unknownForMs: MONEY_UNKNOWN_GRACE_MS });
    expect(words).toBe('Stopped: for five minutes we could not find out what peggie has spent.');
    expect(sentenceOf({ sessions: [unread(run)], unknownForMs: MONEY_UNKNOWN_GRACE_MS, start: false })).not.toMatch(
      BARE_FERRET_ID,
    );
  });

  test('a ferret that left the run with no final figure: nobody reads it again, so no "yet" and no "we check again"', () => {
    const closed = unread({
      ...run,
      closed: true,
      live: false,
      endedAt: 500,
      unknown: 'The final spend is not known.',
      notReadYet: undefined,
      usdMicros: undefined,
    });
    expect(sentenceOf({ sessions: [{ ...closed, name: 'peggie' }] })).toBe(
      'We could not find out what peggie spent before it ended. This task can start new ferrets again after midnight.',
    );
    expect(sentenceOf({ sessions: [closed] })).toContain(`We could not find out what \`${ID}\` spent before it ended.`);
    const answer = decideMoney(input({ sessions: [closed] }));
    expect(answer.kind === 'allow' ? answer : answer.refusal, 'nothing passes before midnight').toEqual({
      kind: 'unknown',
    });
    // Beside a ferret that is only not read yet, the one that left is the answer: it holds the longest.
    const both = sentenceOf({ sessions: [unread({ name: 'nova' }), { ...closed, name: 'peggie' }] });
    expect(both).toContain('peggie');
    expect(both).not.toContain('We check again');
  });

  test('a note that is not about being unread keeps its words, after the name', () => {
    expect(
      sentenceOf({
        sessions: [
          unread({ name: 'peggie', unknown: 'Its transcript has only been read in part.', notReadYet: undefined }),
        ],
      }),
    ).toBe(
      'No new ferret may start until spend is known. peggie: Its transcript has only been read in part. We check again by ourselves.',
    );
  });

  test('several ferrets are named together', () => {
    const two = [unread({ name: 'peggie' }), unread({ id: 'my1111aa-0123abcd', name: 'nova' })];
    expect(sentenceOf({ sessions: two })).toBe(
      'No new ferret may start until spend is known. We do not know yet what peggie and nova have spent. We check again by ourselves.',
    );
    for (const words of ['transcript', 'reader', 'membership'])
      expect(sentenceOf({ sessions: two })).not.toContain(words);
  });

  test('no sentence of any of these carries a bare id', () => {
    const all = [
      sentenceOf({ sessions: [unread()] }),
      sentenceOf({ sessions: [unread({ name: 'peggie' })] }),
      sentenceOf({ sessions: [unread()], unknownForMs: MONEY_UNKNOWN_GRACE_MS }),
    ];
    for (const words of all) expect(words).not.toMatch(BARE_FERRET_ID);
    expect(ferretWho(undefined, ID)).toBe(`\`${ID}\``);
    expect(ferretWho('  ', ID)).toBe(`\`${ID}\``);
  });
});

test('the service reads the call name of a member from Ferrets and says it', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.1);
  w.spends.delete('builder');
  const answer = await w.money.admit({
    ferret: 'helper',
    run: { task: w.run.task, generation: w.run.generation },
    by: 'start',
    signal: new AbortController().signal,
  });
  expect(answer.allow).toBe(false);
  const words = answer.allow === false ? (answer.sentence ?? '') : '';
  expect(words).toContain(
    'We do not know yet what Invented has spent. Nothing was started. Start it again in a few minutes.',
  );
  expect(words).not.toMatch(BARE_FERRET_ID);
});

describe('t: a call name is cleaned and cut before a sentence carries it', () => {
  test('hidden characters are made visible, white space is one space, quotes cannot close the quotes, 40 visible characters at most', () => {
    expect(ferretWho('  Maple\n\tTwo  ', 'x-0')).toBe('Maple Two');
    expect(cleanFerretName('Ma\u202Eple')).toBe('Ma\\u202eple');
    expect(cleanFerretName('say "yes" now')).toBe("say 'yes' now");
    const long = cleanFerretName('This name is a whole sentence that keeps going and going and going on');
    expect([...long]).toHaveLength(41);
    expect(long.endsWith('…')).toBe(true);
    // A name of nothing but hidden characters is shown as what it is, never as an empty name.
    expect(ferretWho('\u200b', ID)).toBe('\\u200b');
    expect(ferretWho('   ', ID)).toBe(`\`${ID}\``);
  });
  test('the passkey form names the name in quotes AND the id: two ferrets of one name stay two', () => {
    expect(ferretNamed('Maple', 'my2-aaaaaaaa')).toBe('"Maple" (`my2-aaaaaaaa`)');
    expect(ferretNamed('Maple', 'my2-bbbbbbbb')).toBe('"Maple" (`my2-bbbbbbbb`)');
    expect(ferretNamed(undefined, 'my2-aaaaaaaa')).toBe('`my2-aaaaaaaa`');
    expect(
      ferretNamed('A sentence of its own, with "quotes" and \u202Ehidden marks that goes on for long', 'my2-c'),
    ).toBe('"A sentence of its own, with \'quotes\' and…" (`my2-c`)');
  });
});
