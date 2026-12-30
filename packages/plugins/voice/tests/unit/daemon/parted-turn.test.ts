import { describe, expect, test } from 'bun:test';
import type { VoiceTranscription, VoiceTurn } from '../../../contract/index.ts';
import { PartedTurn } from '../../../daemon/lib/stream/parted-turn.ts';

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
  const turn = new PartedTurn(async (): Promise<VoiceTurn> => {
    const part: number[] = [];
    const at = given.push(part) - 1;
    return {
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
/** Enough voice that a part without a word was not heard. */
const SPOKEN = 16_000 * 1.2;
/** Lets what the engine was asked in a quiet be answered. */
const answered = async (): Promise<void> => {
  for (let round = 0; round < 12; round += 1) await Promise.resolve();
};

describe('a turn heard in parts', () => {
  test('each side of a long quiet is decoded alone, and the texts are one', async () => {
    const { turn, given } = rig(['Yes.', 'Stop.']);
    await turn.push(sound(10));
    await turn.push(sound(20));
    await turn.quiet();
    await turn.quiet(); // the same quiet, seen again
    await turn.push(sound(30));
    expect(await turn.finish()).toMatchObject({ text: 'Yes. Stop.', decodeMs: 200 });
    expect(given).toEqual([[10, 20], [30]]);
  });

  test('without a long quiet the answer is the engine’s own, untouched', async () => {
    const { turn, given } = rig(['heard']);
    await turn.push(sound(10));
    expect(await turn.finish()).toEqual({ text: 'heard', decodeMs: 100, realTimeFactor: 0.1 });
    expect(given).toEqual([[10]]);
    // Nothing was pushed at all: no engine is asked.
    const { turn: empty, given: none } = rig(['never asked']);
    expect(await empty.finish()).toEqual({ text: '', decodeMs: 0, realTimeFactor: 0 });
    expect(none).toEqual([]);
  });

  test('Stop in a quiet begins no part of nothing', async () => {
    const { turn, given } = rig(['The end.', 'never asked']);
    await turn.push(sound(10));
    await turn.quiet();
    expect((await turn.finish()).text).toBe('The end.');
    expect(given).toEqual([[10]]);
  });

  test('a sentence carried on after the quiet stays one sentence, and a part without words adds nothing', async () => {
    const { turn } = rig(['I want to go to', '.', 'The shop.']);
    await turn.push(sound(1));
    await turn.quiet();
    await turn.push(sound(1));
    await turn.quiet();
    await turn.push(sound(1));
    expect((await turn.finish()).text).toBe('I want to go to the shop.');
  });

  test('a full stop before a small letter was only a pause; a question mark, and a stop before a capital, stay', async () => {
    const text = async (...parts: string[]): Promise<string> => {
      const { turn } = rig(parts);
      for (const _ of parts) {
        await turn.push(sound(1));
        await turn.quiet();
      }
      return (await turn.finish()).text;
    };
    expect(await text('Sins, peace.', 'and a happy conscience.')).toBe('Sins, peace and a happy conscience.');
    expect(await text('Is it done?', 'or not?')).toBe('Is it done? or not?');
    expect(await text('It is done.', 'Send it.')).toBe('It is done. Send it.');
  });

  test('a cough, a laugh or a sneeze between two sentences is no word; alone it is what was heard', async () => {
    const text = async (...parts: string[]): Promise<string> => {
      const { turn } = rig(parts);
      for (const _ of parts) {
        await turn.push(sound(1));
        await turn.quiet();
      }
      return (await turn.finish()).text;
    };
    for (const noise of ['Ha ha ha.', 'Hahaha', 'AHHHHH', 'S!', 'H', 'Oh.', 'Mm.', '.'])
      expect(await text('It is done.', noise, 'Send it.')).toBe('It is done. Send it.');
    for (const word of ['Stop.', 'Okay.', 'He.', 'Hi.', 'I.', 'A.', 'B.', '7'])
      expect(await text('It is done.', word)).toBe(`It is done. ${word}`);
    expect(await text('Oh.', 'Um.')).toBe('Oh. Um.');
  });

  test('the live words keep the parts before: as they were shown, then as they turned out', async () => {
    const { turn, release } = rig(['Whole one', 'Two'], true);
    expect(await turn.push(sound(1))).toBe('live0');
    await turn.quiet();
    expect(await turn.push(sound(1))).toBe('live0 live1');
    release();
    await turn.finish();
    const { turn: settled } = rig(['Whole one', 'Two']);
    await settled.push(sound(1));
    await settled.quiet();
    await answered();
    expect(await settled.push(sound(1))).toBe('Whole one live1');
  });

  test('a part that failed in the quiet fails the turn at its end, where somebody waits for it', async () => {
    const { turn } = rig([new Error('the engine stopped'), 'Two']);
    await turn.push(sound(1));
    await turn.quiet();
    await turn.push(sound(1));
    await expect(turn.finish()).rejects.toThrow('the engine stopped');
  });

  test('an engine that will not begin the next part fails the push that needed it, and a turn given up then asks nothing more', async () => {
    let begun = 0;
    const turn = new PartedTurn(async () => {
      begun += 1;
      throw new Error('no engine');
    });
    await expect(turn.push(sound(1))).rejects.toThrow('no engine');
    turn.cancel();
    expect(begun).toBe(1);
  });

  test('a part that has answered is let go of, with its sound', async () => {
    const { turn, cancelled } = rig(['One', 'Two']);
    await turn.push(sound(1));
    await turn.quiet();
    await answered();
    await turn.push(sound(1));
    turn.cancel();
    await answered();
    expect(cancelled).toEqual([1]);
  });

  test('a spoken part that comes back without a word is heard once more with the one before it', async () => {
    const { turn, given } = rig(['I like to talk to him.', '', 'I like to talk to him about what a fellow can do.', 'Good.']);
    await turn.push(sound(SPOKEN));
    await turn.quiet();
    await turn.push(sound(SPOKEN));
    await turn.quiet();
    await answered();
    expect(given).toEqual([[SPOKEN], [SPOKEN], [2 * SPOKEN]]);
    expect(await turn.push(sound(SPOKEN))).toBe('I like to talk to him about what a fellow can do live3');
    expect((await turn.finish()).text).toBe('I like to talk to him about what a fellow can do. Good.');
  });

  test('the first part, unheard, is heard with the one after it', async () => {
    const { turn } = rig(['', 'Because he was an engineer.', 'He liked him because he was an engineer.']);
    await turn.push(sound(SPOKEN));
    await turn.quiet();
    await turn.push(sound(SPOKEN));
    expect((await turn.finish()).text).toBe('He liked him because he was an engineer.');
  });

  test('a second hearing that brings nothing more changes nothing, and a cough is not heard again', async () => {
    const same = rig(['One two three.', '', 'One two.']);
    await same.turn.push(sound(SPOKEN));
    await same.turn.quiet();
    await same.turn.push(sound(SPOKEN));
    expect((await same.turn.finish()).text).toBe('One two three.');
    expect(same.given).toHaveLength(3);
    const cough = rig(['One two three.', '', 'never asked']);
    await cough.turn.push(sound(SPOKEN));
    await cough.turn.quiet();
    await cough.turn.push(sound(SPOKEN - 1));
    expect((await cough.turn.finish()).text).toBe('One two three.');
    expect(cough.given).toHaveLength(2);
  });

  test('a turn given up while a part is heard once more gives that up too, and asks for no other', async () => {
    const { turn, cancelled, given } = rig(['One', '', 'One two']);
    await turn.push(sound(SPOKEN));
    await turn.quiet();
    await turn.push(sound(SPOKEN));
    await turn.quiet();
    turn.cancel();
    await answered();
    expect(cancelled.length + given.length).toBeGreaterThan(2);
    const { turn: early, given: asked } = rig(['', 'Two', 'One two']);
    await early.push(sound(SPOKEN));
    await early.quiet();
    early.cancel();
    await early.push(sound(SPOKEN));
    await early.quiet();
    await answered();
    expect(asked).toHaveLength(2);
  });

  test('giving the turn up gives up every part', async () => {
    const { turn, cancelled } = rig(['One', 'Two'], true);
    turn.cancel(); // before any sound: nothing to give up
    await turn.push(sound(1));
    await turn.quiet();
    await turn.push(sound(1));
    turn.cancel();
    await Promise.resolve();
    expect(cancelled).toEqual([0, 1]);
  });
});
