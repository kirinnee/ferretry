import { describe, expect, test } from 'bun:test';
import { createGoogleCore, type GoogleOpener } from '../../../daemon/lib/google/core.ts';
import type { GoogleCPort, GoogleSegment } from '../../../daemon/lib/google/port.ts';
import { Transcript } from '../../../daemon/lib/google/transcript.ts';

/**
 * Google's worker, over a FAKE C port: the library's five calls, scripted. What is proved is what the worker does with them
 * (how the words of a turn are built, what is flushed, what a fault says), not the library: `tests/realworld/` runs the real one.
 */

const seg = (text: string, final = false): GoogleSegment => ({ text, final });

class FakePort implements GoogleCPort {
  readonly calls: string[] = [];
  /** What each transcribe answers, in order; `undefined` entries answer nothing (a step with no decode). */
  answers: (readonly GoogleSegment[])[] = [];
  finishes: (readonly GoogleSegment[])[] = [];
  fail: { create?: string; transcribe?: string; finish?: string } = {};
  create(model: string): object {
    this.calls.push(`create ${model}`);
    if (this.fail.create !== undefined) throw new Error(this.fail.create);
    return { handle: 1 };
  }
  prewarm(): void {
    this.calls.push('prewarm');
  }
  transcribe(_handle: object, samples: Float32Array): readonly GoogleSegment[] {
    this.calls.push(`transcribe ${samples.length}`);
    if (this.fail.transcribe !== undefined) throw new Error(this.fail.transcribe);
    return this.answers.shift() ?? [];
  }
  finish(): readonly GoogleSegment[] {
    this.calls.push('finish');
    if (this.fail.finish !== undefined) throw new Error(this.fail.finish);
    return this.finishes.shift() ?? [];
  }
  close(): void {
    this.calls.push('close');
  }
}

function core(port = new FakePort()) {
  const probed: string[] = [];
  const opened: string[] = [];
  let clock = 0;
  const opener: GoogleOpener = {
    open: lib => {
      opened.push(lib);
      return port;
    },
    probe: lib => {
      if (lib.includes('missing')) throw new Error('libEGL.so.1: cannot open shared object file');
      probed.push(lib);
    },
    rss: () => 2_000_000_000,
    now: () => (clock += 10),
  };
  const worker = createGoogleCore(opener);
  let id = 0;
  const ask = (request: object) => worker.answer({ id: ++id, ...request } as never);
  return { port, ask, probed, opened };
}

describe('the words of a turn (the transcript of what the library settled and drafted)', () => {
  test('settled slices are kept in order and the latest draft is replaced whole', () => {
    const turn = new Transcript();
    turn.take([seg('he hoped there would be stew')]);
    expect(turn.changed()).toBe('he hoped there would be stew');
    expect(turn.changed()).toBeUndefined();
    turn.take([seg('he hoped there would', true), seg('be stew for dinner turnips')]);
    expect(turn.words).toBe('he hoped there would be stew for dinner turnips');
    turn.take([seg('be stew for', true), seg('dinner turnips and carrots')]);
    expect(turn.words).toBe('he hoped there would be stew for dinner turnips and carrots');
  });

  test('a step that answers nothing leaves the draft, and a final answer with no draft clears it', () => {
    const turn = new Transcript();
    turn.take([seg('one two')]);
    turn.take([]);
    expect(turn.words).toBe('one two');
    turn.take([seg('one two', true)]);
    expect(turn.words).toBe('one two');
    expect(turn.changed()).toBe('one two');
  });

  test('empty pieces are not words', () => {
    const turn = new Transcript();
    turn.take([seg('  ', true), seg('')]);
    expect(turn.words).toBe('');
  });
});

