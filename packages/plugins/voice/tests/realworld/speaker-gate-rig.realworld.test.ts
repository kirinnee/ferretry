// Realworld: the speaker lock on the real-sound rig (real Chrome, the OS loop, the shipped voice page). Opt-in: FY_SPEAKER_RIG=1.
import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findTools, startLoop } from './aec-rig/audio-loop.ts';
import { openLibrary } from './speaker-gate/clips.ts';
import { latencyCell, ownersOf, tvCell, tvFirstCell, type Env } from './speaker-gate/cells.ts';
import { realEmbedder } from './speaker-gate/embedder-real.ts';
import {
  TARGETS,
  latencyTable,
  tvFirstFailures,
  tvFirstTable,
  tvTable,
  turnDetailTable,
} from './speaker-gate/report.ts';
import { runRigCall, startRigWorld } from './speaker-gate/rig-run.ts';
import { startEngines } from './voice-rig/world.ts';

/**
 * THE SPEAKER-LOCK GATE, REAL-SOUND TIER (opt-in: `FY_SPEAKER_RIG=1`): items 3 to 5 of the gate on the AEC rig's machinery. Each call is one
 * rendered track (the owner, a TV in the room at `FY_SPEAKER_GATE_TV_DB` below the person, with a music bed in one run) played into a private
 * PulseAudio speaker; a headful Chrome with its echo cancellation, gain control and noise suppression ON hears it as its microphone, and the
 * shipped voice page sends it to the real `VoiceStream` with the real speech engine and speaker embedder. Same env as the stream tier
 * (`speaker-gate.realworld.test.ts`) plus PulseAudio (`FY_VOICE_AEC_PULSE_DIR`, as the AEC rig). Cells: FY_SPEAKER_GATE_CELLS = tv, tvfirst, latency.
 *
 * It does NOT measure the barge-in cells with the lock on: that is `speaker-gate-barge.realworld.test.ts`.
 */
const ASKED = process.env.FY_SPEAKER_RIG === '1';
const found = ASKED ? findTools() : undefined;
const missing = found !== undefined && 'missing' in found ? found.missing : [];
if (ASKED && missing.length > 0) console.log(`speaker-gate-rig skipped: missing ${missing.join('; ')}`);
const tools = found !== undefined && 'tools' in found ? found.tools : undefined;
const opened = tools === undefined ? undefined : openLibrary(process.env.FY_SPEAKER_CLIPS);
if (opened !== undefined && 'missing' in opened) console.log(`speaker-gate-rig skipped: ${opened.missing}`);
const library = opened !== undefined && 'library' in opened ? opened.library : undefined;
const CELLS = (process.env.FY_SPEAKER_GATE_CELLS ?? 'tv,tvfirst,latency').split(',').filter(each => each !== '');
const TV_DB = Number(process.env.FY_SPEAKER_GATE_TV_DB ?? '12');
const OUT =
  process.env.FY_SPEAKER_GATE_OUT ?? join(tmpdir(), 'speaker-gate-rig', new Date().toISOString().replaceAll(':', '-'));

describe.skipIf(library === undefined || tools === undefined)('the speaker lock on the real-sound rig', () => {
  test('measures the lock through Chrome and the OS loop and writes results.md', async () => {
    const log = (line: string): void => console.log(`[rig] ${line}`);
    await mkdir(OUT, { recursive: true });
    const work = await mkdtemp(join(tmpdir(), 'ferretry-speaker-rig-'));
    const engines = await startEngines();
    const embedder = await realEmbedder();
    const loop = await startLoop(tools as NonNullable<typeof tools>);
    const sections: string[] = [
      '# Speaker lock gate (real-sound rig)',
      '',
      `Chrome with AEC, AGC and noise suppression on, through a private PulseAudio loop. ${new Date().toISOString()}.`,
      '',
    ];
    const failures: string[] = [];
    try {
      expect(await embedder.available()).toEqual({ ok: true });
      const world = await startRigWorld(work, engines, embedder, loop, tools as NonNullable<typeof tools>);
      const env: Env = {
        library: library as NonNullable<typeof library>,
        embedder,
        log,
        parallel: 1,
        transcribe: async samples => (await engines.speech.transcribe(samples)).text,
        run: call => runRigCall({ ...call, world, log }),
      };
      const owners = ownersOf(env.library, 6);
      if (CELLS.includes('tv')) {
        const runs = await tvCell(env, owners.slice(0, 3), 200, TV_DB);
        const table = tvTable(runs);
        sections.push(`## 3. A TV in the room (-${String(TV_DB)} dB, through Chrome)`, '', table.markdown, '');
        if (!table.ok) failures.push('a TV turn was sent');
      }
      if (CELLS.includes('tvfirst')) {
        const first = await tvFirstCell(env, owners[0] as string, 300);
        sections.push(
          '## 4. The TV is talking when Talk is pressed (through Chrome)',
          '',
          tvFirstTable(first),
          '',
          turnDetailTable('tvfirst (through Chrome)', first.details),
          '',
        );
        for (const failure of tvFirstFailures(first)) failures.push(`tvfirst (through Chrome): ${failure}`);
      }
      if (CELLS.includes('latency')) {
        const cell = await latencyCell(env, owners.slice(0, 3), 400, 1);
        const table = latencyTable(cell);
        sections.push('## 5. Added end-of-turn latency (through Chrome)', '', table.markdown, '');
        // Report-only here: through Chrome the paired difference is not trustworthy (README); read the unpaired medians in the table.
        console.log(
          `[rig] added latency, paired (report-only): ${table.addedMedian.toFixed(0)} ms (target < ${String(TARGETS.addedLatencyMs)} ms on the stream tier)`,
        );
      }
      world.stop();
    } finally {
      await writeFile(join(OUT, 'results.md'), `${sections.join('\n')}\n`);
      console.log(`[rig] results in ${OUT}\n${sections.join('\n')}`);
      await loop.stop();
      await embedder.unload();
      await engines.stop();
      await rm(work, { recursive: true, force: true });
    }
    expect(failures).toEqual([]);
  }, 5_400_000);
});
