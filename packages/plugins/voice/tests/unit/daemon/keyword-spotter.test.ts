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
  /** The unit the open turn began in, when it began over the reply (`undefined`: it did not). */
  began?: number | undefined;
}

async function rig(setup: Setup = {}) {
  const port = new PortFake();
  const capture = new CaptureClock();
  let now = 0;
  const heard: { words: string; onsetUnit: number }[] = [];
  const logged: Record<string, unknown>[] = [];
  const state = {
    phase: setup.phase ?? 'idle',
    playing: setup.playing ?? true,
    ended: false,
    turn: 3,
    began: 'began' in setup ? setup.began : -10,
    locked: false,
    /** Whether a window of the caller covers the stop heard (a locked stream shows the hit only then). */
    vouched: false,
    /** When set, only a stop whose audio overlaps these units [from, to) is covered by a window of the caller (the owner's, not a television's). */
    vouchRange: undefined as readonly [number, number] | undefined,
    /** The last unit of the audio that belongs to the open turn now (its speech plus the margin); far ahead unless a test says. */
    speechEnd: 1_000 as number | undefined,
  };
  const host: KeywordHost = {
    clock: { nowMs: () => now },
    capture,
    replyOut: { playingAt: () => state.playing, echoWords: () => setup.echo ?? [], spotted: () => undefined },
    streamId: 's1',
    log: { info: (_message, fields) => void logged.push({ ...fields }) },
    ended: () => state.ended,
    phase: () => state.phase,
    turn: () => state.turn,
    began: () => state.began,
    speakerLocked: () => state.locked,
    vouches: (onset, end) =>
      state.vouched || (state.vouchRange !== undefined && onset < state.vouchRange[1] && end > state.vouchRange[0]),
    speechEnd: () => state.speechEnd,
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
    await hear(LOUD);
    expect(heard).toEqual([{ words: 'Hold on.', onsetUnit: expect.any(Number) }]);
  });

  test('inside a turn that is finishing too', async () => {
    const { port, hear, heard } = await rig({ phase: 'working' });
    port.next = { keyword: 'WAIT', agoS: 0.1 };
    await hear(LOUD);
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

  test('inside a turn the same loudness and echo guards apply as with none open', async () => {
    for (const phase of ['hearing', 'working'] as const) {
      const echoed = await rig({ phase, echo: ['we', 'will', 'stop', 'the', 'server'] });
      echoed.port.next = STOP;
      await echoed.hear(LOUD);
      expect(echoed.heard).toHaveLength(0);
      const quiet = await rig({ phase });
      quiet.port.next = STOP;
      await quiet.hear(QUIET);
      expect(quiet.heard).toHaveLength(0);
      expect(quiet.keywords.withKeyword('.')).toBe('.');
    }
  });

  test('a quiet keyword unit is not made loud by LATER audio: the loudness is read to the unit the keyword ended in', async () => {
    for (const phase of ['idle', 'hearing'] as const) {
      const { port, hear, heard } = await rig({ phase });
      for (let at = 0; at < 8; at += 1) await hear(QUIET);
      // The hit for the quiet unit comes back after the next, loud, unit was heard.
      let release: (hit: KeywordHit) => void = () => undefined;
      port.feed = async samples => {
        port.fed.push(samples);
        return await new Promise<KeywordHit | undefined>(resolve => (release = resolve));
      };
      await hear(QUIET);
      port.feed = async samples => (port.fed.push(samples), undefined);
      await hear(LOUD);
      release(STOP);
      await Bun.sleep(0);
      expect(heard).toHaveLength(0);
    }
  });

  test('a keyword that began outside the open turn’s own audio is not its: before it began, or after it finished, or a turn that did not begin over the reply', async () => {
    const early = await rig({ phase: 'hearing', began: 30 });
    early.port.next = STOP;
    await early.hear(LOUD);
    expect(early.heard).toHaveLength(0);
    const none = await rig({ phase: 'hearing', began: undefined });
    none.port.next = STOP;
    await none.hear(LOUD);
    expect(none.heard).toHaveLength(0);
    expect(none.keywords.withKeyword('.')).toBe('.');
    // The turn's audio was cut after unit 2 (the session says so, EXCLUSIVE after it); a keyword that began later is the next one's.
    const late = await rig({ phase: 'hearing' });
    await late.hear(LOUD);
    await late.hear(LOUD);
    late.state.phase = 'working';
    late.keywords.turnEnded(3, 2);
    await late.hear(LOUD);
    for (let at = 0; at < 6; at += 1) await late.hear(LOUD);
    late.port.next = { keyword: 'STOP', agoS: 0.1 };
    await late.hear(LOUD);
    expect(late.heard).toHaveLength(0);
  });

  test('the end of the turn is EXCLUSIVE: a hit whose keyword began in the last unit is the turn’s, one that began in the next is not', async () => {
    // Units 0-9 are heard; the turn's audio was cut after unit 4, so unit 5 is the first one that is not its.
    const run = async (agoS: number, units: number) => {
      const r = await rig({ phase: 'hearing', began: 0 });
      for (let at = 0; at < units; at += 1) await r.hear(LOUD);
      r.state.phase = 'working';
      r.keywords.turnEnded(3, 4.6);
      r.port.next = { keyword: 'STOP', agoS };
      await r.hear(LOUD);
      return r.heard;
    };
    // The hit lands in unit 9 (ends at 10): 5 units (0.2 s) before that is unit 5; 6 units is unit 4.
    expect(await run(0.2, 9)).toHaveLength(0);
    expect(await run(0.24, 9)).toHaveLength(1);
  });

  test('a delayed hit from before a turn is not its: the keyword must overlap the turn’s own audio, not only sit two units before it', async () => {
    const r = await rig({ phase: 'idle', began: 3 });
    await r.hear(LOUD);
    // Unit 1 is fed; its answer comes after the turn that began in unit 3 opened.
    let release: (hit: KeywordHit) => void = () => undefined;
    r.port.feed = async samples => {
      r.port.fed.push(samples);
      return await new Promise<KeywordHit | undefined>(resolve => (release = resolve));
    };
    await r.hear(LOUD);
    r.port.feed = async samples => (r.port.fed.push(samples), undefined);
    r.state.phase = 'hearing';
    await r.hear(LOUD);
    await r.hear(LOUD);
    release({ keyword: 'STOP', agoS: 0.04 });
    await Bun.sleep(0);
    expect(r.heard).toHaveLength(0);
    expect(r.keywords.withKeyword('.')).toBe('.');
  });

  test('a hit that answers after its turn settled is dropped, not turned into a bare stop', async () => {
    const r = await rig({ phase: 'hearing', began: 0 });
    for (let at = 0; at < 10; at += 1) await r.hear(LOUD);
    // The turn's audio ended after unit 9; the session settled it, and only then does the spotter answer for unit 5.
    r.keywords.turnEnded(3, 9);
    r.state.phase = 'idle';
    r.port.next = { keyword: 'STOP', agoS: 0.3 };
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(0);
    // The same word said after that audio is a new stop.
    const after = await rig({ phase: 'idle' });
    after.keywords.turnEnded(3, 9);
    for (let at = 0; at < 12; at += 1) await after.hear(LOUD);
    after.port.next = { keyword: 'STOP', agoS: 0.1 };
    await after.hear(LOUD);
    expect(after.heard.map(item => item.words)).toEqual(['Stop.']);
  });

  test('with the speaker lock locked, a keyword with no turn open cuts nothing on its own (the gate has not judged that voice)', async () => {
    const r = await rig({ phase: 'idle' });
    r.state.locked = true;
    await r.hear(LOUD);
    r.port.next = STOP;
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(0);
    // …and a spotter-only stop in a turn that is open or finishing is not published as live words while locked (the page cuts on words
    // before the gate's verdict), but it is kept for the final words.
    for (const phase of ['hearing', 'working'] as const) {
      const open = await rig({ phase });
      open.state.locked = true;
      open.port.next = STOP;
      await open.hear(LOUD);
      expect(open.heard).toHaveLength(0);
      // The hit is KEPT for the turn's final words (the lock's gate judges it there like any stop), never shown as live words until a
      // window of the caller covers it.
      expect(open.keywords.withKeyword('.')).toBe('.');
      expect(open.keywords.usedFor(3)).toBeUndefined();
      // No window of the caller covers it yet: not even the final words are the hit's (a television's "stop" is never the caller's words).
      expect(open.keywords.withKeyword('S.', true)).toBe('S.');
      expect(open.keywords.usedFor(3)).toBeUndefined();
      open.state.vouched = true;
      expect(open.keywords.withKeyword('S.', true)).toBe('Stop.');
      expect(open.keywords.usedFor(3)).toMatchObject({ onsetUnit: expect.any(Number), endUnit: expect.any(Number) });
      expect(open.keywords.usedFor(4)).toBeUndefined();
      expect(open.keywords.withKeyword('Check the build.', true)).toBe('Check the build.');
      // Unlocked, the same hit is published as live words at once.
      const free = await rig({ phase });
      free.port.next = STOP;
      await free.hear(LOUD);
      expect(free.heard.map(item => item.words)).toEqual(['Stop.']);
    }
  });

  test('while locked a hit is shown as live words once a window of the caller covers it, not before', async () => {
    const r = await rig({ phase: 'hearing' });
    r.state.locked = true;
    r.port.next = STOP;
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(0);
    r.state.vouched = true;
    await r.hear(LOUD);
    expect(r.heard.map(item => item.words)).toEqual(['Stop.']);
    expect(r.keywords.withKeyword('.')).toBe('Stop.');
  });

  test('while locked a "no" is ignored and starts no quiet window: the owner\'s "Stop." right after it is still heard', async () => {
    const r = await rig({ phase: 'hearing' });
    r.state.locked = true;
    r.port.next = { keyword: 'NO', agoS: 0.2 };
    await r.hear(LOUD);
    r.port.next = STOP;
    await r.hear(LOUD);
    r.state.vouched = true;
    expect(r.keywords.withKeyword('S.', true)).toBe('Stop.');
  });

  test('while locked an unvouched "Stop" (another voice) starts no quiet window: the owner\'s "Stop" 2 s later still reaches the spotter and is shown once vouched', async () => {
    const r = await rig({ phase: 'hearing' });
    r.state.locked = true;
    r.port.next = STOP; // a television: no window of the caller covers it
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(0);
    r.advance(2_000);
    r.port.next = STOP; // the owner
    await r.hear(LOUD);
    expect(r.port.fed).toHaveLength(2); // the spotter heard it: no quiet window followed the television
    r.state.vouched = true; // a window of the caller now covers it
    await r.hear(LOUD);
    expect(r.heard.map(item => item.words)).toEqual(['Stop.']);
    // Once a hit is accepted the quiet window starts: one word is one cut.
    await r.hear(LOUD);
    expect(r.port.fed).toHaveLength(2);
  });

  test('while locked the owner\'s pending "Stop" is kept when a television\'s "Stop" comes 1.6 s later: the owner\'s own window still vouches for it, the television\'s is dropped', async () => {
    const r = await rig({ phase: 'hearing' });
    r.state.locked = true;
    r.port.next = STOP; // the owner: unit 0, no window covers it yet
    await r.hear(LOUD);
    for (let at = 0; at < 39; at += 1) await r.hear(LOUD);
    r.port.next = STOP; // a television, 1.6 s later
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(0);
    r.state.vouchRange = [-5, 2]; // the owner's window resolves: it covers the owner's stop, not the television's
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(1);
    expect(r.heard[0]?.onsetUnit).toBeLessThan(2);
    expect(r.keywords.withKeyword('S.', true)).toBe('Stop.');
    expect(r.keywords.usedFor(3)?.onsetUnit).toBeLessThan(2);
  });

  test('while locked the owner\'s pending "Stop" survives any number of television "Stop"s while its window is delayed: it is vouched once, and the television\'s never stop anything', async () => {
    const r = await rig({ phase: 'hearing' });
    r.state.locked = true;
    r.port.next = STOP; // the owner: unit 0, its window is delayed (under load)
    await r.hear(LOUD);
    for (let tv = 0; tv < 6; tv += 1) {
      for (let at = 0; at < 5; at += 1) await r.hear(LOUD); // 0.2 s: a television's next "Stop"
      r.port.next = STOP;
      await r.hear(LOUD);
    }
    expect(r.heard).toHaveLength(0);
    r.state.vouchRange = [-5, 2]; // the owner's window resolves: it covers the owner's stop only
    await r.hear(LOUD);
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(1);
    expect(r.heard[0]?.onsetUnit).toBeLessThan(2);
    expect(r.keywords.withKeyword('S.', true)).toBe('Stop.');
  });

  test('while locked television "Stop"s no window covers stop nothing, however many follow', async () => {
    const r = await rig({ phase: 'hearing' });
    r.state.locked = true;
    for (let tv = 0; tv < 6; tv += 1) {
      r.port.next = STOP;
      await r.hear(LOUD);
      for (let at = 0; at < 10; at += 1) await r.hear(LOUD);
    }
    r.state.vouchRange = [-500, -400]; // the caller's windows cover none of them
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(0);
  });

  test('while locked a pending "Stop" no window judged in 40 s (twice the 20 s final-decode base) is let go: a window that resolves late covers nothing', async () => {
    const r = await rig({ phase: 'hearing' });
    r.state.locked = true;
    r.port.next = STOP; // unit 0
    await r.hear(LOUD);
    r.advance(40_100);
    await r.hear(LOUD);
    r.state.vouchRange = [-5, 2];
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(0);
  });

  test('while locked the memory guard drops the NEWEST unvouched hit, so the owner\'s oldest pending "Stop" still counts after 40 television "Stop"s', async () => {
    const r = await rig({ phase: 'hearing' });
    r.state.locked = true;
    r.port.next = STOP; // the owner: unit 0
    await r.hear(LOUD);
    for (let tv = 0; tv < 40; tv += 1) {
      r.port.next = STOP;
      await r.hear(LOUD);
      await r.hear(LOUD);
    }
    r.state.vouchRange = [-5, 2];
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(1);
    expect(r.heard[0]?.onsetUnit).toBeLessThan(2);
  });

  test('while a turn is open a keyword must lie inside the audio that belongs to it now: its last speech plus the margin', async () => {
    // Heard in unit 9 (ends at 10), the keyword began 0.2 s (5 units) before that: unit 5.
    const run = async (speechEnd: number | undefined) => {
      const r = await rig({ phase: 'hearing', began: 0 });
      for (let at = 0; at < 9; at += 1) await r.hear(LOUD);
      r.state.speechEnd = speechEnd;
      r.port.next = { keyword: 'STOP', agoS: 0.2 };
      await r.hear(LOUD);
      return r;
    };
    // The turn's audio reaches into unit 5 (last sample there): the keyword is its.
    expect((await run(5.9)).heard.map(item => item.words)).toEqual(['Stop.']);
    // Its audio ended in unit 4: the keyword began after it, so it is not the turn's: no words, no hit kept for the final words.
    const past = await run(4.9);
    expect(past.heard).toHaveLength(0);
    expect(past.keywords.withKeyword('.')).toBe('.');
    // Nothing places the turn's audio: no keyword is its.
    expect((await run(undefined)).heard).toHaveLength(0);
  });

  test('a hit recorded while the turn was open is dropped when the turn ends before it', async () => {
    const r = await rig({ phase: 'hearing', began: 0 });
    for (let at = 0; at < 9; at += 1) await r.hear(LOUD);
    r.port.next = { keyword: 'STOP', agoS: 0.2 };
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(1);
    expect(r.keywords.withKeyword('.', true)).toBe('Stop.');
    // The keyword began in unit 5; the turn's audio was cut after unit 4 (exclusive end 5): the hit is not the turn's final words.
    r.state.phase = 'working';
    r.keywords.turnEnded(3, 4.5);
    expect(r.keywords.withKeyword('.', true)).toBe('.');
    // …and one that lies inside the end it was cut at stays.
    const inside = await rig({ phase: 'hearing', began: 0 });
    for (let at = 0; at < 9; at += 1) await inside.hear(LOUD);
    inside.port.next = { keyword: 'STOP', agoS: 0.2 };
    await inside.hear(LOUD);
    inside.state.phase = 'working';
    inside.keywords.turnEnded(3, 5.5);
    expect(inside.keywords.withKeyword('.', true)).toBe('Stop.');
  });

  test('only a stop-class keyword is a turn of its own: a "no" heard with no turn open is nothing', async () => {
    const r = await rig({ phase: 'idle' });
    await r.hear(LOUD);
    r.port.next = { keyword: 'NO', agoS: 0.1 };
    await r.hear(LOUD);
    expect(r.heard).toHaveLength(0);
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
  test('are the keyword only when the recogniser wrote no message, and its own whenever it did', async () => {
    const { port, hear, keywords } = await rig({ phase: 'hearing' });
    expect(keywords.withKeyword('S.')).toBe('S.');
    port.next = STOP;
    await hear(LOUD);
    for (const nothing of ['', '.', 'S.', 'Mm-hm.']) expect(keywords.withKeyword(nothing)).toBe('Stop.');
    for (const nothing of ['', '.', 'S.', 'Mm-hm.']) expect(keywords.withKeyword(nothing, true)).toBe('Stop.');
    expect(keywords.withKeyword('Stop it please.')).toBe('Stop it please.');
  });

  test('a keyword is never a message: the FINAL words take a stop-class keyword only, never a "no" the recogniser did not write', async () => {
    const { port, hear, keywords } = await rig({ phase: 'hearing' });
    port.next = { keyword: 'NO', agoS: 0.1 };
    await hear(LOUD);
    // The words the page cuts on may show it; what is SENT never does.
    expect(keywords.withKeyword('.')).toBe('No.');
    for (const nothing of ['', '.', 'S.', 'Mm-hm.']) expect(keywords.withKeyword(nothing, true)).toBe(nothing);
  });

  test('a person’s sentence is never replaced: "I know, just use the other file." with a NO heard in it stays', async () => {
    const { port, hear, keywords } = await rig({ phase: 'hearing' });
    port.next = { keyword: 'NO', agoS: 0.2 };
    await hear(LOUD);
    expect(keywords.withKeyword('I know, just use the other file.')).toBe('I know, just use the other file.');
    expect(keywords.withKeyword('Use the other file.')).toBe('Use the other file.');
    expect(keywords.withKeyword('Mm-hm.')).toBe('No.');
  });

  test('with no hit the recogniser’s words are always returned as they are', async () => {
    const { keywords } = await rig({ phase: 'hearing' });
    for (const text of ['', '.', 'S.', 'I know, just use the other file.'])
      expect(keywords.withKeyword(text)).toBe(text);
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
  test('are pinned by size and SHA-256, at one release, on a host Install declares', () => {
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
      // One published release of the project's own litert-torch repository, each file under its own name (the bytes are the pins above).
      expect(url.pathname).toMatch(
        /^\/kirinnee\/litert-torch\/releases\/download\/sherpa-kws-zipformer-gigaspeech-3\.3m-v1\/[\w.-]+$/u,
      );
    }
  });

  test('every host the model is fetched from, and the one it is sent on to, is a host Install declares', () => {
    const declared = (host: string): boolean =>
      ENGINE_HOSTS.some(entry => entry === host || (entry.startsWith('*.') && host.endsWith(entry.slice(1))));
    // A GitHub release answers with a redirect to its asset host; ModelScope sent the file from a CDN host the manifest never named, so
    // every fetch was refused (16 of 16 on the owner's preview, Dec 18 to 22) and the spotter never loaded.
    for (const file of KWS_FILES) {
      expect(declared(new URL(file.url).hostname)).toBe(true);
      expect(new URL(file.url).hostname).not.toContain('modelscope');
    }
    expect(declared('release-assets.githubusercontent.com')).toBe(true);
    expect(declared('cdn-lfs-cn-1.modelscope.cn')).toBe(false);
    expect(ENGINE_HOSTS.filter(host => host.includes('modelscope'))).toEqual([]);
  });

  test('the notice names the model, its source, the weights’ licence and the GigaSpeech data terms', () => {
    for (const part of [
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01',
      'https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models',
      'https://github.com/kirinnee/litert-torch/releases/tag/sherpa-kws-zipformer-gigaspeech-3.3m-v1',
      'Apache-2.0',
      'GigaSpeech',
      'non-commercial research and educational',
      'https://huggingface.co/datasets/speechcolab/gigaspeech',
    ])
      expect(KWS_NOTICE).toContain(part);
  });
});
