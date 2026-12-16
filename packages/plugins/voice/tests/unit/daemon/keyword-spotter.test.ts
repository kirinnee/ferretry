import { describe, expect, test } from 'bun:test';
import { ENGINE_HOSTS, UNIT_SAMPLES } from '../../../contract/index.ts';
import { KWS_FILES, KWS_NOTICE } from '../../../daemon/lib/engine/catalog.ts';
import { CaptureClock } from '../../../daemon/lib/stream/capture.ts';
import {
  KEYWORD_LINES,
  type KeywordHit,
  type KeywordHost,
  type KeywordPort,
  openKeywords,
} from '../../../daemon/lib/stream/keyword-spotter.ts';

/**
 * The keyword spotter's DECISIONS against a fake port and a fake stream: when it listens, what a hit becomes, and the guards
 * (the reply's own echo, a quiet unit). Never the model itself (`tests/realworld/aec-rig`, the rig's keyword cells).
 */

const unitOf = (level: number): Int16Array => new Int16Array(UNIT_SAMPLES).fill(Math.round(level * 32768));
const LOUD = unitOf(0.2);
const QUIET = unitOf(0.01);

class PortFake implements KeywordPort {
  readonly fed: Float32Array[] = [];
  resets = 0;
  closed = false;
  /** The hit the next feed answers (once). */
  next: KeywordHit | undefined;
  async feed(samples: Float32Array): Promise<KeywordHit | undefined> {
    this.fed.push(samples);
    const hit = this.next;
    this.next = undefined;
    return hit;
  }
  async reset(): Promise<void> {
    this.resets += 1;
  }
  close(): void {
    this.closed = true;
  }
}

interface Setup {
  phase?: 'loading' | 'idle' | 'hearing' | 'working';
  /** Whether the reply plays at every moment. */
  playing?: boolean;
  /** The words the reply's own sound said. */
  echo?: readonly string[];
}

async function rig(setup: Setup = {}) {
  const port = new PortFake();
  const capture = new CaptureClock();
  let now = 0;
  const heard: { words: string; onsetUnit: number }[] = [];
  const logged: Record<string, unknown>[] = [];
  const state = { phase: setup.phase ?? 'idle', playing: setup.playing ?? true, ended: false, turn: 3 };
  const host: KeywordHost = {
    clock: { nowMs: () => now },
    capture,
    replyOut: { playingAt: () => state.playing, echoWords: () => setup.echo ?? [] },
    streamId: 's1',
    log: { info: (_message, fields) => void logged.push({ ...fields }) },
    ended: () => state.ended,
    phase: () => state.phase,
    turn: () => state.turn,
    keyword: (words, onsetUnit) => void heard.push({ words, onsetUnit }),
  };
  const keywords = await openKeywords(async () => port, host);
  if (keywords === undefined) throw new Error('no spotter');
  const advance = (ms: number): void => {
    now += ms;
  };
  let unit = 0;
  /** One uplink unit arrives (40 ms later than the one before). */
  const hear = async (samples: Int16Array): Promise<void> => {
    now += 40;
    capture.arrive(now);
    keywords.onUnit(samples, unit);
    unit += 1;
    await Bun.sleep(0);
  };
  return { keywords, port, heard, logged, state, hear, advance };
}

const STOP: KeywordHit = { keyword: 'STOP', agoS: 0.2 };

describe('when the spotter listens', () => {
  test('while the reply plays every unit is heard, as 16 kHz floats', async () => {
    const { port, hear } = await rig();
    await hear(LOUD);
    await hear(QUIET);
    expect(port.fed).toHaveLength(2);
    expect(port.fed[0]?.length).toBe(UNIT_SAMPLES);
    expect(port.fed[0]?.[0]).toBeCloseTo(0.2, 2);
  });

  test('with no reply playing nothing is heard, and the stretch that was heard is let go once', async () => {
    const { port, hear, state } = await rig();
    await hear(LOUD);
    state.playing = false;
    await hear(LOUD);
    await hear(LOUD);
    expect(port.fed).toHaveLength(1);
    expect(port.resets).toBe(1);
  });

  test('a stream that is over hears nothing and closes its port', async () => {
    const { port, hear, state, keywords } = await rig();
    state.ended = true;
    await hear(LOUD);
    keywords.close();
    expect(port.fed).toHaveLength(0);
    expect(port.closed).toBe(true);
  });

  test('is quiet after a hit, so one word is one cut', async () => {
    const { port, hear, advance, state } = await rig({ phase: 'hearing' });
    port.next = STOP;
    await hear(LOUD);
    await hear(LOUD);
    expect(port.fed).toHaveLength(1);
    advance(3_000);
    await hear(LOUD);
    expect(port.fed).toHaveLength(2);
    expect(state.phase).toBe('hearing');
  });
});

