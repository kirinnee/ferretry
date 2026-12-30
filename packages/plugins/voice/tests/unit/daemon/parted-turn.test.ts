import { describe, expect, test } from 'bun:test';
import type { VoiceTranscription, VoiceTurn } from '../../../contract/index.ts';
import { PartedTurn } from '../../../daemon/lib/engine/parted-turn.ts';

/** One turn told of its long quiets: what the engine is given for each part, and how the texts are put together. */

/** The engine's turns: each answers the next of `texts` (an `Error`: it fails) once `release` lets it, and shows what it was pushed so far. */
function rig(texts: readonly (string | Error)[], held = false) {
  const given: number[][] = [];
  const cancelled: number[] = [];
  let release = (): void => undefined;
  const gate = held
    ? new Promise<void>(resolve => {
        release = resolve;
      })
    : Promise.resolve();
  const turn = new PartedTurn((): VoiceTurn => {
    const part: number[] = [];
    const at = given.push(part) - 1;
    return {
      decoded: { fromMs: 0, toMs: at },
      push: async samples => {
        part.push(samples.length);
        return `live${String(at)}`;
      },
      finish: async (): Promise<VoiceTranscription> => {
        await gate;
        const text = texts[at];
        if (text instanceof Error) throw text;
        return { text: text ?? '', decodeMs: 100, realTimeFactor: 0.1 };
      },
      cancel: () => void cancelled.push(at),
    };
  });
  return { turn, given, cancelled, release: () => release() };
}
const sound = (samples: number): Float32Array => new Float32Array(samples);

describe('a turn heard in parts', () => {
  test('each side of a long quiet is decoded alone, and the texts are one', async () => {
    const { turn, given } = rig(['Yes.', 'Stop.']);
    await turn.push(sound(10));
    await turn.push(sound(20));
    turn.quiet();
    turn.quiet(); // the same quiet, seen again
    await turn.push(sound(30));
    expect(await turn.finish()).toEqual({ text: 'Yes. Stop.', decodeMs: 200, realTimeFactor: 0.1 });
    expect(given).toEqual([[10, 20], [30]]);
  });

  test('without a long quiet the answer is the engine’s own, untouched', async () => {
    const { turn, given } = rig(['heard']);
    await turn.push(sound(10));
    expect(turn.decoded).toEqual({ fromMs: 0, toMs: 0 });
    expect(await turn.finish()).toEqual({ text: 'heard', decodeMs: 100, realTimeFactor: 0.1 });
    expect(given).toEqual([[10]]);
    // Nothing was pushed at all: the engine is still the one that answers.
    expect((await rig(['nothing said']).turn.finish()).text).toBe('nothing said');
  });

  test('Stop in a quiet begins no part of nothing', async () => {
    const { turn, given } = rig(['The end.', 'never asked']);
    await turn.push(sound(10));
    turn.quiet();
    expect((await turn.finish()).text).toBe('The end.');
    expect(given).toEqual([[10]]);
  });

  test('a sentence carried on after the quiet stays one sentence, and a part without words adds nothing', async () => {
    const { turn } = rig(['I want to go to', '.', 'The shop.']);
    await turn.push(sound(1));
    turn.quiet();
    await turn.push(sound(1));
    turn.quiet();
    await turn.push(sound(1));
    expect((await turn.finish()).text).toBe('I want to go to the shop.');
  });

  test('the live words keep the parts before: as they were shown, then as they turned out', async () => {
    const { turn, release } = rig(['Whole one', 'Two'], true);
    expect(await turn.push(sound(1))).toBe('live0');
    turn.quiet();
    expect(await turn.push(sound(1))).toBe('live0 live1');
    expect(turn.decoded).toBeUndefined(); // a later part's times are not the turn's
    release();
    await turn.finish();
    const { turn: settled } = rig(['Whole one', 'Two']);
    await settled.push(sound(1));
    settled.quiet();
    for (let round = 0; round < 4; round += 1) await Promise.resolve();
    expect(await settled.push(sound(1))).toBe('Whole one live1');
  });

  test('a part that failed in the quiet fails the turn at its end, where somebody waits for it', async () => {
    const { turn } = rig([new Error('the engine stopped'), 'Two']);
    await turn.push(sound(1));
    turn.quiet();
    await turn.push(sound(1));
    await expect(turn.finish()).rejects.toThrow('the engine stopped');
  });

  test('giving the turn up gives up every part', async () => {
    const { turn, cancelled } = rig(['One', 'Two'], true);
    turn.cancel(); // before any sound: nothing to give up
    await turn.push(sound(1));
    turn.quiet();
    await turn.push(sound(1));
    turn.cancel();
    expect(cancelled).toEqual([0, 1]);
  });
});
