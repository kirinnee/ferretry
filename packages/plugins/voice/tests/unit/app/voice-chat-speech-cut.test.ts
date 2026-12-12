import { describe, expect, test } from 'bun:test';
import type { TextCut } from '../../../contract/index.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createSpeechSynthesisSpeaker } from '../../../app/lib/voice-chat/speech-synthesis.ts';
import { FakeSynth, FakeUtterance } from '../../support/app/fake-speech.ts';

const SECOND = 'Second one goes on and on.';

/** A speaker over a fake engine, with the cuts it reports collected. */
const setup = () => {
  const synth = new FakeSynth();
  const speaker = createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) });
  const cuts: TextCut[] = [];
  speaker.onCut(cut => cuts.push(cut));
  speaker.speak({ segments: ['First sentence here.', SECOND, 'Third.'], rate: 1 }, () => undefined);
  return { synth, speaker, cuts };
};

describe('the device voice tells where the person cut it off', () => {
  test('stopped mid-sentence 2: sentence 1 and the words to the cut were heard, the rest was not', () => {
    const { synth, speaker, cuts } = setup();
    synth.play();
    synth.start();
    synth.boundary(SECOND.indexOf('goes'));
    speaker.stop('person');
    expect(cuts).toEqual([{ heard: 'First sentence here. Second one', notHeard: 'goes on and on. Third.' }]);
  });

  test('an engine that never says where it is gives a sentence-exact cut: the sentence in progress is not heard', () => {
    const { synth, speaker, cuts } = setup();
    synth.play();
    synth.start();
    speaker.stop('person');
    expect(cuts).toEqual([{ heard: 'First sentence here.', notHeard: `${SECOND} Third.` }]);
  });

  test('a boundary inside a word does not count the half word as heard', () => {
    const { synth, speaker, cuts } = setup();
    synth.play();
    synth.start();
    synth.boundary(SECOND.indexOf('goes') + 2);
    speaker.stop('person');
    expect(cuts[0]?.heard).toBe('First sentence here. Second one');
    expect(cuts[0]?.notHeard).toStartWith('goes on');
  });

  test('a sentence-type boundary is not a word position', () => {
    const { synth, speaker, cuts } = setup();
    synth.play();
    synth.start();
    synth.boundary(SECOND.indexOf('goes'), 'sentence');
    speaker.stop('person');
    expect(cuts[0]?.heard).toBe('First sentence here.');
  });

  test('stopped before anything was said: nothing heard, everything not heard', () => {
    const { speaker, cuts } = setup();
    speaker.stop('person');
    expect(cuts).toEqual([{ heard: '', notHeard: `First sentence here. ${SECOND} Third.` }]);
  });

  test('stopped between two sentences: the finished one is heard, the next was not started', () => {
    const { synth, speaker, cuts } = setup();
    synth.play();
    speaker.stop('person');
    expect(cuts).toEqual([{ heard: 'First sentence here.', notHeard: `${SECOND} Third.` }]);
  });

  test('a long sentence cut into pieces counts the pieces already said', () => {
    const synth = new FakeSynth();
    const speaker = createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) });
    const cuts: TextCut[] = [];
    speaker.onCut(cut => cuts.push(cut));
    const long = 'This part runs on and on. '.repeat(20).trim();
    speaker.speak({ segments: [long], rate: 1 }, () => undefined);
    synth.play(2);
    synth.start();
    speaker.stop('person');
    expect(synth.spoken.length).toBeGreaterThan(2);
    expect(cuts).toHaveLength(1);
    // The last words said are the end of the second piece, and the not-heard start where the third begins.
    expect(cuts[0]?.heard.endsWith('on and on.')).toBe(true);
    expect(cuts[0]?.notHeard.startsWith('This part runs')).toBe(true);
  });

  test('only the person stopping it is a cut-off: an automatic stop, a replaced reading and a plain stop say nothing', () => {
    const { synth, speaker, cuts } = setup();
    synth.play();
    synth.start();
    speaker.stop('automatic');
    expect(cuts).toEqual([]);
    speaker.speak({ segments: ['One.', 'Two.'], rate: 1 }, () => undefined);
    synth.start();
    speaker.speak({ segments: ['Three.'], rate: 1 }, () => undefined);
    speaker.stop();
    expect(cuts).toEqual([]);
  });

  test('a reading that ran to its end is no cut-off: stopping afterwards says nothing', () => {
    const { synth, speaker, cuts } = setup();
    synth.play(3);
    speaker.stop('person');
    expect(cuts).toEqual([]);
  });

  test('a stop after the last sentence began, with the engine on its last word, still leaves that word not heard', () => {
    const { synth, speaker, cuts } = setup();
    synth.play(2);
    synth.start();
    synth.boundary(0);
    speaker.stop('person');
    expect(cuts).toEqual([{ heard: 'First sentence here. Second one goes on and on.', notHeard: 'Third.' }]);
  });

  test('a listener that was removed hears nothing, and a throwing engine cancel still reports the cut', () => {
    const { synth, speaker, cuts } = setup();
    const extra: TextCut[] = [];
    const off = speaker.onCut(cut => extra.push(cut));
    off();
    synth.cancel = () => {
      throw new Error('already quiet');
    };
    synth.start();
    speaker.stop('person');
    expect(extra).toEqual([]);
    expect(cuts).toHaveLength(1);
  });

  test('a reading resumed by the second speak is measured on its own, not on the first', () => {
    const { synth, speaker, cuts } = setup();
    synth.play(2);
    speaker.speak({ segments: ['Fresh one.', 'Fresh two.'], rate: 1 }, () => undefined);
    synth.start();
    speaker.stop('person');
    expect(cuts).toEqual([{ heard: '', notHeard: 'Fresh one. Fresh two.' }]);
  });
});

