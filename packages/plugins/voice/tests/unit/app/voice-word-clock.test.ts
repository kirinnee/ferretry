import { describe, expect, test } from 'bun:test';
import { createReadingMarkStore } from '../../../app/lib/voice-chat/reading-mark.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createSpeechSynthesisSpeaker } from '../../../app/lib/voice-chat/speech-synthesis.ts';
import type { SpokenWord } from '../../../app/lib/voice-chat/ports.ts';
import { CHARS_PER_SECOND, estimateCharEnd, wordEndAt } from '../../../app/lib/voice-chat/word-clock.ts';
import { FakeSynth, FakeUtterance } from '../../support/app/fake-speech.ts';

const TEXT = 'Let me check the tests.';

describe('word clock', () => {
  test('a boundary at the start of a word reaches the end of that word', () => {
    expect(wordEndAt(TEXT, 0)).toBe(3);
    expect(wordEndAt(TEXT, 4)).toBe(6);
    expect(wordEndAt(TEXT, 5)).toBe(6);
    expect(wordEndAt(TEXT, 999)).toBe(TEXT.length);
  });

  test('without a boundary the estimate grows with time and ends at the text', () => {
    expect(estimateCharEnd(TEXT, 0, 1)).toBe(3);
    const early = estimateCharEnd(TEXT, 500, 1);
    const later = estimateCharEnd(TEXT, 1000, 1);
    expect(later).toBeGreaterThan(early);
    expect(estimateCharEnd(TEXT, 60_000, 1)).toBe(TEXT.length);
    // A faster voice is further along at the same moment.
    expect(estimateCharEnd(TEXT, 600, 2)).toBeGreaterThan(estimateCharEnd(TEXT, 600, 1));
    expect(CHARS_PER_SECOND).toBeGreaterThan(0);
  });

  test('bad numbers never throw', () => {
    expect(estimateCharEnd(TEXT, Number.NaN, Number.NaN)).toBe(3);
    expect(wordEndAt('', 3)).toBe(0);
  });
});

describe('the phone voice tells where it is', () => {
  const setup = (every?: (tick: () => void, ms: number) => () => void, now?: () => number) => {
    const synth = new FakeSynth();
    const speaker = createSpeechSynthesisSpeaker({
      synth,
      createUtterance: text => new FakeUtterance(text),
      ...(every === undefined ? {} : { every }),
      ...(now === undefined ? {} : { now }),
    });
    const words: SpokenWord[] = [];
    speaker.onWord(word => words.push(word));
    return { synth, speaker, words };
  };

  test('the engine boundary wins over the estimate', () => {
    let tick: () => void = () => undefined;
    let clock = 0;
    const { synth, speaker, words } = setup(
      fn => {
        tick = fn;
        return () => undefined;
      },
      () => clock,
    );
    speaker.speak({ segments: [TEXT], rate: 1 }, () => undefined);
    synth.start();
    expect(words.at(-1)).toEqual({ segment: 0, charEnd: 3 });
    synth.boundary(7); // the word that starts at "check"
    expect(words.at(-1)).toEqual({ segment: 0, charEnd: 12 });
    // The engine said where it is: the estimate says nothing more.
    clock = 5000;
    tick();
    expect(words.at(-1)).toEqual({ segment: 0, charEnd: 12 });
  });

  test('with no boundary the estimate moves it on', () => {
    let tick: () => void = () => undefined;
    let clock = 1000;
    const { synth, speaker, words } = setup(
      fn => {
        tick = fn;
        return () => undefined;
      },
      () => clock,
    );
    speaker.speak({ segments: [TEXT], rate: 1 }, () => undefined);
    synth.start();
    clock = 1000 + 700;
    tick();
    expect(words.at(-1)?.charEnd).toBe(estimateCharEnd(TEXT, 700, 1));
    expect(words.at(-1)?.charEnd).toBeGreaterThan(3);
  });

  test('a long caption cut into pieces counts from the caption, not the piece', () => {
    const long = `${'alpha beta gamma. '.repeat(20)}end`;
    const { synth, speaker, words } = setup();
    speaker.speak({ segments: [long], rate: 1 }, () => undefined);
    const first = synth.queue[0] as FakeUtterance;
    synth.start();
    synth.finish();
    synth.start();
    // The second piece starts after the first one and its separating space.
    expect(words.at(-1)?.charEnd).toBeGreaterThan(first.text.length);
  });

  test('stopping ends the estimate', () => {
    let stopped = 0;
    const { synth, speaker } = setup(() => () => {
      stopped += 1;
    });
    speaker.speak({ segments: [TEXT], rate: 1 }, () => undefined);
    synth.start();
    speaker.stop();
    expect(stopped).toBe(1);
  });
});

