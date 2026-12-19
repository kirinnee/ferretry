// Realworld: the shipped voice page in a real Chrome, its reply looped through a private PulseAudio back into its microphone.
import { describe, expect, test } from 'bun:test';
import { readFile, readdir, readlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findTools, startDisplay } from './aec-rig/audio-loop.ts';
import { runRig } from './aec-rig/rig.ts';
import {
  type Baseline,
  CELLS,
  MIN_HEARD_SHARE,
  MONITOR_WINDOW_MS,
  type RunInput,
  baselineOf,
  echoFailures,
  scoreRun,
  summarizeCell,
  unjudged,
  windowRms,
  worseThan,
} from './aec-rig/score.ts';

/**
 * THE VOICE ECHO / BARGE-IN GATE ON THE OPERATING SYSTEM'S LOOP (opt-in: `FY_VOICE_AEC_RIG=1`). It judges every change to the reply's
 * playback path, the microphone's constraints, the page's canceller and the barge-in rule, on the one thing a unit test cannot: the
 * browser's own echo cancellation working on real output that really comes back as the microphone.
 *
 * What runs is what ships: the page is the voice rig's scene (`VoiceModeSlot` and its recorder), the engines are the daemon's real
 * ones, the reply is spoken by Kokoro through the real `VoiceStream`, and Chrome is a headful Chrome with its AEC ON and the product's
 * own microphone constraints. Read `aec-rig/README.md` for the rig, the cells, what is measured and what is not.
 *
 *   FY_VOICE_AEC_RIG=1 bun test --config=bunfig.realworld.toml packages/plugins/voice/tests/realworld/aec-rig.realworld.test.ts
 *
 * What a run must show (the rules, in one place):
 *   - the reply alone never pauses, never cuts, is never sent on as a turn (flat 0), AND it was really HEARD: the rig records the private
 *     speaker's monitor, and the echo cell needs the speaker audible for at least half of the reply the page scheduled. A reply that is only
 *     scheduled (a muted element, a dead sink) cannot echo, so it FAILS instead of passing on zeros;
 *   - a person is no worse heard than `baseline.json`: a missed barge-in fails on any run; a time to pause or to cut is judged on the
 *     MEDIAN of at least 3 timed runs against the SLOWEST run the baseline saw plus 300 ms (`worseThan` in score.ts), so one slow run
 *     of normal variance never fails a cell while a regression (every run later) or a missed barge-in does. With fewer than 3 runs the
 *     times are printed and not judged.
 *
 * It skips (and says why) where PulseAudio, Xvfb or Chrome is missing. `FY_VOICE_AEC_PULSE_DIR` names the folder of `pulseaudio` and
 * `paplay` where they are not on PATH (`nix shell nixpkgs#pulseaudio` puts them there); `FY_VOICE_ENGINE_DIR` and `FY_REPLY_VOICE_DIR`
 * the engine files (as `barge-echo`); `FY_VOICE_AEC_RUNS` (default 3) the fresh-profile runs per cell; `FY_VOICE_AEC_CELLS` a
 * comma list of cell ids; `FY_VOICE_AEC_OUT` where `results.json`, `results.md` and `raw.json` go; `FY_VOICE_AEC_PERSON_GAIN` the person's level.
 */
const ASKED = process.env.FY_VOICE_AEC_RIG === '1';
const found = ASKED ? findTools() : undefined;
const missing = found !== undefined && 'missing' in found ? found.missing : [];
if (ASKED && missing.length > 0) console.log(`aec-rig skipped: missing ${missing.join('; ')}`);
const tools = found !== undefined && 'tools' in found ? found.tools : undefined;
const RUNS = Math.max(1, Number(process.env.FY_VOICE_AEC_RUNS ?? '3'));
const CELL_LIST = process.env.FY_VOICE_AEC_CELLS?.split(',').filter(each => each !== '');
const OUT =
  process.env.FY_VOICE_AEC_OUT ?? join(tmpdir(), 'voice-aec-rig', new Date().toISOString().replaceAll(':', '-'));
const BASELINE = join(import.meta.dir, 'aec-rig/baseline.json');

