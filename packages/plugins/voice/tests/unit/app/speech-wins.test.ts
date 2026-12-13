import { describe, expect, test } from 'bun:test';
import { UNIT_SAMPLES } from '../../../contract/index.ts';
import { createSpeechWins, type SpeechWinsState } from '../../../app/lib/voice-mode/speech-wins.ts';

/**
 * SPEECH ALWAYS WINS (`speech-wins.ts`): the person talking while the ferret WORKS stops its turn, once, through the stop the
 * actions menu's "Interrupt turn" uses. A fake harness stands behind `interrupt`: it counts how many times it was asked.
 */

const unit = (level: number): Int16Array => new Int16Array(UNIT_SAMPLES).fill(Math.round(level * 32768));
const SPEECH = unit(0.1);
const ROOM = unit(0.002);

const WORKING: SpeechWinsState = { working: true, deviceVoice: false, echo: 'passed' };

/** A room for a second, then `ms` of speech, fed unit by unit; the harness's call count after. */
function talk(state: SpeechWinsState, ms = 600): number {
  let calls = 0;
  const wins = createSpeechWins(() => {
    calls += 1;
  });
  for (let index = 0; index < 25; index += 1) wins.push(ROOM, state);
  for (let index = 0; index < ms / 40; index += 1) wins.push(SPEECH, state);
  return calls;
}

describe('talking while the ferret is working', () => {
  test('stops its turn, once however long the person goes on', () => {
    expect(talk(WORKING, 600)).toBe(1);
    expect(talk(WORKING, 4_000)).toBe(1);
  });

  test('does nothing for less than 300 ms of speech (a cough, a click)', () => {
    expect(talk(WORKING, 200)).toBe(0);
  });

  test('does nothing while the ferret is not working', () => {
    expect(talk({ ...WORKING, working: false })).toBe(0);
  });

  test('stops again for the next turn of work, not for the same one', () => {
    let calls = 0;
    const wins = createSpeechWins(() => {
      calls += 1;
    });
    for (let index = 0; index < 25; index += 1) wins.push(ROOM, WORKING);
    for (let index = 0; index < 30; index += 1) wins.push(SPEECH, WORKING);
    expect(calls).toBe(1);
    wins.push(ROOM, { ...WORKING, working: false });
    for (let index = 0; index < 30; index += 1) wins.push(SPEECH, WORKING);
    expect(calls).toBe(2);
  });
});

describe('the echo check keeps it safe', () => {
  test('a failed echo check never auto-interrupts', () => {
    expect(talk({ ...WORKING, echo: 'failed' })).toBe(0);
    expect(talk({ ...WORKING, echo: 'failed', deviceVoice: true })).toBe(0);
  });

  test('under the phone’s own voice nothing fires until the echo check has passed', () => {
    expect(talk({ working: true, deviceVoice: true, echo: 'checking' })).toBe(0);
    expect(talk({ working: true, deviceVoice: true, echo: 'passed' })).toBe(1);
  });

  test('the machine’s own voice (echo-cancelled) is not held to the check', () => {
    expect(talk({ working: true, deviceVoice: false, echo: 'checking' })).toBe(1);
  });

  test('a check that fails midway stops it from then on', () => {
    let calls = 0;
    const wins = createSpeechWins(() => {
      calls += 1;
    });
    for (let index = 0; index < 25; index += 1) wins.push(ROOM, WORKING);
    for (let index = 0; index < 5; index += 1) wins.push(SPEECH, WORKING);
    for (let index = 0; index < 30; index += 1) wins.push(SPEECH, { ...WORKING, echo: 'failed' });
    expect(calls).toBe(0);
  });
});
