import { describe, expect, test } from 'bun:test';
import { createSpeechWins, type SpeechWins } from '../../../app/lib/voice-mode/speech-wins.ts';

/**
 * SPEECH WINS OVER WORK, ON WORDS ONLY (`speech-wins.ts`): the person's words, not any sound, stop the ferret's turn, once, through
 * the stop the actions menu's "Interrupt turn" uses. A fake harness stands behind `interrupt`: it counts how many times it was asked.
 */

function rig(): { readonly wins: SpeechWins; readonly asked: () => number } {
  let calls = 0;
  return {
    wins: createSpeechWins(() => {
      calls += 1;
    }),
    asked: () => calls,
  };
}

describe('words while the ferret is working', () => {
  test('three real words interrupt it, once however long the person goes on', () => {
    const { wins, asked } = rig();
    wins.observe({ working: true, openTurn: 5 });
    expect(wins.words(5, 'please change')).toBe(false);
    expect(wins.words(5, 'please change the')).toBe(true);
    expect(wins.words(5, 'please change the name of the file')).toBe(false);
    expect(asked()).toBe(1);
  });

  test('one stop word interrupts it', () => {
    const { wins, asked } = rig();
    wins.observe({ working: true, openTurn: 5 });
    expect(wins.words(5, 'stop')).toBe(true);
    expect(asked()).toBe(1);
  });

  test('two words do not (that stops the SPOKEN reply, never the work), and neither does backchannel', () => {
    const { wins, asked } = rig();
    wins.observe({ working: true, openTurn: 5 });
    wins.words(5, 'change that');
    wins.words(5, 'mm-hm yeah okay right');
    wins.words(5, 'yeah');
    expect(asked()).toBe(0);
  });

  test('nothing is asked while the ferret is not working', () => {
    const { wins, asked } = rig();
    wins.observe({ working: false, openTurn: 5 });
    expect(wins.words(5, 'please change the name')).toBe(false);
    expect(asked()).toBe(0);
  });

  test('sound alone has no way in at all: there is no unit path', () => {
    const { wins } = rig();
    expect('push' in wins).toBe(false);
  });
});

describe('only a turn that opened while the ferret worked counts', () => {
  test('the final words of the message that SENT the work (an earlier turn) are not an interruption', () => {
    const { wins, asked } = rig();
    // Turn 4 was just sent; work begins and the next turn to open would be 5.
    wins.observe({ working: true, openTurn: 5 });
    expect(wins.words(4, 'please change the name of the file')).toBe(false);
    expect(asked()).toBe(0);
    expect(wins.words(5, 'actually do something else')).toBe(true);
    expect(asked()).toBe(1);
  });

  test('stops again for the next turn of work, not for the same one', () => {
    const { wins, asked } = rig();
    wins.observe({ working: true, openTurn: 5 });
    wins.words(5, 'one two three');
    wins.words(5, 'one two three four');
    expect(asked()).toBe(1);
    wins.observe({ working: false, openTurn: 6 });
    wins.observe({ working: true, openTurn: 7 });
    expect(wins.words(6, 'one two three')).toBe(false);
    expect(wins.words(7, 'one two three')).toBe(true);
    expect(asked()).toBe(2);
  });
});