describe('the scoring of one run (pure: always runs)', () => {
  const unit = (at: number, rms: number) => ({ at, rms });
  const quiet = Array.from({ length: 100 }, (_, index) => unit(1_000 + index * 40, 0.01));
  const run = (over: Partial<RunInput['page']>, person?: number): RunInput => ({
    page: {
      uplink: quiet,
      audio: [{ kind: 'start', at: 900, heardAt: 1_000, seconds: 10 }],
      output: [],
      cuts: [],
      ...over,
    },
    sent: [],
    ...(person === undefined ? {} : { person: { nominalAt: person } }),
    endAt: 5_000,
  });

  test('a reply that the echo never touches scores zero everywhere', () => {
    const score = scoreRun(run({}));
    expect([score.falsePauses, score.falseStops, score.falseSends, score.loudUnits]).toEqual([0, 0, 0, 0]);
    expect(score.replyAt).toBe(1_000);
    expect(score.echoDb).toBeCloseTo(-40, 0);
  });

  test('a pause or a cut with no person is the echo', () => {
    const score = scoreRun(
      run({
        output: [
          { kind: 'suspend', at: 1_500 },
          { kind: 'resume', at: 2_000 },
        ],
        cuts: [{ at: 3_000 }],
      }),
    );
    expect([score.falsePauses, score.falseStops]).toEqual([1, 1]);
  });

  test('a person: the pause and the cut are timed from their first sound, and a pause before it is false', () => {
    const score = scoreRun(
      run(
        {
          uplink: [...quiet, unit(2_040, 0.2)],
          output: [
            { kind: 'suspend', at: 1_200 },
            { kind: 'resume', at: 1_300 },
            { kind: 'suspend', at: 2_450 },
          ],
          cuts: [{ at: 2_900 }],
        },
        2_000,
      ),
    );
    expect(score.falsePauses).toBe(1);
    expect([score.pauseMs, score.stopMs, score.heardMs]).toEqual([450, 900, 40]);
    expect([score.missedPause, score.missedStop]).toEqual([false, false]);
  });

  test('a person nobody answers is a missed barge-in', () => {
    const score = scoreRun(run({}, 2_000));
    expect([score.missedPause, score.missedStop]).toEqual([true, true]);
  });

  test('the baseline compare names what is worse and nothing else', () => {
    const base: Baseline = {
      cells: {
        'stop@1s': {
          missedPause: 0,
          missedStop: 0,
          pauseMs: 500,
          pauseRange: [450, 600],
          stopMs: 900,
          stopRange: [800, 3_000],
        },
      },
    };
    const cell = (pauses: readonly number[], stops: readonly number[], missed = false) =>
      summarizeCell(
        'stop@1s',
        pauses.map((pause, index) => ({
          ...scoreRun(run({}, 2_000)),
          missedPause: missed,
          missedStop: false,
          pauseMs: pause,
          stopMs: stops[index],
        })),
      );
    // Today's own spread passes, whatever one run does.
    expect(worseThan(base, [cell([450, 500, 600], [800, 900, 3_000])])).toEqual([]);
    // A missed barge-in fails on any run, with any number of runs.
    expect(worseThan(base, [cell([600], [900], true)]).length).toBe(1);
    // ONE slow run among three (a median that stays inside the spread) is normal variance: no failure ...
    expect(worseThan(base, [cell([450, 520, 2_900], [850, 900, 2_934])])).toEqual([]);
    // ... and a single slow run on its own is not judged at all: the cell is named as unjudged instead.
    expect(worseThan(base, [cell([2_000], [2_934])])).toEqual([]);
    expect(unjudged(base, [cell([2_000], [2_934])])).toEqual(['stop@1s']);
    // A regression (every run later, the median past the slowest base run + 300 ms) fails, for a pause or a cut.
    expect(worseThan(base, [cell([950, 1_000, 1_100], [850, 900, 950])]).length).toBe(1);
    expect(worseThan(base, [cell([450, 500, 600], [3_400, 3_500, 3_600])]).length).toBe(1);
    expect(Object.keys(baselineOf([cell([450, 500, 600], [800, 900, 3_000])]).cells)).toEqual(['stop@1s']);
    expect(baselineOf([cell([450, 500, 600], [800, 900, 3_000])]).cells['stop@1s']?.stopRange).toEqual([800, 3_000]);
  });

  test('windowRms reads the level of each 100 ms window and drops a part-window', () => {
    const rate = 16_000;
    const samples = new Float32Array(rate * 0.25);
    samples.fill(0.1, 0, rate * 0.1);
    const windows = windowRms(samples, rate, MONITOR_WINDOW_MS);
    expect(windows.length).toBe(2);
    expect(windows[0]).toBeCloseTo(0.1, 6);
    expect(windows[1]).toBe(0);
  });

  test('the echo gate: a reply nobody heard on the speaker fails, whatever the page stamped', () => {
    const windows = (level: number) => Array.from({ length: 200 }, () => level);
    const echo = (monitorLevel: number | undefined) =>
      summarizeCell('echo', [
        scoreRun({
          ...run({ audio: [{ kind: 'start', at: 900, heardAt: 1_000, seconds: 10 }] }),
          endAt: 11_000,
          ...(monitorLevel === undefined ? {} : { monitor: { startAt: 500, windows: windows(monitorLevel) } }),
        }),
      ]);
    expect(echoFailures([echo(0.05)])).toEqual([]);
    // Muted: the page scheduled and stamped the reply, the speaker's monitor is all zero.
    expect(echoFailures([echo(0)]).join(' ')).toContain('muted or silent');
    // No recording at all is no proof.
    expect(echoFailures([echo(undefined)]).join(' ')).toContain('no proof');
    // A pause or a cut is still a failure of its own.
    const paused = summarizeCell('echo', [
      scoreRun({
        ...run({ output: [{ kind: 'suspend', at: 2_000 }] }),
        endAt: 11_000,
        monitor: { startAt: 500, windows: windows(0.05) },
      }),
    ]);
    expect(echoFailures([paused]).join(' ')).toContain('false pauses');
    expect(MIN_HEARD_SHARE).toBeGreaterThan(0);
  });
});