describe('the worker over a fake C port', () => {
  test('load creates the transcriber from the two paths it was sent and prewarms it', () => {
    const { ask, port, opened } = core();
    const reply = ask({ kind: 'load', lib: '/state/libmediapipe', model: '/state/model' });
    expect(reply).toMatchObject({ ok: true, kind: 'load' });
    expect(opened).toEqual(['/state/libmediapipe']);
    expect(port.calls).toEqual(['create /state/model', 'prewarm']);
  });

  test('a push answers the interim words only when they changed', () => {
    const { ask, port } = core();
    ask({ kind: 'load', lib: 'l', model: 'm' });
    port.answers = [[seg('please')], [], [seg('please fix the')]];
    const first = ask({ kind: 'push', samples: new Float32Array(1600) });
    const quiet = ask({ kind: 'push', samples: new Float32Array(1600) });
    const next = ask({ kind: 'push', samples: new Float32Array(1600) });
    expect(first).toMatchObject({ kind: 'push', words: 'please' });
    expect(quiet).toEqual({ id: expect.any(Number), ok: true, kind: 'push' });
    expect(next).toMatchObject({ words: 'please fix the' });
  });

  test('finish flushes the stream and answers every word, then the next turn starts clean', () => {
    const { ask, port } = core();
    ask({ kind: 'load', lib: 'l', model: 'm' });
    port.answers = [[seg('hello there', false)]];
    port.finishes = [[seg('hello there', true), seg('friend', true)]];
    ask({ kind: 'push', samples: new Float32Array(1600) });
    const done = ask({ kind: 'finish' });
    expect(done).toMatchObject({ ok: true, kind: 'finish', text: 'hello there friend' });
    expect(port.calls.at(-1)).toBe('finish');
    expect(ask({ kind: 'finish' })).toMatchObject({ text: '' });
    expect(port.calls.filter(call => call === 'finish')).toHaveLength(1); // a turn with no audio is not finished natively
  });

  test('reset flushes what the library holds and forgets it', () => {
    const { ask, port } = core();
    ask({ kind: 'load', lib: 'l', model: 'm' });
    port.answers = [[seg('half a turn')]];
    ask({ kind: 'push', samples: new Float32Array(1600) });
    expect(ask({ kind: 'reset' })).toMatchObject({ kind: 'reset' });
    expect(port.calls.at(-1)).toBe('finish');
    expect(ask({ kind: 'finish' })).toMatchObject({ text: '' });
  });

  test('a flush that fails keeps nothing of that turn for the next one', () => {
    const { port, ask } = core();
    ask({ kind: 'load', lib: '/lib', model: '/model' });
    port.answers = [[seg('Private words alpha', true)]];
    ask({ kind: 'push', samples: new Float32Array(100) });
    port.fail.finish = 'the flush failed';
    expect(() => ask({ kind: 'finish' })).toThrow('the flush failed');
    delete port.fail.finish;
    port.answers = [[seg('Fresh words bravo')]];
    ask({ kind: 'push', samples: new Float32Array(100) });
    expect(ask({ kind: 'finish' })).toMatchObject({ text: 'Fresh words bravo' });
  });

  test('a reset that fails still forgets the words', () => {
    const { port, ask } = core();
    ask({ kind: 'load', lib: '/lib', model: '/model' });
    port.answers = [[seg('Private words alpha', true)]];
    ask({ kind: 'push', samples: new Float32Array(100) });
    port.fail.finish = 'the flush failed';
    expect(() => ask({ kind: 'reset' })).toThrow('the flush failed');
    delete port.fail.finish;
    port.answers = [[seg('Fresh words bravo')]];
    ask({ kind: 'push', samples: new Float32Array(100) });
    expect(ask({ kind: 'finish' })).toMatchObject({ text: 'Fresh words bravo' });
  });

  test('release closes the transcriber; a push after it says the models are not loaded', () => {
    const { ask, port } = core();
    ask({ kind: 'load', lib: 'l', model: 'm' });
    ask({ kind: 'release' });
    expect(port.calls.at(-1)).toBe('close');
    expect(() => ask({ kind: 'push', samples: new Float32Array(10) })).toThrow('not loaded');
  });

  test('the probe loads the library alone, and says what the loader said when it cannot', () => {
    const { ask, probed } = core();
    expect(ask({ kind: 'probe', lib: '/state/libmediapipe' })).toMatchObject({ kind: 'probe' });
    expect(probed).toEqual(['/state/libmediapipe']);
    expect(() => ask({ kind: 'probe', lib: '/missing/libmediapipe' })).toThrow('libEGL.so.1');
  });

  test('a fault in the library is a thrown error, not words', () => {
    const { ask, port } = core();
    port.fail.create = 'the speech library answered 13: model is not a litertlm file';
    expect(() => ask({ kind: 'load', lib: 'l', model: 'm' })).toThrow('not a litertlm file');
  });
});
