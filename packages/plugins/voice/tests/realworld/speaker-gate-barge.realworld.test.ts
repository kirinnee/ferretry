// Realworld: barge-in with the speaker lock ON, on the AEC rig's machinery. Opt-in: FY_SPEAKER_RIG=1 (same switch and env as speaker-gate-rig).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findTools, startLoop } from './aec-rig/audio-loop.ts';
import { runRig } from './aec-rig/rig.ts';
import { type Baseline, echoFailures, unjudged, worseThan } from './aec-rig/score.ts';
import { openLibrary } from './speaker-gate/clips.ts';
import { BARGE_CELLS, REPLY_CELLS, runBarge, type BargeResult } from './speaker-gate/barge-run.ts';
import { concat } from './speaker-gate/mix.ts';
import { realEmbedder } from './speaker-gate/embedder-real.ts';
import { startGateBridge } from './speaker-gate/rig-bridge.ts';
import { ownersOf } from './speaker-gate/cells.ts';
import { buildScene, startEngines } from './voice-rig/world.ts';

/**
 * THE BARGE-IN CELLS WITH THE SPEAKER LOCK ON (item 6). Part one is the AEC rig's own matrix (`aec-rig/`), run with the speaker embedder
 * in the stream so the lock is on, and judged against the same `baseline.json`: 0 false pauses, 0 false cuts, 0 echo turns, no missed
 * barge-in, no slower than before. Part two is new: ANOTHER voice talks over the reply (the reply must not be cut: paused and resumed is
 * fine) and the owner's own "Stop." (the reply must be cut), each on a call where the owner has already spoken, so the lock holds a voiceprint.
 * Lock OFF is run for the same cells as the control (it shows what the lock changes).
 */
const ASKED = process.env.FY_SPEAKER_RIG === '1';
const found = ASKED ? findTools() : undefined;
const missing = found !== undefined && 'missing' in found ? found.missing : [];
if (ASKED && missing.length > 0) console.log(`speaker-gate-barge skipped: missing ${missing.join('; ')}`);
const tools = found !== undefined && 'tools' in found ? found.tools : undefined;
const opened = tools === undefined ? undefined : openLibrary(process.env.FY_SPEAKER_CLIPS);
if (opened !== undefined && 'missing' in opened) console.log(`speaker-gate-barge skipped: ${opened.missing}`);
const library = opened !== undefined && 'library' in opened ? opened.library : undefined;
const RUNS = Math.max(1, Number(process.env.FY_VOICE_AEC_RUNS ?? '3'));
const PARTS = (process.env.FY_SPEAKER_GATE_CELLS ?? 'aec,other').split(',');
/** Part `reply`: the reply cell on the real-sound tier (the owner's phrase, a TV, both, another voice's "Stop." over the reply), run by itself. */
/** Which scripted cells to run (default both): `other-over-reply`, `owner-stop`. */
const KINDS = (process.env.FY_SPEAKER_BARGE_KINDS ?? '').split(',').filter(each => each !== '');
/** The "Stop." latency cell: this many ON/OFF pairs, interleaved (OFF first in every second pair). */
const PAIRS = Math.max(1, Number(process.env.FY_SPEAKER_STOP_PAIRS ?? '10'));
/** Gate 6d: the lock may add less than this to the median time to cut on the owner's "Stop.". */
const STOP_DELTA_LIMIT_MS = 50;
const OUT =
  process.env.FY_SPEAKER_GATE_OUT ??
  join(tmpdir(), 'speaker-gate-barge', new Date().toISOString().replaceAll(':', '-'));
const BASELINE = join(import.meta.dir, 'aec-rig/baseline.json');