/** Whether process `pid` is the one listening on display `:N`'s socket (Linux: /proc/net/unix names the socket's inode, the process's fds name theirs). */
async function holdsSocket(pid: number, display: string): Promise<boolean> {
  const table = await readFile('/proc/net/unix', 'utf8');
  const inode = table
    .split('\n')
    .map(line => line.trim().split(/\s+/u))
    .find(columns => columns.at(-1) === `/tmp/.X11-unix/X${display.slice(1)}`)?.[6];
  if (inode === undefined) return false;
  const held = await Promise.all(
    (await readdir(`/proc/${String(pid)}/fd`)).map(fd => readlink(`/proc/${String(pid)}/fd/${fd}`).catch(() => '')),
  );
  return held.includes(`socket:[${inode}]`);
}

describe.skipIf(tools === undefined)('the private display of the rig', () => {
  const base = (): Record<string, string> =>
    Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'DISPLAY',
      ),
    );

  test("each display is the one its own child took, never another server's; a child that ends is a loud failure", async () => {
    const xvfb = (tools as NonNullable<typeof tools>).xvfb;
    // Another server already holds the lowest free display: the rig's own is another number, and the socket of each display is held by ITS child.
    const foreign = await startDisplay(xvfb, base());
    const own = await startDisplay(xvfb, base());
    try {
      expect(own.display).not.toBe(foreign.display);
      for (const shown of [foreign, own]) expect(await holdsSocket(shown.proc.pid, shown.display)).toBe(true);
    } finally {
      for (const shown of [own, foreign]) {
        shown.proc.kill();
        await shown.proc.exited;
      }
    }
    // A server that dies on start-up is never replaced by whatever socket is lying about.
    const dies = Bun.which('false');
    if (dies !== null) await expect(startDisplay(dies, base())).rejects.toThrow('ended before it reported a display');
  }, 60_000);
});

describe.skipIf(tools === undefined)('the reply through the OS loop, browser AEC on', () => {
  test('the echo never pauses or cuts the reply, and a person is no worse heard than base', async () => {
    const result = await runRig({
      tools: tools as NonNullable<typeof tools>,
      runs: RUNS,
      cells: CELL_LIST,
      out: OUT,
      log: message => console.log(message),
    });
    console.log(`\n${result.table}\n\nresults: ${OUT}`);
    expect(result.failures).toEqual([]);
    expect(result.records.length).toBe(RUNS * (CELL_LIST?.length ?? CELLS.length));
    // The flat rules: the reply's own sound never pauses it, never cuts it, is never sent on as a turn, and was really heard.
    expect(echoFailures(result.cells)).toEqual([]);
    // No worse than the committed baseline (a missing baseline is the first run that writes one).
    const baseline = await readFile(BASELINE, 'utf8').then(
      text => JSON.parse(text) as Baseline,
      () => undefined,
    );
    if (baseline === undefined) console.log(`no ${BASELINE}: nothing to compare with`);
    else {
      const skipped = unjudged(baseline, result.cells);
      if (skipped.length > 0) console.log(`times not judged (fewer than 3 timed runs): ${skipped.join(', ')}`);
      expect(worseThan(baseline, result.cells)).toEqual([]);
    }
  }, 3_600_000);

  test('the gate catches a muted reply: the page plays it, the speaker hears nothing, and the echo cell fails', async () => {
    const result = await runRig({
      tools: tools as NonNullable<typeof tools>,
      runs: 1,
      cells: ['echo'],
      out: join(OUT, 'muted'),
      muteReply: true,
      log: message => console.log(`muted: ${message}`),
    });
    expect(result.failures).toEqual([]);
    const failures = echoFailures(result.cells);
    console.log(`muted reply: the gate says ${JSON.stringify(failures)}`);
    expect(failures.join(' ')).toContain('muted or silent');
  }, 600_000);
});