describe('what a hit becomes', () => {
  test('inside an open turn: that turn’s words now, with the page’s own words for the keyword', async () => {
    const { port, hear, heard } = await rig({ phase: 'hearing' });
    port.next = { keyword: 'HOLD ON', agoS: 0.1 };
    await hear(QUIET);
    expect(heard).toEqual([{ words: 'Hold on.', onsetUnit: expect.any(Number) }]);
  });

  test('inside a turn that is finishing too, whatever the loudness', async () => {
    const { port, hear, heard } = await rig({ phase: 'working' });
    port.next = { keyword: 'WAIT', agoS: 0.1 };
    await hear(QUIET);
    expect(heard.map(item => item.words)).toEqual(['Wait.']);
  });

  test('with no turn open: a turn of its own, placed where the keyword began', async () => {
    const { port, hear, heard } = await rig({ phase: 'idle' });
    await hear(LOUD);
    await hear(LOUD);
    port.next = STOP;
    await hear(LOUD);
    // unit 2 ends at 3; the keyword began 0.2 s (5 units) before that
    expect(heard).toHaveLength(1);
    expect(heard[0]?.words).toBe('Stop.');
    expect(heard[0]?.onsetUnit).toBeCloseTo(3 - 0.2 / 0.04, 5);
  });

  test('a turn still loading takes nothing', async () => {
    const { port, hear, heard } = await rig({ phase: 'loading' });
    port.next = STOP;
    await hear(LOUD);
    expect(heard).toHaveLength(0);
  });

  test('a label the spotter does not know is no hit', async () => {
    const { port, hear, heard } = await rig();
    port.next = { keyword: 'HELLO WORLD', agoS: 0.1 };
    await hear(LOUD);
    expect(heard).toHaveLength(0);
  });
});

describe('the guards on a hit', () => {
  test('with no turn open, a keyword over quiet sound (the reply’s echo after the canceller) cuts nothing', async () => {
    const { port, hear, heard, logged } = await rig({ phase: 'idle' });
    for (let at = 0; at < 8; at += 1) await hear(QUIET);
    port.next = STOP;
    await hear(QUIET);
    expect(heard).toHaveLength(0);
    // …and says so, with the level it saw (never a word).
    expect(logged.at(-1)).toMatchObject({ keyword: 'STOP', phase: 'idle', echo: false });
    expect(logged.at(-1)?.level).toBeLessThan(0.05);
  });

  test('with no turn open, loud sound where the keyword began is a person: it cuts', async () => {
    const { port, hear, heard } = await rig({ phase: 'idle' });
    for (let at = 0; at < 8; at += 1) await hear(QUIET);
    await hear(LOUD);
    port.next = STOP;
    await hear(QUIET);
    expect(heard.map(item => item.words)).toEqual(['Stop.']);
  });

  test('loud sound long BEFORE the keyword began does not count for it', async () => {
    const { port, hear, heard } = await rig({ phase: 'idle' });
    await hear(LOUD);
    for (let at = 0; at < 20; at += 1) await hear(QUIET);
    port.next = { keyword: 'STOP', agoS: 0.08 };
    await hear(QUIET);
    expect(heard).toHaveLength(0);
  });

  test('with no turn open, a keyword the reply’s own audio said in the echo window is the reply, not the person (3454’s rule)', async () => {
    const { port, hear, heard, logged } = await rig({ phase: 'idle', echo: ['we', 'will', 'stop', 'the', 'server'] });
    await hear(LOUD);
    port.next = STOP;
    await hear(LOUD);
    expect(heard).toHaveLength(0);
    expect(logged.at(-1)).toMatchObject({ echo: true });
  });

  test('inside a turn the same words go to the page, whose word clock judges them', async () => {
    const { port, hear, heard } = await rig({ phase: 'hearing', echo: ['we', 'will', 'stop', 'the', 'server'] });
    port.next = STOP;
    await hear(LOUD);
    expect(heard.map(item => item.words)).toEqual(['Stop.']);
  });

  test('"hold on" is the reply’s only when it said both words', async () => {
    const half = await rig({ phase: 'idle', echo: ['hold', 'the', 'line'] });
    await half.hear(LOUD);
    half.port.next = { keyword: 'HOLD_ON', agoS: 0.1 };
    await half.hear(LOUD);
    expect(half.heard.map(item => item.words)).toEqual(['Hold on.']);
    const both = await rig({ phase: 'idle', echo: ['hold', 'on', 'a', 'second'] });
    await both.hear(LOUD);
    both.port.next = { keyword: 'HOLD_ON', agoS: 0.1 };
    await both.hear(LOUD);
    expect(both.heard).toHaveLength(0);
  });

  test('a rejected hit does not start the quiet window: the next real word is still heard', async () => {
    const { port, hear } = await rig({ phase: 'idle', echo: ['stop'] });
    await hear(LOUD);
    port.next = STOP;
    await hear(LOUD);
    await hear(LOUD);
    expect(port.fed).toHaveLength(3);
  });
});

