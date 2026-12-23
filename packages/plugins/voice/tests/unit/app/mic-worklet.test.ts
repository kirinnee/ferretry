import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * THE MICROPHONE WORKLET (`app/worker/mic-worklet.ts`): it runs in the audio thread, which has its own globals. The suite stands them
 * in, loads the file, and drives the one processor it registers the way the browser does: in render quanta of 128 samples.
 */
interface Posted {
  readonly samples: Float32Array;
  readonly end: number;
}

type Processor = {
  process(inputs: Float32Array[][]): boolean;
  readonly port: { onmessage: ((event: { data: { taken: number } }) => void) | null };
};

const SOURCE = new URL('../../../app/worker/mic-worklet.ts', import.meta.url);
/** The audio thread's own globals, which the page does not have. */
interface AudioThread {
  AudioWorkletProcessor?: unknown;
  registerProcessor?: unknown;
  currentTime?: number;
  sampleRate?: number;
}
const world = globalThis as unknown as AudioThread;
const NAMES = ['AudioWorkletProcessor', 'registerProcessor', 'currentTime', 'sampleRate'] as const;
const saved: AudioThread = {};
let registered: (new () => Processor) | undefined;
let posted: Posted[] = [];

beforeAll(async () => {
  for (const name of NAMES) Object.assign(saved, { [name]: world[name] });
  world.AudioWorkletProcessor = class {
    readonly port = {
      postMessage: (message: Posted): void => void posted.push(message),
      onmessage: null as ((event: { data: { taken: number } }) => void) | null,
    };
  };
  world.registerProcessor = (name: string, processor: new () => Processor): void => {
    if (name === 'fy-mic') registered = processor;
  };
  world.sampleRate = 16_000;
  world.currentTime = 0;
  await import('../../../app/worker/mic-worklet.ts');
});

afterAll(() => {
  for (const name of NAMES) Object.assign(world, { [name]: saved[name] });
});

/** Runs `quanta` render quanta of `input` (or no input), the clock moving 128 samples each. */
const run = (processor: Processor, quanta: number, input: (quantum: number) => Float32Array | undefined): void => {
  for (let quantum = 0; quantum < quanta; quantum += 1) {
    world.currentTime = (quantum * 128) / 16_000;
    const data = input(quantum);
    processor.process(data === undefined ? [[]] : [[data]]);
  }
};

describe('the microphone worklet', () => {
  test('registers `fy-mic`', () => {
    expect(registered).toBeDefined();
  });

  test('posts one block of 2048 samples after 16 quanta, with the audio time at which it ended', () => {
    posted = [];
    const processor = new (registered as new () => Processor)();
    run(processor, 16, quantum => new Float32Array(128).fill(quantum / 100));
    expect(posted).toHaveLength(1);
    expect(posted[0]?.samples).toHaveLength(2048);
    // The last quantum began at 15 × 128 samples; the block ended 128 samples after that: 2048 samples = 0.128 s.
    expect(posted[0]?.end).toBeCloseTo(0.128, 9);
    expect(posted[0]?.samples[0]).toBe(0);
    expect(posted[0]?.samples[128]).toBeCloseTo(0.01, 6);
    expect(posted[0]?.samples[2047]).toBeCloseTo(0.15, 6);
  });

  test('blocks follow each other with nothing lost and nothing twice', () => {
    posted = [];
    const processor = new (registered as new () => Processor)();
    for (let quantum = 0; quantum < 48; quantum += 1) {
      world.currentTime = (quantum * 128) / 16_000;
      processor.process([[new Float32Array(128).fill(quantum + 1)]]);
    }
    expect(posted).toHaveLength(3);
    const all = posted.flatMap(block => [...block.samples]);
    expect(all.slice(0, 3)).toEqual([1, 1, 1]);
    expect(all[128]).toBe(2);
    expect(all[2048]).toBe(17);
    expect(all.at(-1)).toBe(48);
    expect(posted.map(block => block.end)).toEqual([0.128, 0.256, 0.384].map(value => expect.closeTo(value, 9)));
  });

  test("with no input it posts silence, as the page's ScriptProcessor does", () => {
    posted = [];
    const processor = new (registered as new () => Processor)();
    run(processor, 16, () => undefined);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.samples.every(sample => sample === 0)).toBe(true);
  });

  describe('a page that stops taking blocks (a hung page) has a limit', () => {
    const hang = (blocks: number): Processor => {
      posted = [];
      const processor = new (registered as new () => Processor)();
      // Each block holds its own number, so what is posted can be told apart.
      for (let quantum = 0; quantum < blocks * 16; quantum += 1) {
        world.currentTime = (quantum * 128) / 16_000;
        processor.process([[new Float32Array(128).fill(Math.floor(quantum / 16) + 1)]]);
      }
      return processor;
    };

    test('with nothing taken, at most 8 blocks are posted, however long the page is held (red)', () => {
      hang(235); // 30 s
      expect(posted).toHaveLength(8);
    });

    test('what the page takes lets more through; the blocks kept are the newest 5 s, in order, and the rest are gone (red)', () => {
      const processor = hang(235); // a 30 s hang
      let guard = 0;
      while (guard < 200) {
        guard += 1;
        const before = posted.length;
        processor.port.onmessage?.({ data: { taken: before } });
        if (posted.length === before) break;
      }
      // The first 8 were posted at once; then the newest 40 (196 to 235), nothing between.
      expect(posted).toHaveLength(48);
      expect(posted.slice(0, 8).map(block => block.samples[0])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(posted.slice(8).map(block => block.samples[0])).toEqual(
        Array.from({ length: 40 }, (_, index) => 196 + index),
      );
      expect(posted.at(-1)?.end).toBeCloseTo(235 * 0.128, 9);
    });

    test('a page that keeps up never waits: every block is posted as it is made (the 3 above)', () => {
      posted = [];
      const processor = new (registered as new () => Processor)();
      for (let quantum = 0; quantum < 16 * 30; quantum += 1) {
        world.currentTime = (quantum * 128) / 16_000;
        processor.process([[new Float32Array(128).fill(1)]]);
        if (quantum % 16 === 15) processor.port.onmessage?.({ data: { taken: posted.length } });
      }
      expect(posted).toHaveLength(30);
    });
  });

  test('keeps the processor alive', () => {
    const processor = new (registered as new () => Processor)();
    expect(processor.process([[new Float32Array(128)]])).toBe(true);
  });

  test('is one self-contained script: no import, no fetch, no network (an older Safari may not load one)', () => {
    const text = readFileSync(SOURCE, 'utf8');
    expect(text).not.toMatch(/^\s*import\s/mu);
    expect(text).not.toMatch(/\bimport\(/u);
    expect(text).not.toMatch(/\b(?:fetch|XMLHttpRequest|WebSocket|importScripts)\b/u);
  });
});
