/** The item of a stopped loop: a key of its own, and exactly three choices. */
import { describe, expect, test } from 'bun:test';
import { heldAskKey, OWNER_CHOICES } from '../../contract/index.ts';
import { CHOICE_WORDS, OFFERED_CHOICES, tripAsk } from '../../daemon/lib/rounds/breaker.ts';

test('the Board’s key of the trip and the owner’s item key are two different keys', async () => {
  const ask = tripAsk({
    task: 'F12',
    generation: 1,
    round: 3,
    outcome: { stage: 'stalled', reasons: ['round-cap'], text: 'The round limit is used up.' },
    choices: OWNER_CHOICES,
    board: { moved: true },
  });
  expect(ask.key).toBe(heldAskKey('F12', 1, 3));
  expect(ask.key).toBe('loops.held:F12:g1:3');
  expect(ask.key).not.toBe('loops.trip:F12:g1:3');
});

describe('the owner is offered exactly three choices', () => {
  test('breaker.ts exports More rounds, New spec and Drop it, in that order, and Split stays stored only', () => {
    expect([...OFFERED_CHOICES]).toEqual(['more-rounds', 'change-spec', 'drop']);
    expect(OWNER_CHOICES).toContain('split');
    expect(OFFERED_CHOICES.map(choice => CHOICE_WORDS[choice].label)).toEqual(['More rounds', 'New spec', 'Drop it']);
  });

  test('tripAsk(...).options has no split, whatever choices the stored trip carries', () => {
    const ask = tripAsk({
      task: 'F12',
      generation: 1,
      round: 2,
      outcome: { stage: 'stalled', reasons: ['round-cap'], text: 'The round limit is used up.' },
      choices: OWNER_CHOICES,
      board: { moved: true },
    });
    expect(ask.options.map(option => option.choice)).toEqual(['more-rounds', 'change-spec', 'drop']);
    expect(ask.options.map(option => option.choice)).not.toContain('split');
  });
});