describe.skipIf(library === undefined || tools === undefined)('barge-in with the speaker lock on', () => {
  test('the AEC rig cells with the lock on are no worse than the baseline', async () => {
    if (!PARTS.includes('aec')) return;
    await mkdir(OUT, { recursive: true });
    const embedder = await realEmbedder();
    try {
      expect(await embedder.available()).toEqual({ ok: true });
      const result = await runRig({
        tools: tools as NonNullable<typeof tools>,
        runs: RUNS,
        cells: undefined,
        out: join(OUT, 'aec-lock-on'),
        streamParts: { speaker: embedder },
        log: message => console.log(`[barge] ${message}`),
      });
      console.log(`\n${result.table}`);
      await writeFile(join(OUT, 'aec-lock-on.md'), `${result.table}\n`);
      expect(result.failures).toEqual([]);
      expect(echoFailures(result.cells)).toEqual([]);
      const baseline = JSON.parse(await readFile(BASELINE, 'utf8')) as Baseline;
      const skipped = unjudged(baseline, result.cells);
      if (skipped.length > 0) console.log(`times not judged (fewer than 3 timed runs): ${skipped.join(', ')}`);
      expect(worseThan(baseline, result.cells)).toEqual([]);
    } finally {
      await embedder.unload();
    }
  }, 3_600_000);

  test("another voice over the reply never cuts it; the owner's Stop does", async () => {
    if (!PARTS.includes('other') && !PARTS.includes('reply')) return;
    await mkdir(OUT, { recursive: true });
    const work = await mkdtemp(join(tmpdir(), 'ferretry-speaker-barge-'));
    const engines = await startEngines();
    const embedder = await realEmbedder();
    const loop = await startLoop(tools as NonNullable<typeof tools>);
    const lines: string[] = [
      '| Cell | lock | runs | reply cut | reply paused | resumed after the pause | false pauses | false cuts | echo turns | median ms to pause | median ms to cut |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    const problems: string[] = [];
    const replyRows: string[] = [
      "| Cell (the reply is playing) | lock | runs | turns SENT as his | turns dropped by the lock | other turns (no words, backchannel, the reply's echo) | reply cut |",
      '| --- | --- | --- | --- | --- | --- | --- |',
    ];
    const detail: string[] = [
      '| Cell | lock | run | cut | paused | turn | live words reached the page (ms after the sound) | words | verdicts | outcome (ms after the sound) | code |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    try {
      const scene = await buildScene(work, join(import.meta.dir, 'speaker-gate'));
      const bridge = startGateBridge(engines, scene, embedder);
      const world = { bridge, loop, tools: tools as NonNullable<typeof tools>, engines };
      const other = (library as NonNullable<typeof library>).speakers
        .get(ownersOf(library as NonNullable<typeof library>, 8)[3] as string)
        ?.find(clip => clip.samples.length > 6 * 16_000)?.samples;
      if (other === undefined) throw new Error('no clip for the second voice');
      // The TV: a few utterances of two other voices, back to back with short gaps (about 10 s).
      const tvOwners = ownersOf(library as NonNullable<typeof library>, 8).slice(4, 6);
      const tvClips = tvOwners.flatMap(id =>
        ((library as NonNullable<typeof library>).speakers.get(id) ?? []).slice(0, 2),
      );
      const tv = concat(
        tvClips.map(clip => clip.samples),
        () => 0.3,
      ).subarray(0, 10 * 16_000);
      const replyOnly = PARTS.includes('reply') && !PARTS.includes('other');
      for (const lock of replyOnly ? (['on'] as const) : (['on', 'off'] as const))
        for (const kind of BARGE_CELLS.filter(each =>
          replyOnly
            ? (REPLY_CELLS as readonly string[]).includes(each.id)
            : KINDS.length === 0
              ? !(REPLY_CELLS as readonly string[]).includes(each.id)
              : KINDS.includes(each.id),
        )) {
          const results: BargeResult[] = [];
          for (let run = 1; run <= RUNS; run += 1)
            results.push(
              await runBarge({ world, kind, run, other, tv, lock, log: message => console.log(`[barge] ${message}`) }),
            );
          for (const result of results)
            for (const turn of result.turns)
              detail.push(
                `| ${kind.id} | ${lock} | ${String(result.run)} | ${result.cut ? 'yes' : 'NO'} | ${result.paused ? 'yes' : 'no'} | ${String(turn.turn)} | ${turn.wordsAfterOnsetMs === undefined ? 'never' : String(turn.wordsAfterOnsetMs)} | ${turn.words ?? ''} | ${turn.verdicts.join(' > ') || '-'} | ${turn.outcome ?? '-'}${turn.outcomeAfterOnsetMs === undefined ? '' : ` (${String(turn.outcomeAfterOnsetMs)})`} | ${turn.code ?? ''} |`,
              );
          const med = (values: (number | undefined)[]): string => {
            const real = values.filter((value): value is number => value !== undefined).sort((a, b) => a - b);
            return real.length === 0 ? '-' : String(Math.round(real[Math.floor(real.length / 2)] as number));
          };
          const sum = (pick: (result: BargeResult) => number): number =>
            results.reduce((total, result) => total + pick(result), 0);
          lines.push(
            `| ${kind.id} | ${lock} | ${String(results.length)} | ${String(results.filter(r => r.cut).length)}/${String(results.length)} | ${String(results.filter(r => r.paused).length)}/${String(results.length)} | ${String(results.filter(r => r.resumed).length)}/${String(results.filter(r => r.paused).length)} | ${String(sum(r => r.score.falsePauses))} | ${String(sum(r => r.score.falseStops))} | ${String(sum(r => r.score.falseSends))} | ${med(results.map(r => r.score.pauseMs))} | ${med(results.map(r => r.score.stopMs))} |`,
          );
          if (replyOnly) {
            // What became of every turn over the reply: a turn SENT is another voice accepted as his (or the owner's phrase let through).
            const turns = results.flatMap(r => r.turns);
            const sentTurns = turns.filter(turn => turn.outcome === 'sent').length;
            const lockDrops = turns.filter(
              turn => turn.code === 'other_speaker' || turn.code === 'speaker_unsure',
            ).length;
            replyRows.push(
              `| ${kind.id} | ${lock} | ${String(results.length)} | ${String(sentTurns)} | ${String(lockDrops)} | ${String(turns.length - sentTurns - lockDrops)} | ${String(results.filter(r => r.cut).length)}/${String(results.length)} |`,
            );
            if (lock === 'on' && kind.id !== 'owner-phrase-over-reply' && sentTurns > 0)
              problems.push(`${kind.id}: ${String(sentTurns)} turn(s) sent as his`);
            if (lock === 'on' && kind.id === 'owner-phrase-over-reply' && lockDrops > 0)
              problems.push(`${kind.id}: ${String(lockDrops)} owner phrase(s) dropped by the lock`);
            continue;
          }
          if (lock === 'on' && kind.id === 'other-over-reply' && results.some(r => r.cut))
            problems.push('another voice cut the reply');
          if (lock === 'on' && kind.id === 'owner-stop' && results.some(r => !r.cut))
            problems.push("the owner's Stop did not cut the reply");
          if (lock === 'on' && results.some(r => r.score.falsePauses + r.score.falseStops + r.score.falseSends > 0))
            problems.push(`${kind.id}: the reply alone was disturbed`);
        }
      bridge.stop();
    } finally {
      const text = `# Barge-in with the lock (real-sound rig)\n\n${lines.join('\n')}\n\n${replyRows.length > 2 ? `## The reply is playing (real sound)\n\n${replyRows.join('\n')}\n\n` : ''}## Per run: what the machine did\n\n${detail.join('\n')}\n`;
      await writeFile(join(OUT, 'barge.md'), text);
      console.log(`[barge] results in ${OUT}\n${text}`);
      await loop.stop();
      await embedder.unload();
      await engines.stop();
      await rm(work, { recursive: true, force: true });
    }
    expect(problems).toEqual([]);
  }, 3_600_000);

  test("the owner's Stop: lock ON vs OFF, interleaved pairs, when the words reached the page and when the reply was cut", async () => {
    if (!PARTS.includes('stop')) return;
    await mkdir(OUT, { recursive: true });
    const work = await mkdtemp(join(tmpdir(), 'ferretry-speaker-stop-'));
    const engines = await startEngines();
    const embedder = await realEmbedder();
    const loop = await startLoop(tools as NonNullable<typeof tools>);
    const runs: { lock: 'on' | 'off'; pair: number; result: BargeResult }[] = [];
    const load = (): string => readFileSync('/proc/loadavg', 'utf8').split(' ')[0] as string;
    const loads: string[] = [];
    const problems: string[] = [];
    try {
      const scene = await buildScene(work, join(import.meta.dir, 'speaker-gate'));
      const bridge = startGateBridge(engines, scene, embedder);
      const world = { bridge, loop, tools: tools as NonNullable<typeof tools>, engines };
      const kind = BARGE_CELLS.find(each => each.id === 'owner-stop') as (typeof BARGE_CELLS)[number];
      const silence = new Float32Array(16_000);
      for (let pair = 1; pair <= PAIRS; pair += 1) {
        const order: ('on' | 'off')[] = pair % 2 === 1 ? ['off', 'on'] : ['on', 'off'];
        for (const lock of order) {
          loads.push(load());
          const result = await runBarge({
            world,
            kind,
            run: pair,
            other: silence,
            lock,
            log: message => console.log(`[stop] ${message}`),
          });
          runs.push({ lock, pair, result });
          if (!result.cut)
            console.log(
              `[stop] NO CUT ${lock} pair ${String(pair)} turns: ${JSON.stringify(result.turns)} uplink/pause: pause ${String(result.paused)} falsePauses ${String(result.score.falsePauses)}`,
            );
          console.log(
            `[stop] ${lock} pair ${String(pair)}: live "stop" ${String(result.stopTimes.liveStopMs)} ms, last words ${String(result.stopTimes.lastWordsMs)} ms, cut ${String(result.stopTimes.cutMs)} ms (${result.stopTimes.cutOn ?? 'no cut'}), load ${loads.at(-1) ?? '?'}`,
          );
        }
      }
      bridge.stop();
    } finally {
      const med = (values: (number | undefined)[]): string => {
        const real = values.filter((value): value is number => value !== undefined).sort((a, b) => a - b);
        return real.length === 0 ? '-' : String(Math.round(real[Math.floor((real.length - 1) / 2)] as number));
      };
      const p95 = (values: (number | undefined)[]): string => {
        const real = values.filter((value): value is number => value !== undefined).sort((a, b) => a - b);
        return real.length === 0
          ? '-'
          : String(Math.round(real[Math.min(real.length - 1, Math.ceil(real.length * 0.95) - 1)] as number));
      };
      const summary = [
        '| lock | runs | cut | cut on live words | cut on final words | median ms to live "stop" | median ms to last words | median ms to cut | p95 ms to cut | live "stop" never reached the page |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      ];
      for (const lock of ['on', 'off'] as const) {
        const own = runs.filter(each => each.lock === lock).map(each => each.result);
        summary.push(
          `| ${lock} | ${String(own.length)} | ${String(own.filter(r => r.cut).length)}/${String(own.length)} | ${String(own.filter(r => r.stopTimes.cutOn === 'live').length)} | ${String(own.filter(r => r.stopTimes.cutOn === 'final').length)} | ${med(own.map(r => r.stopTimes.liveStopMs))} | ${med(own.map(r => r.stopTimes.lastWordsMs))} | ${med(own.map(r => r.stopTimes.cutMs))} | ${p95(own.map(r => r.stopTimes.cutMs))} | ${String(own.filter(r => r.stopTimes.liveStopMs === undefined).length)} |`,
        );
      }
      const onCut = runs.filter(each => each.lock === 'on').map(each => each.result.stopTimes.cutMs);
      const offCut = runs.filter(each => each.lock === 'off').map(each => each.result.stopTimes.cutMs);
      const delta = Number(med(onCut)) - Number(med(offCut));
      const onRuns = runs.filter(each => each.lock === 'on');
      if (onRuns.length !== PAIRS)
        problems.push(`only ${String(onRuns.length)} of ${String(PAIRS)} lock-ON runs completed`);
      if (onRuns.some(each => !each.result.cut))
        problems.push(
          `the owner's Stop did not cut the reply in ${String(onRuns.filter(each => !each.result.cut).length)} lock-ON run(s)`,
        );
      if (!Number.isFinite(delta)) problems.push('ON minus OFF median ms to cut is not a number (a side never cut)');
      else if (delta >= STOP_DELTA_LIMIT_MS)
        problems.push(
          `lock ON cut ${String(delta)} ms later than OFF at the median (limit ${String(STOP_DELTA_LIMIT_MS)} ms)`,
        );
      const detail = [
        '| pair | lock | live "stop" ms | last words ms | turn outcome ms | cut ms | cut on | words pieces (ms after the stop\'s onset: text) |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        ...runs.map(
          each =>
            `| ${String(each.pair)} | ${each.lock} | ${String(each.result.stopTimes.liveStopMs ?? 'never')} | ${String(each.result.stopTimes.lastWordsMs ?? 'never')} | ${String(each.result.stopTimes.outcomeMs ?? '-')} | ${String(each.result.stopTimes.cutMs ?? 'NO CUT')} | ${each.result.stopTimes.cutOn ?? '-'} | ${each.result.stopTimes.wordLog.join(' ; ')} |`,
        ),
      ];
      const text = `# The owner's "Stop." over the reply, lock ON vs OFF (real-sound rig)\n\nOwner opening, then the reply, then "Stop." 5.5 s into the reply. ${String(PAIRS)} ON + ${String(PAIRS)} OFF, interleaved (OFF first in the odd pairs). Load average at each run's start: ${loads.join(', ')}.\n\n${summary.join('\n')}\n\nON minus OFF, median ms to cut: ${String(delta)}.\n\n## Per run\n\n${detail.join('\n')}\n`;
      await writeFile(join(OUT, 'stop.md'), text);
      console.log(`[stop] results in ${OUT}\n${text}`);
      await loop.stop();
      await embedder.unload();
      await engines.stop();
      await rm(work, { recursive: true, force: true });
    }
    expect(problems).toEqual([]);
  }, 3_600_000);
});