describe('the reading controller passes the cut on', () => {
  const over = () => {
    const synth = new FakeSynth();
    const controller = createReadAloud({
      speaker: createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) }),
      language: () => 'en-US',
    });
    const cuts: TextCut[] = [];
    const off = controller.onCut(cut => cuts.push(cut));
    return { synth, controller, cuts, off };
  };

  test('the person stopping a reading mid-sentence is told in words; a stop that is no one’s choice is not', () => {
    const r = over();
    r.controller.read('m1', 'First sentence here. Second one goes on.');
    r.synth.play();
    r.synth.start();
    r.controller.stop('person');
    expect(r.cuts).toEqual([{ heard: 'First sentence here.', notHeard: 'Second one goes on.' }]);
    r.controller.read('m2', 'Another reply. And more.');
    r.synth.start();
    r.controller.stop();
    r.controller.read('m3', 'Yet another. Again.');
    r.synth.start();
    r.controller.dismiss();
    expect(r.cuts).toHaveLength(1);
  });

  test('a listener that left hears nothing more; a voice that says nothing of its place gives a listener that does nothing', () => {
    const r = over();
    r.off();
    r.controller.read('m1', 'One. Two.');
    r.synth.start();
    r.controller.stop('person');
    expect(r.cuts).toEqual([]);
    const silent = createReadAloud({
      speaker: {
        supported: true,
        voices: () => [],
        unlock: () => undefined,
        speak: () => undefined,
        stop: () => undefined,
      },
    });
    expect(() => silent.onCut(() => undefined)()).not.toThrow();
  });
});

describe('two speakers over the page’s one speechSynthesis', () => {
  const pair = () => {
    const synth = new FakeSynth();
    const make = () => createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) });
    return { synth, live: make(), reading: make() };
  };

  test('a reading starting while another speaker’s line is going does not cancel that line: it waits its turn', () => {
    const { synth, live, reading } = pair();
    const liveEvents: string[] = [];
    live.speak({ segments: ['A live line.'], rate: 1 }, event => liveEvents.push(event.type));
    synth.start();
    reading.speak({ segments: ['The reading.'], rate: 1 }, () => undefined);
    expect(synth.cancels).toBe(0);
    expect(liveEvents).toEqual(['segment']);
    expect(synth.queue.map(utterance => utterance.text)).toEqual(['A live line.', 'The reading.']);
  });

  test('the other order is the same, and a speaker still cancels its OWN reading when it replaces it', () => {
    const { synth, live, reading } = pair();
    reading.speak({ segments: ['The reading.'], rate: 1 }, () => undefined);
    live.speak({ segments: ['A live line.'], rate: 1 }, () => undefined);
    expect(synth.cancels).toBe(0);
    live.speak({ segments: ['Another live line.'], rate: 1 }, () => undefined);
    expect(synth.cancels).toBe(1);
  });
});

describe('replacing a reading when the engine will not cancel', () => {
  test('a speaker whose own reading is replaced still speaks the new one if cancel throws', () => {
    const synth = new FakeSynth();
    const speaker = createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) });
    const events: string[] = [];
    speaker.speak({ segments: ['One.'], rate: 1 }, event => events.push(`a:${event.type}`));
    synth.cancel = () => {
      throw new Error('already quiet');
    };
    speaker.speak({ segments: ['Two.'], rate: 1 }, event => events.push(`b:${event.type}`));
    expect(events).toEqual(['a:stopped']);
    expect(synth.spoken.map(utterance => utterance.text)).toEqual(['One.', 'Two.']);
  });
});
