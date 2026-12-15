// Realworld: the shipped voice page in a real Chrome, its reply looped through a private PulseAudio back into its microphone.
import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findTools } from './aec-rig/audio-loop.ts';
import { runRig } from './aec-rig/rig.ts';
import {
  type Baseline,
  CELLS,
  type RunInput,
  baselineOf,
  scoreRun,
  summarizeCell,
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
    const base: Baseline = { cells: { 'stop@1s': { missedPause: 0, missedStop: 0, pauseMs: 500, stopMs: 900 } } };
    const cell = (missed: boolean, pause: number) =>
      summarizeCell('stop@1s', [
        { ...scoreRun(run({}, 2_000)), missedPause: missed, missedStop: false, pauseMs: pause, stopMs: 900 },
      ]);
    expect(worseThan(base, [cell(false, 600)])).toEqual([]);
    expect(worseThan(base, [cell(true, 600)]).length).toBe(1);
    expect(worseThan(base, [cell(false, 2_000)]).length).toBe(1);
    expect(Object.keys(baselineOf([cell(false, 600)]).cells)).toEqual(['stop@1s']);
  });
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
    // The flat rules: the reply's own sound never pauses it, never cuts it, and is never sent on as a turn.
    for (const cell of result.cells) {
      expect(cell.falsePauses.filter(count => count > 0)).toEqual([]);
      expect(cell.falseStops.filter(count => count > 0)).toEqual([]);
      expect(cell.falseSends.filter(count => count > 0)).toEqual([]);
    }
    // No worse than the committed baseline (a missing baseline is the first run that writes one).
    const baseline = await readFile(BASELINE, 'utf8').then(
      text => JSON.parse(text) as Baseline,
      () => undefined,
    );
    if (baseline === undefined) console.log(`no ${BASELINE}: nothing to compare with`);
    else expect(worseThan(baseline, result.cells)).toEqual([]);
  }, 3_600_000);
});