describe('the final words of a turn the spotter heard a keyword in', () => {
  test('are the keyword when the recogniser did not hear a stop word, and its own when it did', async () => {
    const { port, hear, keywords } = await rig({ phase: 'hearing' });
    expect(keywords.withKeyword('Okay.')).toBe('Okay.');
    port.next = STOP;
    await hear(LOUD);
    expect(keywords.withKeyword('S.')).toBe('Stop.');
    expect(keywords.withKeyword('Stop it please.')).toBe('Stop it please.');
  });

  test('only for the turn the keyword was heard in', async () => {
    const { port, hear, keywords, state } = await rig({ phase: 'hearing' });
    port.next = STOP;
    await hear(LOUD);
    state.turn = 4;
    expect(keywords.withKeyword('Okay.')).toBe('Okay.');
  });
});

describe('opening', () => {
  test('no spotter on this machine: nothing, and nothing thrown', async () => {
    const stub = { clock: { nowMs: () => 0 } } as unknown as KeywordHost;
    expect(await openKeywords(undefined, stub)).toBeUndefined();
    expect(await openKeywords(async () => undefined, stub)).toBeUndefined();
    expect(
      await openKeywords(async () => {
        throw new Error('the host is down');
      }, stub),
    ).toBeUndefined();
  });

  test('a stream that ended while it opened does not keep the port', async () => {
    const port = new PortFake();
    const host = { ended: () => true } as unknown as KeywordHost;
    expect(await openKeywords(async () => port, host)).toBeUndefined();
    expect(port.closed).toBe(true);
  });

  test('the lines are one per keyword, each with its label', () => {
    expect(KEYWORD_LINES.trim().split('\n')).toEqual([
      '▁ST O P @STOP',
      '▁WA IT @WAIT',
      '▁HO L D ▁ON @HOLD_ON',
      '▁PA U SE @PAUSE',
      '▁CAN C EL @CANCEL',
      '▁NO @NO',
    ]);
  });
});

describe('the model files and their licence note', () => {
  test('are pinned by size and SHA-256, at one commit, on a host Install declares', () => {
    expect(KWS_FILES.map(file => file.role)).toEqual([
      'kws-encoder',
      'kws-decoder',
      'kws-joiner',
      'kws-tokens',
      'kws-keywords',
    ]);
    for (const file of KWS_FILES) {
      expect(file.bytes).toBeGreaterThan(0);
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/u);
      const url = new URL(file.url);
      expect(ENGINE_HOSTS as readonly string[]).toContain(url.hostname);
      expect(url.pathname).toMatch(/\/resolve\/[0-9a-f]{40}\//u);
    }
  });

  test('the notice names the model, its source, the weights’ licence and the GigaSpeech data terms', () => {
    for (const part of [
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01',
      'https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models',
      'Apache-2.0',
      'GigaSpeech',
      'non-commercial research and educational',
      'https://huggingface.co/datasets/speechcolab/gigaspeech',
    ])
      expect(KWS_NOTICE).toContain(part);
  });
});
