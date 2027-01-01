import { describe, expect, it } from 'bun:test';
import { meaningfulPaneText as meaningful } from '../../daemon/lib/liveness.ts';
import { type LivenessTarget, WardenLivenessMonitor } from '../../daemon/lib/liveness-monitor.ts';
import { susFindings } from '../../daemon/lib/sus.ts';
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
  it('a loop that burns the processor is not called a loop', () => {
    expect(readLook(previous, { cpuSeconds: 900, screen: loopScreen(2) })).toBe('real');
  });
  it('real: the processor worked while the screen is quiet', () => {
    expect(readLook(previous, { cpuSeconds: 40, screen: loopScreen(1) })).toBe('real');
  });
  it('loop: the same lines again with a moving clock, the processor idle', () => {
    expect(readLook(previous, { cpuSeconds: 10.5, screen: loopScreen(2) })).toBe('loop');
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
  it('real: files changed in its folder, though the processor and the screen are quiet', () => {
    const withFiles = { ...previous, filesSignature: '12:100' };
    expect(readLook(withFiles, { cpuSeconds: 10, screen: loopScreen(1), filesSignature: '13:140' })).toBe('real');
  });
  it('dead: the same files, the same screen and an idle processor are still dead, and a files reading missing on either side is no evidence', () => {
    const withFiles = { ...previous, filesSignature: '12:100' };
    expect(readLook(withFiles, { cpuSeconds: 10, screen: loopScreen(1), filesSignature: '12:100' })).toBe('dead');
    expect(readLook(previous, { cpuSeconds: 10, screen: loopScreen(1), filesSignature: '13:140' })).toBe('dead');
    expect(readLook(withFiles, { cpuSeconds: 10, screen: loopScreen(1) })).toBe('dead');
  });
});

