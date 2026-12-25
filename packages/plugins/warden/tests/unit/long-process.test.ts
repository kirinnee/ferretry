import { describe, expect, it } from 'bun:test';
import {
  LongProcessService,
  lineShape,
  readLook,
  screenKeys,
  stepLongProcess,
  type LongState,
} from '../../daemon/lib/long-process.ts';

const MIN = 60_000;
const T0 = 1_000_000_000_000;
const loopScreen = (n: number): string =>
  `retrying fetch (attempt ${n}) at 10:${String(n % 60).padStart(2, '0')}:00\nerror: connection refused`;
const buildScreen = (n: number): string => `compiling module-${'abcdefghij'[n % 10]}-${n}\n[${n}/900] building`;

/** Runs the looks at the given minutes; returns every step. */
function run(
  at: readonly number[],
  facts: (minute: number) => { cpuSeconds?: number; screen?: string; filesSignature?: string },
  argv = 'sleep',
  declared = false,
) {
  let state: LongState | undefined;
  return at.map(minute => {
    const step = stepLongProcess({
      state,
      key: 'pid:7',
      nowMs: T0 + minute * MIN,
      facts: facts(minute),
      argv,
      declared,
    });
    state = step.state;
    return { minute, step };
  });
}

describe('line shape', () => {
  it('takes clocks, counters and ids out', () => {
    expect(lineShape('retrying (attempt 41) at 10:04:09 id deadbeef12')).toBe(
      lineShape('retrying (attempt 42) at 10:04:10 id cafebabe99'),
    );
  });
  it('keeps what is said', () => {
    expect(screenKeys('error A').shapeKey).not.toBe(screenKeys('error B').shapeKey);
  });
});

describe('readLook', () => {
  const previous = { at: 0, reading: 'unknown' as const, cpuSeconds: 10, ...screenKeys(loopScreen(1)) };
  it('real: the processor worked while the screen is quiet', () => {
    expect(readLook(previous, { cpuSeconds: 40, screen: loopScreen(1) })).toBe('real');
  });
  it('loop: the same lines again with a moving clock, whatever the processor does', () => {
    expect(readLook(previous, { cpuSeconds: 900, screen: loopScreen(2) })).toBe('loop');
  });
  it('dead: no processor time, no output', () => {
    expect(readLook(previous, { cpuSeconds: 10.5, screen: loopScreen(1) })).toBe('dead');
  });
  it('unknown without processor time: a quiet screen alone does not prove dead', () => {
    expect(readLook(previous, { screen: loopScreen(1) })).toBe('unknown');
  });
  it('real: new things said', () => {
    expect(readLook(previous, { cpuSeconds: 10, screen: 'linking\nwrote dist/app' })).toBe('real');
  });
});

describe('the five rows', () => {
  it('a quiet real build is left alone', () => {
    const steps = run([0, 30, 60, 120, 240], m => ({ cpuSeconds: m * 50, screen: buildScreen(0) }), 'cargo');
    expect(steps.some(({ step }) => step.kind === 'sure')).toBe(false);
  });
  it('a loop with a changing clock is found, and only on the second look that agrees', () => {
    const steps = run([0, 15, 45, 105], m => ({ cpuSeconds: 100 + m, screen: loopScreen(m) }));
    expect(steps.map(({ step }) => step.kind)).toEqual(['waiting', 'looked', 'sure', 'looked']);
    const sure = steps[2]?.step;
    expect(sure?.kind === 'sure' && sure.sentence).toContain('again and again');
  });
  it('one agreeing look is not enough', () => {
    const steps = run([0, 15], m => ({ cpuSeconds: 100, screen: loopScreen(m) }));
    expect(steps.some(({ step }) => step.kind === 'sure')).toBe(false);
  });
  it('a dead command (no processor, no output) is sure after two looks', () => {
    const steps = run([0, 15, 45], () => ({ cpuSeconds: 5, screen: 'waiting' }));
    expect(steps.at(-1)?.step.kind).toBe('sure');
  });
  it('declared or known long work is first looked at after 30 minutes', () => {
    const early = run([0, 20], () => ({ cpuSeconds: 5, screen: 'x' }), 'cargo build');
    expect(early.at(-1)?.step.kind).toBe('waiting');
    const declared = run([0, 20], () => ({ cpuSeconds: 5, screen: 'x' }), 'sleep', true);
    expect(declared.at(-1)?.step.kind).toBe('waiting');
    const plain = run([0, 20], () => ({ cpuSeconds: 5, screen: 'x' }), 'sleep');
    expect(plain.at(-1)?.step.kind).toBe('looked');
  });
  it('another command key restarts the story', () => {
    const first = stepLongProcess({ state: undefined, key: 'pid:1', nowMs: T0, facts: {}, declared: false });
    const second = stepLongProcess({
      state: first.state,
      key: 'pid:2',
      nowMs: T0 + 40 * MIN,
      facts: {},
      declared: false,
    });
    expect(second.kind).toBe('waiting');
    expect(second.state.since).toBe(T0 + 40 * MIN);
  });
});

describe('LongProcessService', () => {
  const sample = (n: number, cpu: number) => ({
    subprocessKey: 'pid:9',
    pane: loopScreen(n),
    treeCpuMs: cpu,
    subprocessName: 'sleep',
  });
  it('tells the lead once, with the facts, never more', async () => {
    const told: string[] = [];
    const service = new LongProcessService({
      tell: async input => {
        told.push(input.sentence);
        return true;
      },
    });
    for (const minute of [0, 15, 45, 105, 165, 225])
      await service.look({ id: 'a', mode: 'auto' }, sample(minute, 1000), T0 + minute * MIN, false);
    expect(told.length).toBe(1);
    expect(told[0]).toContain('`sleep`');
  });
  it('a line that was not taken is tried at the next look', async () => {
    let calls = 0;
    const service = new LongProcessService({
      tell: async () => {
        calls += 1;
        return calls > 1;
      },
    });
    for (const minute of [0, 15, 45, 105, 165])
      await service.look({ id: 'a' }, sample(minute, 1000), T0 + minute * MIN, false);
    expect(calls).toBe(2);
  });
  it('real work holds the nudge back; no command forgets', async () => {
    const service = new LongProcessService({ tell: async () => true });
    await service.look({ id: 'b' }, { subprocessKey: 'pid:1', pane: 'a', treeCpuMs: 0 }, T0, false);
    expect(
      await service.look({ id: 'b' }, { subprocessKey: 'pid:1', pane: 'b', treeCpuMs: 90_000 }, T0 + 16 * MIN, false),
    ).toBe(true);
    expect(await service.look({ id: 'b' }, {}, T0 + 17 * MIN, false)).toBe(false);
  });
});
