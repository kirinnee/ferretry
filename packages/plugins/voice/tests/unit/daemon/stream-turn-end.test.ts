import { describe, expect, test } from 'bun:test';
import { HeldWords, TURN_MAX_SAMPLES, joinHeld, looksUnfinished } from '../../../daemon/lib/stream/turn-end.ts';

describe('looksUnfinished: the words stopped mid-sentence', () => {
  test.each([
    'Our budget for dinner is',
    'I want to',
    'check the logs and',
    'move it into a YAML file,',
    'so um',
    'wait...',
    'and then —',
    'Our budget for dinner is.',
    'Who should I send it to...',
    'What room did you leave the charger in…',
    'Should I send it to the…?',
    'Should I send it to the...?',
    'Should I send it to the…?”',
    'Should I send it to the...?!',
  ])('%s is unfinished', text => {
    expect(looksUnfinished(text)).toBe(true);
  });

  test.each([
    'Can you rebase the PR?',
    'Open session.ts and look at it.',
    'please check the build',
    'merge it',
    'fix that',
    'do this.',
    '',
  ])('%s is finished', text => {
    expect(looksUnfinished(text)).toBe(false);
  });

  test.each([
    'What room did you leave the charger in?',
    'Who should I send it to?',
    'Is that what you wanted to talk about?!',
    'Stop right there and!',
    'Which room is the charger in?"',
    'Who should I send it to?)',
    "What did she say to 'wait for the'?'",
  ])('%s ends on a question or exclamation mark: finished whatever its last word is', text => {
    expect(looksUnfinished(text)).toBe(false);
  });
});

describe('joinHeld: one message from the held words and what came next', () => {
  test("the continuation loses the decoder's capital", () => {
    expect(joinHeld('Our budget for dinner is', 'Thirty dollars for both of us.')).toBe(
      'Our budget for dinner is thirty dollars for both of us.',
    );
  });
  test('after a finished sentence the next one keeps its capital', () => {
    expect(joinHeld('Check the logs.', 'Then rebase.')).toBe('Check the logs. Then rebase.');
  });
  test("an engine's dots at a pause (TinyASR writes them) are gone once the sentence goes on, and are held as open before", () => {
    expect(looksUnfinished('Dinner is ready...')).toBe(true);
    expect(joinHeld('Dinner is...', 'Ready in ten minutes.')).toBe('Dinner is ready in ten minutes.');
    expect(joinHeld('Dinner is …', 'Ready.')).toBe('Dinner is ready.');
    expect(joinHeld('Look at v1...v2 first.', 'Then rebase.')).toBe('Look at v1...v2 first. Then rebase.');
  });
  test('"I" stays capital', () => {
    expect(joinHeld('Tell them that', "I'm late.")).toBe("Tell them that I'm late.");
    expect(joinHeld('Tell them that', 'I will.')).toBe('Tell them that I will.');
  });
});

describe('HeldWords: when unfinished words are held, and when they must go', () => {
  const live = { muted: false, capped: false };
  test('unfinished words are held; finished ones are not', () => {
    const held = new HeldWords();
    expect(held.holds('our budget for dinner is', 1_000, live)).toBe(true);
    expect(held.holds('please check the build', 1_000, live)).toBe(false);
  });
  test('mute and the turn cap send whatever the last word is', () => {
    const held = new HeldWords();
    expect(held.holds('and', 1_000, { muted: true, capped: false })).toBe(false);
    expect(held.holds('and', 1_000, { muted: false, capped: true })).toBe(false);
  });
  test('a chain that outgrows the turn cap is sent as it is', () => {
    const held = new HeldWords();
    held.hold('and', 1, 0, TURN_MAX_SAMPLES - 500, 0);
    expect(held.holds('and and', 1_000, live)).toBe(false);
    expect(held.holds('and and', 100, live)).toBe(true);
  });
  test('held words are due at hold or on mute, and are taken once', () => {
    const held = new HeldWords();
    held.hold('so', 4, 10_000, 100, 0);
    expect(held.due(12_900, 3_000, false)).toBe(false);
    expect(held.due(13_000, 3_000, false)).toBe(true);
    expect(held.due(10_100, 3_000, true)).toBe(true);
    expect(held.take()).toMatchObject({ text: 'so', turn: 4 });
    expect(held.take()).toBeUndefined();
    expect(held.due(99_000, 3_000, true)).toBe(false);
  });
  test('the hold runs on the phone’s sound, never further behind the machine’s clock than when held plus 400 ms', () => {
    const held = new HeldWords();
    expect(held.clock(5_000, 9_000)).toBe(5_000);
    // Held while the sound was 1.5 s behind: that lag is the phone's own and is kept (the hold is not cut short)…
    held.hold('so', 1, 10_000, 100, 1_500);
    expect(held.clock(12_000, 13_500)).toBe(12_000);
    // …but sound that trickles in afterwards cannot hold the words longer: the machine's clock less 1.9 s bounds it.
    expect(held.clock(12_100, 20_000)).toBe(18_100);
  });
});

describe('HeldWords: ONE unsent transcript, from the hold through the proof', () => {
  test('words in the proof are still taken (once) by a close, and are no longer waiting', () => {
    const held = new HeldWords();
    held.hold('so', 4, 10_000, 100, 0);
    expect(held.waiting()).toMatchObject({ text: 'so', turn: 4 });
    held.prove('so thirty dollars', 4);
    expect(held.active).toBe(false);
    expect(held.waiting()).toBeUndefined();
    expect(held.take()).toEqual({ text: 'so thirty dollars', turn: 4 });
    expect(held.take()).toBeUndefined();
  });
  test('the deadline is the speech end plus the hold, and none when nothing waits', () => {
    const held = new HeldWords();
    expect(held.deadline(3_000)).toBeUndefined();
    held.hold('so', 1, 10_000, 100, 0);
    expect(held.deadline(3_000)).toBe(13_000);
  });
  test('words too long to be kept are sent, not held further', () => {
    const held = new HeldWords();
    expect(held.holds(`${'word '.repeat(1_000)}and`, 1_000, { muted: false, capped: false })).toBe(false);
  });
});