describe('the five rows', () => {
  it('a quiet real build is left alone', () => {
    const steps = run([0, 30, 60, 120, 240], m => ({ cpuSeconds: m * 50, screen: buildScreen(0) }), 'cargo');
    expect(steps.some(({ step }) => step.kind === 'sure')).toBe(false);
  });
  it('a loop with a changing clock is found, and only on the second look that agrees', () => {
    const steps = run([0, 15, 45, 105], m => ({ cpuSeconds: 100, screen: loopScreen(m) }));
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
  it.each([
    ['wrote a moment ago: nobody is told', 1, []],
    ['wrote 19 minutes ago: nobody is told', 19, []],
    ['wrote 20 minutes ago, so it waits for the loop: told at that look', 20, [45]],
    ['wrote by a clock one minute ahead: nobody is told', -1, []],
    ['wrote by a clock two minutes ahead, which proves nothing: told at that look', -2, [45]],
  ] as const)('a loop beside a ferret whose model %s', async (_what, quiet, minutes) => {
    const told: number[] = [];
    const why: string[] = [];
    let now = 0;
    const service = new LongProcessService({
      tell: async () => {
        told.push(now);
        return true;
      },
      noteState: (what, detail) => void (what === 'warden: long-process word' && why.push(detail.why)),
    });
    for (const minute of [0, 15, 45, 105]) {
      now = minute;
      const at = new Date(T0 + (minute - quiet) * MIN).toISOString();
      await service.look(
        { id: 'a', mode: 'auto' },
        { ...sample(minute, 1000), model: { at } },
        T0 + minute * MIN,
        false,
      );
    }
    expect(told).toEqual([...minutes]);
    // The silence is explained in the journal, once for each look that would have told.
    expect(why).toEqual(minutes.length === 0 ? ['the ferret works on', 'the ferret works on'] : []);
  });
  it('a loop is told at the next look once its ferret has stopped working', async () => {
    const told: number[] = [];
    let now = 0;
    const service = new LongProcessService({
      tell: async () => {
        told.push(now);
        return true;
      },
    });
    for (const minute of [0, 15, 45, 105, 165]) {
      now = minute;
      const model = { at: new Date(T0 + Math.min(minute, 44) * MIN).toISOString() };
      await service.look({ id: 'a', mode: 'auto' }, { ...sample(minute, 1000), model }, T0 + minute * MIN, false);
    }
    expect(told).toEqual([105]);
  });
  it('real work holds the nudge back; no command forgets', async () => {
    const service = new LongProcessService({ tell: async () => true });
    await service.look({ id: 'b' }, { subprocessKey: 'pid:1', pane: 'a', treeCpuMs: 0 }, T0, false);
    expect(
      await service.look({ id: 'b' }, { subprocessKey: 'pid:1', pane: 'b', treeCpuMs: 90_000 }, T0 + 16 * MIN, false),
    ).toBe('working');
    expect(await service.look({ id: 'b' }, { subprocessAlive: false }, T0 + 17 * MIN, false)).toBe('quiet');
  });
});

/** A real Claude screen: its own running clock and token count move by themselves under the command's last output. */
const claudeScreen = (minute: number, output: string): string =>
  [
    output,
    '',
    `✻ Running… (${minute}m ${(minute * 7) % 60}s · ↓ 1200 tokens · esc to interrupt)`,
    '',
    '──────────────────────────────',
    '> ',
    '  ? for shortcuts',
  ].join('\n');

describe('the rows a reader asked for', () => {
  it('a quiet real build under a moving Claude clock, processor growing = never a word', () => {
    const steps = run(
      [0, 30, 60, 120, 240],
      m => ({ cpuSeconds: m * 40, screen: meaningful(claudeScreen(m, 'compiling crate')) }),
      'cargo',
    );
    expect(steps.some(({ step }) => step.kind === 'sure')).toBe(false);
    expect(steps.every(({ step }) => step.kind !== 'sure' && step.hold)).toBe(true);
  });
  it('the same without processor time is dead, after two looks', () => {
    const steps = run([0, 15, 45], m => ({
      cpuSeconds: 5,
      screen: meaningful(claudeScreen(m, 'waiting for the lock')),
    }));
    expect(steps.at(-1)?.step.kind).toBe('sure');
  });
  it('a counter going up is never a loop', () => {
    const steps = run([0, 15, 45, 105], m => ({ cpuSeconds: 5, screen: `[${m + 1}/900] building\ncompiling` }));
    expect(steps.some(({ step }) => step.kind === 'sure')).toBe(false);
  });
  it('the dead sentence says to look before stopping it', () => {
    const steps = run([0, 15, 45], () => ({ cpuSeconds: 5, screen: 'waiting' }));
    const sure = steps.at(-1)?.step;
    expect(sure?.kind === 'sure' && sure.sentence).toContain('look before you stop it');
  });
});

describe('through a real monitor: the old quiet flag and the look', () => {
  const TICK = 30_000;
  const START = Date.parse('2026-12-20T12:00:00.000Z');
  const options = {
    susThinkingSeconds: 900,
    susSubprocessSeconds: 600,
    tickSeconds: 30,
    turnState: 'working' as const,
  };
  const target: LivenessTarget = { id: 's1', status: 'running', turn: 1, mode: 'auto', waiting: false };

  /** A ferret waiting on one command under a running Claude clock; the processor of the tree grows `cpuPerTick` ms a tick. */
  async function flagsAfter(minutes: number, cpuPerTick: number, alternating = false): Promise<readonly string[]> {
    const step = alternating ? TICK / 2 : TICK;
    let now = START;
    let tick = 0;
    const service = new LongProcessService({ tell: async () => true });
    const monitor = new WardenLivenessMonitor(
      {
        targets: async () => [target],
        sample: async () =>
          // Alternating: every second look carries the screen alone (nothing about any command, no transcript).
          alternating && tick % 2 === 1
            ? { paneHash: `h${tick}`, pane: claudeScreen(Math.floor(tick / 2), 'compiling crate') }
            : {
                paneHash: `h${tick}`,
                transcriptHash: 'same',
                pane: claudeScreen(Math.floor(tick / 2), 'compiling crate'),
                subprocessAlive: true,
                subprocessKey: 'pid:40',
                treeCpuMs: tick * cpuPerTick,
                subprocessName: 'cargo',
              },
        longProcess: async (who, sample, at, declared) => await service.look(who, sample, at, declared),
        nowMs: () => now,
      },
      step / 1000,
    );
    monitor.arm();
    const seen = new Set<string>();
    for (; tick < (minutes * 60_000) / step; tick += 1) {
      await monitor.tick({ nudgeAllowed: false });
      now += step;
      for (const finding of susFindings(monitor.ledger('s1') ?? {}, now, options)) seen.add(finding.kind);
    }
    return [...seen];
  }

  it('a quiet real build for 40 minutes: the old command flag says nothing', async () => {
    expect(await flagsAfter(40, 5_000)).not.toContain('sus_subprocess');
  });
  it('a dead command under a running clock: the old flag still comes', async () => {
    expect(await flagsAfter(100, 0)).toContain('sus_subprocess');
  });
  it('a quiet real build for 45 minutes, a screen-only look between every two whole ones: the old flag says nothing', async () => {
    expect(await flagsAfter(45, 400, true)).not.toContain('sus_subprocess');
  });
});

describe('the processor read tick by tick (the activity, not two instants)', () => {
  const tickRun = async (minutes: number, cpuMs: (tick: number) => number, screen: (tick: number) => string) => {
    const told: string[] = [];
    const service = new LongProcessService({ tell: async input => (told.push(input.sentence), true) });
    for (let tick = 0; tick < minutes * 2; tick += 1)
      await service.look(
        { id: 'a', mode: 'auto' },
        { subprocessKey: 'pid:5', pane: screen(tick), treeCpuMs: cpuMs(tick), subprocessName: 'sh' },
        T0 + tick * 30_000,
        false,
      );
    return told;
  };
  it('many short programs coming and going, a quiet screen, 3 hours: never a word', async () => {
    const wobble = [800, 1400, 300, 1100, 500, 1500, 900];
    const told = await tickRun(
      180,
      tick => wobble[tick % wobble.length] ?? 0,
      () => 'running the hooks',
    );
    expect(told).toEqual([]);
  });
  it('a retry loop with a tiny curl is found: one word', async () => {
    const told = await tickRun(
      120,
      tick => (tick % 2 === 0 ? 0 : 20),
      tick => loopScreen(tick),
    );
    expect(told.length).toBe(1);
    expect(told[0]).toContain('look before you stop it');
  });
});

describe('screen-only looks between whole ones (a look every 15 s, the whole look every 30 s)', () => {
  /** Even ticks are whole looks, odd ticks are screen-only: the screen and nothing about any command. */
  const alternate = async (minutes: number, whole: (n: number) => { treeCpuMs: number; pane: string }) => {
    const told: string[] = [];
    const holds: string[] = [];
    const service = new LongProcessService({ tell: async input => (told.push(input.sentence), true) });
    for (let tick = 0; tick <= minutes * 4; tick += 1) {
      const sample =
        tick % 2 === 0
          ? { subprocessAlive: true, subprocessKey: 'pid:5', subprocessName: 'sh', ...whole(tick / 2) }
          : { pane: `screen only look ${tick}` };
      holds.push(await service.look({ id: 'a', mode: 'auto' }, sample, T0 + tick * 15_000, false));
    }
    return { told, holds };
  };
  it('a real quiet build for 45 minutes: never a word, the answer never flips', async () => {
    const { told, holds } = await alternate(45, n => ({ treeCpuMs: n * 400, pane: 'compiling' }));
    expect(told).toEqual([]);
    expect(holds).not.toContain('quiet');
    // Movement is only what a look really read: once in the half hour between two looks, never at the waiting in between.
    expect(holds.filter(hold => hold === 'working').length).toBe(2);
  });
  it('a dead command for 50 minutes: one word, and the screen-only looks do not count as looks', async () => {
    const { told } = await alternate(50, () => ({ treeCpuMs: 1_000, pane: 'waiting' }));
    expect(told.length).toBe(1);
  });
  it('a kept answer is not kept for ever: a ferret with no whole look for 3 minutes holds nothing', async () => {
    const service = new LongProcessService({ tell: async () => true });
    const whole = { subprocessAlive: true, subprocessKey: 'pid:5', treeCpuMs: 0, pane: 'x', subprocessName: 'sh' };
    expect(await service.look({ id: 'a' }, whole, T0, false)).toBe('waiting');
    expect(await service.look({ id: 'a' }, { pane: 'y' }, T0 + 60_000, false)).toBe('waiting');
    expect(await service.look({ id: 'a' }, { pane: 'y' }, T0 + 3 * MIN, false)).toBe('quiet');
  });
  it('a look that cannot be read is warned about by name, holds nothing and never throws', async () => {
    const warned: { what: string; ferret: string; error: string }[] = [];
    const service = new LongProcessService({
      tell: async () => true,
      warn: (what, detail) => warned.push({ what, ...detail }),
    });
    // A screen that is not text makes the look itself fail: the Warden's tick must go on.
    const broken = { subprocessKey: 'pid:5', treeCpuMs: 0, pane: 42 as unknown as string, subprocessName: 'sh' };
    expect(await service.look({ id: 'a' }, broken, T0, false)).toBe('quiet');
    expect(warned).toHaveLength(1);
    expect(warned[0]?.what).toBe('warden: the long-process look failed');
    expect(warned[0]?.ferret).toBe('a');
    expect(warned[0]?.error).toContain('TypeError');
  });
  it('a look that cannot be read is also fine with no warn port', async () => {
    const service = new LongProcessService({ tell: async () => true });
    const broken = { subprocessKey: 'pid:5', treeCpuMs: 0, pane: 42 as unknown as string, subprocessName: 'sh' };
    expect(await service.look({ id: 'a' }, broken, T0, false)).toBe('quiet');
  });
  it('a whole look that says no command runs ends the kept answer', async () => {
    const service = new LongProcessService({ tell: async () => true });
    const whole = { subprocessAlive: true, subprocessKey: 'pid:5', treeCpuMs: 0, pane: 'x', subprocessName: 'sh' };
    await service.look({ id: 'a' }, whole, T0, false);
    expect(await service.look({ id: 'a' }, { subprocessAlive: false, pane: 'x' }, T0 + 30_000, false)).toBe('quiet');
    expect(await service.look({ id: 'a' }, { pane: 'y' }, T0 + 45_000, false)).toBe('quiet');
  });
});

describe('a command put in the background ends the turn it began in', () => {
  /** Claude Code 2.1.353: a command over 2 minutes goes to the background, the turn ends and the screen says other words (jayde's walk). */
  const turnScreen = 'running tests\n* Cogitating... (esc to interrupt)';
  const restScreen = 'Running in the background (1 shell still running)\n> ';
  const walk = (screenAt: (minute: number) => string, cpu: (minute: number) => number) => {
    let state: LongState | undefined;
    const at = (minute: number, phase: string) => {
      const step = stepLongProcess({
        state,
        key: 'pid:1276175',
        nowMs: T0 + minute * MIN,
        facts: { cpuSeconds: cpu(minute), screen: screenAt(minute) },
        argv: 'sleep',
        declared: false,
        phase,
      });
      state = step.state;
      return step;
    };
    return at;
  };
  it('a dead sleep: the baseline is taken again at the turn end, look 1 reads dead and the word comes at look 2 (45 min)', () => {
    const at = walk(
      minute => (minute < 2 ? turnScreen : restScreen),
      () => 1,
    );
    at(0, 'working');
    at(2, 'your-turn');
    const first = at(15, 'your-turn');
    expect(first.kind === 'looked' && first.reading).toBe('dead');
    expect(at(45, 'your-turn').kind).toBe('sure');
  });
  it('a command that prints after the turn ended is still real', () => {
    const at = walk(
      minute => (minute < 2 ? turnScreen : `compiling module-${String(minute)}\n[${String(minute)}/900] building`),
      () => 1,
    );
    at(0, 'working');
    at(2, 'your-turn');
    const first = at(15, 'your-turn');
    expect(first.kind === 'looked' && first.reading).toBe('real');
  });
  it('a command that works at the processor is real, whatever the screen', () => {
    const at = walk(
      minute => (minute < 2 ? turnScreen : restScreen),
      minute => minute * 3,
    );
    at(0, 'working');
    at(2, 'your-turn');
    const first = at(15, 'your-turn');
    expect(first.kind === 'looked' && first.reading).toBe('real');
  });
  it('the turn state changing AFTER the first look does not take the baseline again', () => {
    const at = walk(
      minute => (minute < 20 ? turnScreen : restScreen),
      () => 1,
    );
    at(0, 'working');
    at(15, 'working');
    at(16, 'your-turn');
    const second = at(45, 'your-turn');
    expect(second.kind === 'looked' && second.reading).toBe('real');
  });
});

describe('a command that only waits for something far away', () => {
  const quiet = () => ({ cpuSeconds: 1, screen: 'waiting for the run to finish\n> ' });
  it('a program named watch keeps the longer window: nothing is told at 45 minutes, the word comes at 90', () => {
    const steps = run([0, 30, 90], quiet, 'watch');
    expect(steps.map(({ step }) => step.kind)).toEqual(['waiting', 'looked', 'sure']);
  });
  it('gh (a CI run of an hour is ordinary) has the longer window too: nothing at 45 minutes', () => {
    const steps = run([0, 30, 90], quiet, 'gh');
    expect(steps.map(({ step }) => step.kind)).toEqual(['waiting', 'looked', 'sure']);
  });
  it('a far wait of an ordinary program (ssh to a slow job) is told at 45 minutes, saying it may only wait elsewhere', () => {
    const steps = run([0, 15, 45], quiet, 'ssh');
    const last = steps[2]?.step;
    expect(steps.map(({ step }) => step.kind)).toEqual(['waiting', 'looked', 'sure']);
    expect(last?.kind === 'sure' && last.sentence).toContain('it only waits for something elsewhere');
  });
});

describe('a gap between whole looks does not make the service forget the command', () => {
  // jayde's second walk (a busy server, an idle ferret): the whole looks came more than two minutes apart now and then, the kept answer
  // had run out, the command was forgotten and began again, so look 1 came every 15 minutes and look 2 never.
  const whole = { subprocessKey: 'pid:9', pane: 'sleeping', treeCpuMs: 1000, subprocessName: 'sleep' };
  const screenOnly = { pane: 'sleeping' };
  it('a screen-only look after the kept answer ran out stops holding but keeps the state: the word still comes at look 2', async () => {
    const told: string[] = [];
    const service = new LongProcessService({
      tell: async input => {
        told.push(input.sentence);
        return true;
      },
    });
    const at = async (minute: number, sample: Parameters<typeof service.look>[1]) =>
      await service.look({ id: 'a', mode: 'auto' }, sample, T0 + minute * MIN, false);
    await at(0, whole);
    await at(5, screenOnly);
    await at(15, whole);
    await at(20, screenOnly);
    await at(45, whole);
    expect(told.length).toBe(1);
  });
  it('a whole look that says no command runs still forgets it', async () => {
    const service = new LongProcessService({ tell: async () => true });
    await service.look({ id: 'a' }, whole, T0, false);
    await service.look({ id: 'a' }, { subprocessAlive: false }, T0 + MIN, false);
    const again = await service.look({ id: 'a' }, whole, T0 + 16 * MIN, false);
    expect(again).toBe('waiting');
  });
});

describe('a command the judge hears of late, because it began behind another one', () => {
  it.each([
    ['unknown: from when it is heard of', undefined, 15],
    ['a minute and a half ago', 1.5, 13.5],
    ['half an hour ago: two minutes, no more', 30, 13],
  ] as const)('should be looked at counted from its true start: %s', async (_what, began, first) => {
    const looked: number[] = [];
    let minute = 0;
    const service = new LongProcessService({ tell: async () => true, note: () => void looked.push(minute) });
    const since = began === undefined ? {} : { commandSinceMs: T0 - began * MIN };
    for (; minute <= 20; minute += 0.5)
      await service.look(
        { id: 'a', mode: 'auto', ...since },
        { subprocessKey: 'pid:9', pane: 'sleeping', treeCpuMs: 1000, subprocessName: 'sleep' },
        T0 + minute * MIN,
        false,
      );
    expect(looked).toEqual([first]);
  });
});

describe('a command that is not the youngest at every look keeps its looks', () => {
  // Terminals names the YOUNGEST running command: every short one Claude starts (a status line, a hook) is the youngest for one look.
  const sleeping = { subprocessKey: 'pid:9', pane: 'sleeping', treeCpuMs: 1000, subprocessName: 'sleep' };
  const blip = (minute: number) => ({
    subprocessKey: `pid:${String(100 + minute)}`,
    pane: 'sleeping',
    treeCpuMs: 20,
    subprocessName: 'sh',
  });
  const walk = async (sampleAt: (minute: number) => Parameters<LongProcessService['look']>[1], minutes: number) => {
    const told: string[] = [];
    const states: string[] = [];
    const service = new LongProcessService({
      tell: async input => {
        told.push(input.sentence);
        return true;
      },
      noteState: (_what, detail) => void states.push(detail.why),
    });
    for (let minute = 0; minute <= minutes; minute += 1)
      await service.look({ id: 'a', mode: 'auto' }, sampleAt(minute), T0 + minute * MIN, false);
    return { told, states };
  };
  it('a dead sleep with a younger command seen every few minutes is still told at look 2 (45 minutes)', async () => {
    const { told } = await walk(minute => (minute % 5 === 2 ? blip(minute) : sleeping), 50);
    expect(told.length).toBe(1);
    expect(told[0]).toContain('`sleep`');
  });
  it('one look that sees no command in between changes nothing', async () => {
    const { told } = await walk(minute => (minute === 20 || minute === 30 ? { subprocessAlive: false } : sleeping), 50);
    expect(told.length).toBe(1);
  });
  it('a command really gone says nothing', async () => {
    const { told } = await walk(minute => (minute < 10 ? sleeping : { subprocessAlive: false }), 120);
    expect(told).toEqual([]);
  });
  it('one that comes back after the parking time begins again: no word at 45 minutes', async () => {
    const { told } = await walk(minute => (minute > 0 && minute < 20 ? { subprocessAlive: false } : sleeping), 50);
    expect(told).toEqual([]);
  });
  it('the journal says why a state started, went aside or came back', async () => {
    const { states } = await walk(minute => (minute === 3 ? blip(minute) : sleeping), 6);
    expect(states).toEqual(['new command', 'another command', 'new command', 'another command', 'came back']);
  });
});