describe('the reading controller marks the words said', () => {
  const setup = () => {
    const synth = new FakeSynth();
    const speaker = createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) });
    const store = createReadingMarkStore();
    const controller = createReadAloud({ speaker, onMark: store.set });
    return { synth, controller, store };
  };

  test('grows with the voice and clears when the reading ends', () => {
    const { synth, controller, store } = setup();
    controller.read('m1', 'Let me check the tests.');
    synth.start();
    expect(store.current()?.text).toBe('Let me check the tests.');
    synth.boundary(7); // the word that starts at "check"
    expect(store.current()).toEqual({ text: 'Let me check the tests.', charEnd: 12 });
    synth.finish();
    expect(store.current()).toBeNull();
  });

  test('a stop clears it at once', () => {
    const { synth, controller, store } = setup();
    controller.read('m1', 'Let me check the tests.');
    synth.start();
    expect(store.current()).not.toBeNull();
    controller.stop('person');
    expect(store.current()).toBeNull();
  });

  test('a store with the same mark tells nobody twice', () => {
    const store = createReadingMarkStore();
    let told = 0;
    const stop = store.subscribe(() => {
      told += 1;
    });
    store.set({ text: 'a b', charEnd: 1 });
    store.set({ text: 'a b', charEnd: 1 });
    store.set(null);
    store.set(null);
    expect(told).toBe(2);
    // A listener that stopped hears nothing more.
    stop();
    store.set({ text: 'a b', charEnd: 2 });
    expect(told).toBe(2);
  });
});

describe('the machine voice tells where it is', () => {
  test('the word sounding now is told when it changes, and polling stops with the reading', async () => {
    const { createMachineSpeaker } = await import('../../../app/lib/voice-mode/machine-speaker.ts');
    const ticks = new Set<() => void>();
    let at = { id: 0, samples: 0 };
    // One stream for the whole reading: a new object would be a new stream.
    const stream = {
      speak: (text: string) => [{ id: 0, text }],
      hush: () => undefined,
      interrupt: () => undefined,
      drop: () => undefined,
    };
    const speaker = createMachineSpeaker({
      stream: () => stream,
      replyState: () => 'ready',
      player: { remainingMs: () => 1000, position: () => at },
      every: fn => {
        ticks.add(fn);
        return () => ticks.delete(fn);
      },
      after: () => () => undefined,
    });
    const words: SpokenWord[] = [];
    speaker.onWord?.(word => words.push(word));
    speaker.speak({ segments: ['Fix the build'], rate: 1, voice: null, language: 'en-US' }, () => undefined);
    speaker.onSpeech({ id: 0, event: 'started' });
    speaker.onWords({ id: 0, offset: 0, text: 'Fix the build', wordsMs: [0, 257, 514] });
    const poll = (): void => {
      for (const fn of [...ticks]) fn();
    };
    at = { id: 0, samples: 300 * 16 };
    poll();
    poll();
    at = { id: 0, samples: 600 * 16 };
    poll();
    expect(words).toEqual([
      { segment: 0, charEnd: 7 },
      { segment: 0, charEnd: 13 },
    ]);
    speaker.stop();
    expect(ticks.size).toBe(0);
  });
});
