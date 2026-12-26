// Realworld: the speaker lock measured on the real speech engine and the real voiceprint model, in real time. Opt-in: FY_SPEAKER_GATE=1.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { turnDetails } from './speaker-gate/score.ts';
import { runCall } from './speaker-gate/call-run.ts';
import { openLibrary } from './speaker-gate/clips.ts';
import { callsCell, latencyCell, ownersOf, replyCell, tvCell, tvFirstCell, type Env } from './speaker-gate/cells.ts';
import { replyDetail, replyTables } from './speaker-gate/reply-report.ts';
import { ENROL_S, renderDistributions, scoreOwner, type ScoreRow } from './speaker-gate/distributions.ts';
import { renderLookalikes, renderWindows, scoreWindows, type WindowScore } from './speaker-gate/windows.ts';
import type { ReplayTurn } from './speaker-gate/replay.ts';
import { buildCall } from './speaker-gate/scenario.ts';
import { realEmbedder } from './speaker-gate/embedder-real.ts';
import {
  TARGETS,
  callsTables,
  latencyTable,
  turnDetailTable,
  tvFirstFailures,
  tvFirstTable,
  tvTable,
} from './speaker-gate/report.ts';
import { startEngines } from './voice-rig/world.ts';
// THROWAWAY (row R): the bars in use, the numbers the plan judges by and the audio's fingerprint.
import { barsOf } from '../../daemon/lib/speaker/levels.ts';
import type { SpeakerLevel } from '../../contract/speaker.ts';
import { audioOf, barsLine, callsNumbers, checkBars, judged, replyNumbers, tvNumbers } from './speaker-gate/rowr.ts';

/**
 * THE SPEAKER-LOCK GATE, STREAM TIER (opt-in: `FY_SPEAKER_GATE=1`). Real LibriSpeech voices (CC-BY-4.0; `speaker-gate/prepare-clips.sh`
 * makes the folder `FY_SPEAKER_CLIPS` names), each through its own simulated room (reverb, a TV's small speaker, room hiss), streamed in
 * real time through the daemon's real `VoiceStream` with the real speech engine and the real TitaNet speaker embedder. See
 * `speaker-gate/README.md` for what each cell measures and what it does not.
 *
 *   FY_SPEAKER_GATE=1 FY_SPEAKER_CLIPS=<folder> FY_NATIVE_LD=<libstdc++ folder> FY_VOICE_ENGINE_DIR=<copy of the speech engine folder> \
 *   FY_REPLY_VOICE_DIR=<copy of the reply voice folder> bun test --config=bunfig.realworld.toml packages/plugins/voice/tests/realworld/speaker-gate.realworld.test.ts
 *
 * Knobs: FY_SPEAKER_GATE_CELLS (comma list of scores, windows, replay, explain, stage2, drops, calls, tv, tvfirst, reply, latency; default all), FY_SPEAKER_GATE_OWNERS (calls, default 6),
 * FY_SPEAKER_GATE_PARALLEL (calls at once, default 3), FY_SPEAKER_GATE_TV_DB (how far below the person the TV plays, default 12),
 * FY_SPEAKER_GATE_OUT (where `results.md` and `results.json` go). It prints, writes the tables, then asserts the targets.
 */
const ASKED = process.env.FY_SPEAKER_GATE === '1';
const opened = ASKED ? openLibrary(process.env.FY_SPEAKER_CLIPS) : undefined;
if (opened !== undefined && 'missing' in opened) console.log(`speaker-gate skipped: ${opened.missing}`);
const library = opened !== undefined && 'library' in opened ? opened.library : undefined;
const CELLS = (
  process.env.FY_SPEAKER_GATE_CELLS ?? 'scores,windows,replay,explain,stage2,drops,calls,tv,tvfirst,reply,latency'
)
  .split(',')
  .filter(each => each !== '');
const OWNERS = Math.max(5, Number(process.env.FY_SPEAKER_GATE_OWNERS ?? '6'));
/** How many owners the TV-first cell is run for (each with a continuous and a podcast TV). */
const TVFIRST_OWNERS = Math.max(1, Number(process.env.FY_SPEAKER_GATE_TVFIRST_OWNERS ?? '1'));
const PARALLEL = Math.max(1, Number(process.env.FY_SPEAKER_GATE_PARALLEL ?? '3'));
const TV_DB = Number(process.env.FY_SPEAKER_GATE_TV_DB ?? '12');
const OUT =
  process.env.FY_SPEAKER_GATE_OUT ?? join(tmpdir(), 'speaker-gate', new Date().toISOString().replaceAll(':', '-'));
/**
 * THROWAWAY (row R): the lock level the start record asks for (`FY_SPEAKER_LEVEL`: loose, normal or strict; empty sends none, so the
 * stream judges with the Normal bars), and the bars that means. The run refuses to start on a level that does not exist.
 */
const LEVEL_TEXT = process.env.FY_SPEAKER_LEVEL ?? '';
const LEVEL = (['loose', 'normal', 'strict'] as const).find(each => each === LEVEL_TEXT);
if (LEVEL_TEXT !== '' && LEVEL === undefined) throw new Error(`FY_SPEAKER_LEVEL=${LEVEL_TEXT} is not loose, normal or strict`);
const ROW_R = process.env.FY_SPEAKER_ROW_R === '1';
const BARS = barsOf(LEVEL ?? 'normal');

describe.skipIf(library === undefined)('the speaker lock on the stream tier', () => {
  test('measures the lock and writes results.md', async () => {
    const log = (line: string): void => console.log(`[gate] ${line}`);
    await mkdir(OUT, { recursive: true });
    const engines = await startEngines();
    const embedder = await realEmbedder();
    const sections: string[] = [
      `# Speaker lock gate (stream tier)`,
      '',
      `Clips: LibriSpeech dev-clean-2 (CC-BY-4.0). ${new Date().toISOString()}.`,
      '',
    ];
    const json: Record<string, unknown> = {};
    let overloaded = 0;
    const loadAtStart = loadavg()[0] ?? 0;
    // THROWAWAY (row R): the box's 1-minute load while the run goes (a run that saw it over 60 is not evidence).
    let loadMax = 0;
    let loadOver = 0;
    let loadSamples = 0;
    const loadSampler = setInterval(() => {
      const one = loadavg()[0] ?? 0;
      loadSamples += 1;
      loadMax = Math.max(loadMax, one);
      if (one > 60) loadOver += 1;
    }, 5_000);
    const barProblems: string[] = [];
    let streams = 0;
    const rowr: Record<string, unknown> = {};
    const validity = (): string =>
      `Run validity: load average ${loadAtStart.toFixed(0)} at the start and ${(loadavg()[0] ?? 0).toFixed(0)} at the end on ${String(cpus().length)} cores; turns the engine could not keep up with (\`engine_*\`): **${String(overloaded)}**${overloaded > 0 ? ' — THIS RUN IS NOT EVIDENCE (the box was busy): run it again when it is quiet, or with fewer calls at once (FY_SPEAKER_GATE_PARALLEL).' : ' (none).'} THROWAWAY (row R): the highest 1-minute load seen while it ran is **${loadMax.toFixed(1)}** (${String(loadOver)} of ${String(loadSamples)} samples over 60); speakerLevel ${LEVEL ?? 'none'}, FY_SPEAKER_ROW_R ${ROW_R ? '1' : 'unset'}.`;
    // What has been measured so far is written every half minute: a call that dies late must not take the earlier cells' numbers with it.
    const flush = (): void => {
      try {
        mkdirSync(OUT, { recursive: true });
        writeFileSync(
          join(OUT, 'results.md'),
          `${[...sections.slice(0, 3), validity(), '', ...sections.slice(3)].join('\n')}\n`,
        );
        writeFileSync(join(OUT, 'results.json'), JSON.stringify(json));
      } catch {
        // The final write below says it again.
      }
    };
    const flusher = setInterval(flush, 30_000);
    const failures: string[] = [];
    // THROWAWAY (row R): the bars this run judges with, said before anything is measured (read through the function the stream's own start goes).
    const barsAtStart = barsLine(LEVEL ?? 'none', ROW_R, BARS);
    log(barsAtStart);
    sections.push(barsAtStart, '');
    // THROWAWAY (row R): an extra that must never cost the measurement: its own failure is said and left.
    const extra = <T>(name: string, make: () => T): T | undefined => {
      try {
        return make();
      } catch (error) {
        log(`rowr: the ${name} summary failed: ${String(error)}`);
        return undefined;
      }
    };
    try {
      expect(await embedder.available()).toEqual({ ok: true });
      const env: Env = {
        library: library as NonNullable<typeof library>,
        embedder,
        log,
        parallel: PARALLEL,
        replyEngine: engines.reply,
        transcribe: async samples => (await engines.speech.transcribe(samples)).text,
        run: async call => {
          const result = await runCall({
            ...call,
            engines,
            parts: { speaker: embedder },
            log,
            ...(LEVEL === undefined ? {} : { level: LEVEL }),
          });
          // A turn the engine could not keep up with (a box with other work on it) says nothing about the lock.
          overloaded += result.turns.filter(turn => turn.code?.startsWith('engine_') === true).length;
          // THROWAWAY (row R): the bars the lock of THIS stream began with (the stream's own line) must be the ones asked for.
          const checked = checkBars(call.label, result.beganWith, judged(BARS));
          streams += 1;
          log(`bars ${checked.line}`);
          barProblems.push(...checked.problems);
          return result;
        },
      };
      const owners = ownersOf(env.library, OWNERS);
      rowr.owners = owners;
      sections.push(`Owners (${String(owners.length)}): ${owners.join(', ')}.`, '');

      if (CELLS.includes('scores')) {
        log('scores: cosines by length');
        const rows: ScoreRow[] = [];
        for (const [index, owner] of owners.entries())
          rows.push(...(await scoreOwner(env.library, embedder, owner, 10 + index, log)));
        sections.push('## Score distributions (embedder only)', '', renderDistributions(rows), '');
        json.scores = rows;
      }
      if (CELLS.includes('windows')) {
        log('windows: 1.5 s window scores');
        const rows: WindowScore[] = [];
        for (const [index, owner] of owners.entries()) {
          const music = index % 2 === 1;
          rows.push(
            ...(await scoreWindows(
              buildCall(env.library, { owner, seed: 700 + index, ownerLong: 22, ownerShort: 10, otherLong: 12 }),
              embedder,
            )),
          );
          for (const gap of [undefined, [0.3, 1.4] as const])
            rows.push(
              ...(await scoreWindows(
                buildCall(env.library, {
                  owner,
                  seed: 750 + index,
                  ownerLong: 8,
                  ownerShort: 3,
                  otherLong: 0,
                  gapS: [5, 9],
                  tv: { startS: 11, seconds: 90, music, gapS: gap },
                  levels: { ownerDb: -23, otherDb: -24, tvBelowDb: TV_DB, noiseDb: -52 },
                }),
                embedder,
                { music },
              )),
            );
          log(`windows ${owner}: ${String(rows.length)} so far`);
        }
        sections.push(
          '## Window scores (1.5 s windows, hop 0.75 s, voiceprint from the first 3 s of the opening)',
          '',
          renderWindows(rows),
          '',
          '### The voices that sound most like an owner',
          '',
          renderLookalikes(rows),
          '',
        );
        json.windows = rows;
      }
      if (CELLS.includes('explain')) {
        log(
          'explain: why each wrong verdict, and whether a longer enrolment or no adaptation separates the lookalikes',
        );
        const { embedTurns, explain, renderWrong } = await import('./speaker-gate/replay.ts');
        const { SPEAKER_THRESHOLDS } = await import('../../daemon/lib/speaker/thresholds.ts');
        const variants = [
          { name: 'as shipped (enrol 3 s, adapts)', t: SPEAKER_THRESHOLDS },
          { name: 'never adapts', t: { ...SPEAKER_THRESHOLDS, updateScore: 2 } },
          { name: 'enrol 5 s', t: { ...SPEAKER_THRESHOLDS, enrolSeconds: 5 } },
          { name: 'enrol 6 s, never adapts', t: { ...SPEAKER_THRESHOLDS, enrolSeconds: 6, updateScore: 2 } },
        ] as const;
        const tally = variants.map(() => ({ otherIn: 0, otherN: 0, ownerOut: 0, ownerN: 0 }));
        sections.push(
          "## Why the wrong verdicts (the product lock replayed on the calls' scenarios, same seeds as the calls cell)",
          '',
        );
        for (const [index, owner] of owners.entries()) {
          const turns = await embedTurns(
            buildCall(env.library, { owner, seed: 100 + index, ownerLong: 22, ownerShort: 10, otherLong: 12 }),
            embedder,
          );
          for (const [v, variant] of variants.entries()) {
            const rows = explain(turns, variant.t);
            const slot = tally[v] as (typeof tally)[number];
            for (const row of rows) {
              if (row.kind === 'other') {
                slot.otherN += 1;
                if (row.verdict === 'me') slot.otherIn += 1;
              } else if (row.kind === 'owner' && row.lockBefore === 'locked' && !row.mixed) {
                slot.ownerN += 1;
                if (row.verdict !== 'me') slot.ownerOut += 1;
              }
            }
            if (v === 0) sections.push(renderWrong('As shipped', owner, rows), '');
          }
        }
        sections.push('| Variant | other voice let in | owner turns dropped |', '| --- | --- | --- |');
        for (const [v, variant] of variants.entries()) {
          const slot = tally[v] as (typeof tally)[number];
          sections.push(
            `| ${variant.name} | ${String(slot.otherIn)}/${String(slot.otherN)} | ${String(slot.ownerOut)}/${String(slot.ownerN)} |`,
          );
        }
        sections.push('');
      }
      if (CELLS.includes('drops')) {
        log('drops: which rule dropped each wrong turn, and the stage-2 variants');
        const { embedTurns } = await import('./speaker-gate/replay.ts');
        const { VARIANTS, countVariant, graceExposure, renderVariants, renderWrongTurns, runVariant } = await import(
          './speaker-gate/variants.ts'
        );
        const scenarios = owners.flatMap((owner, index) => [
          {
            owner,
            label: 'speech call',
            scenario: buildCall(env.library, {
              owner,
              seed: 100 + index,
              ownerLong: 22,
              ownerShort: 10,
              otherLong: 12,
            }),
          },
          {
            owner,
            label: 'TV call',
            scenario: buildCall(env.library, {
              owner,
              seed: 200 + index,
              ownerLong: 6,
              ownerShort: 3,
              otherLong: 0,
              gapS: [7, 13],
              tv: { startS: 11, seconds: 80, music: index % 2 === 1, gapS: [0.15, 0.7] },
              levels: { ownerDb: -23, otherDb: -24, tvBelowDb: TV_DB, noiseDb: -52 },
            }),
          },
        ]);
        const embedded = [] as { owner: string; label: string; turns: Awaited<ReturnType<typeof embedTurns>> }[];
        for (const each of scenarios) {
          embedded.push({ owner: each.owner, label: each.label, turns: await embedTurns(each.scenario, embedder) });
          log(`drops: embedded ${each.owner} ${each.label}`);
        }
        sections.push(
          "## The wrong verdicts, by rule (the product lock with stage 2, replayed on the calls' scenarios)",
          '',
        );
        const results = [] as { name: string; counts: ReturnType<typeof countVariant> }[];
        for (const [v, variant] of VARIANTS.entries()) {
          const calls = [] as Awaited<ReturnType<typeof runVariant>>[];
          for (const each of embedded) {
            const rows = await runVariant(each.turns, embedder, variant);
            calls.push(rows);
            if (v === 0) sections.push(renderWrongTurns(each.label, each.owner, rows), '');
          }
          results.push({ name: variant.name, counts: countVariant(calls) });
          log(`drops: ${variant.name} done`);
        }
        sections.push('## Stage-2 variants (turns after learning; same calls)', '', renderVariants(results), '');
        const g0 = [] as Awaited<ReturnType<typeof runVariant>>[];
        for (const each of embedded)
          g0.push(await runVariant(each.turns, embedder, VARIANTS[0] as (typeof VARIANTS)[number]));
        for (const seconds of [5, 8]) {
          const exposure = graceExposure(g0, seconds);
          sections.push(
            `Other-voice turns that began within ${String(seconds)} s after an accepted owner turn: ${String(exposure.within)} of ${String(exposure.of)} (${exposure.of === 0 ? 'n/a' : `${((exposure.within / exposure.of) * 100).toFixed(0)}%`}); of those, 1-3 s long with no window scoring as other: ${String(exposure.shortNoOther)}.`,
            '',
          );
        }
      }
      if (CELLS.includes('stage2')) {
        log('stage2: a second stage on the caller windows of each turn');
        const { embedTurns, renderStage2, stage2Counts, stage2Rows } = await import('./speaker-gate/replay.ts');
        const calls: Awaited<ReturnType<typeof stage2Rows>>[] = [];
        for (const [index, owner] of owners.entries()) {
          calls.push(
            await stage2Rows(
              await embedTurns(
                buildCall(env.library, { owner, seed: 100 + index, ownerLong: 22, ownerShort: 10, otherLong: 12 }),
                embedder,
              ),
              embedder,
            ),
          );
          calls.push(
            await stage2Rows(
              await embedTurns(
                buildCall(env.library, {
                  owner,
                  seed: 200 + index,
                  ownerLong: 6,
                  ownerShort: 3,
                  otherLong: 0,
                  gapS: [7, 13],
                  tv: { startS: 11, seconds: 80, music: index % 2 === 1, gapS: [0.15, 0.7] },
                  levels: { ownerDb: -23, otherDb: -24, tvBelowDb: TV_DB, noiseDb: -52 },
                }),
                embedder,
              ),
              embedder,
            ),
          );
          log(`stage2 ${owner} done`);
        }
        sections.push(
          '## A second stage (the first stage is the product lock; replayed on the same scenarios as the calls and the TV runs)',
          '',
          renderStage2([
            stage2Counts(calls, undefined),
            ...(['me', 'non-other'] as const).flatMap(audio =>
              [0.45, 0.47, 0.5].map(bar => stage2Counts(calls, bar, audio)),
            ),
          ]),
          '',
        );
      }
      if (CELLS.includes('replay')) {
        log('replay: the matcher over the scenarios, thresholds swept');
        // Loaded here: it reaches into the matcher's own modules, which only a build that has the speaker lock has.
        const { embedTurns, renderSweep, sweep } = await import('./speaker-gate/replay.ts');
        const calls: (readonly ReplayTurn[])[] = [];
        for (const [index, owner] of owners.entries()) {
          calls.push(
            await embedTurns(
              buildCall(env.library, { owner, seed: 500 + index, ownerLong: 22, ownerShort: 10, otherLong: 12 }),
              embedder,
            ),
          );
          calls.push(
            await embedTurns(
              buildCall(env.library, {
                owner,
                seed: 600 + index,
                ownerLong: 6,
                ownerShort: 3,
                otherLong: 0,
                gapS: [7, 13],
                tv: { startS: 11, seconds: 80, music: index % 2 === 1 },
                levels: { ownerDb: -23, otherDb: -24, tvBelowDb: TV_DB, noiseDb: -52 },
              }),
              embedder,
            ),
          );
        }
        const rows = sweep(calls);
        sections.push(
          '## Threshold sweep (the product matcher replayed on the scenarios; embedder real, no speech-to-text)',
          '',
          renderSweep(rows),
          '',
        );
        json.sweep = rows;
      }
      if (CELLS.includes('calls')) {
        log('calls: owners with a second person');
        const cell = await callsCell(env, owners, 100);
        const tables = callsTables(cell.scores);
        sections.push('## 1 and 2. The owner and a second person', '', tables.markdown, '');
        json.calls = cell.scores;
        for (const call of cell.calls)
          await writeFile(join(OUT, `turns-${call.label}.md`), `${turnDetailTable(call.label, turnDetails(call))}\n`);
        if (!tables.verdicts.ownerLong.ok)
          failures.push(
            `owner wrongly dropped ${String(tables.verdicts.ownerLong.count)}/${String(tables.verdicts.ownerLong.of)}`,
          );
        if (!tables.verdicts.other.ok)
          failures.push(
            `other wrongly accepted ${String(tables.verdicts.other.count)}/${String(tables.verdicts.other.of)}`,
          );
        // THROWAWAY (row R): the numbers the plan judges by.
        rowr.calls = extra('calls', () => callsNumbers(cell));
        const calls = rowr.calls as ReturnType<typeof callsNumbers> | undefined;
        if (calls !== undefined)
          log(
            `rowr calls: owner utterances of 1 s and more dropped ${String(calls.ownerLong.dropped.count)} of ${String(calls.ownerLong.dropped.of)}; under 1 s dropped ${String(calls.ownerShort.dropped.count)} of ${String(calls.ownerShort.dropped.of)}; second person accepted ${String(calls.other.accepted.count)} of ${String(calls.other.accepted.of)}; never locked ${String(calls.neverLocked)} of ${String(calls.calls)} calls`,
          );
      }
      const PODCAST: readonly [number, number] = [0.3, 1.4];
      if (CELLS.includes('tv')) {
        for (const [name, gap, seed] of [
          ['continuous TV, gaps 0.15-0.7 s (stress)', undefined, 200],
          ['podcast TV, gaps 0.3-1.4 s', PODCAST, 250],
        ] as const) {
          log(`tv: ${name}`);
          const runs = await tvCell(env, owners.slice(0, 3), seed, TV_DB, gap, gap === undefined ? 'tv' : 'pod');
          const table = tvTable(runs);
          sections.push(
            `## 3. A TV in the room (-${String(TV_DB)} dB): ${name}`,
            '',
            table.markdown,
            '',
            ...runs.flatMap(run => [turnDetailTable(run.label, run.details), '']),
          );
          json[`tv-${gap === undefined ? 'continuous' : 'podcast'}`] = runs.map(run => ({ ...run, call: undefined }));
          if (!table.ok) failures.push(`a TV turn was sent (${name})`);
          // THROWAWAY (row R): the numbers of this TV kind (both kinds together are in the file and the last line).
          const tv = extra(`tv ${name}`, () => tvNumbers(runs, name));
          rowr.tv = [...((rowr.tv as unknown[] | undefined) ?? []), ...(tv === undefined ? [] : [tv])];
          if (tv !== undefined)
            log(
              `rowr tv (${name}): TV turns sent ${String(tv.tvTurns.sent)} of ${String(tv.tvTurns.n)} (+${String(tv.tvTurns.mixedSent)} mixed with his words); the owner over the TV dropped ${String(tv.ownerOverTv.dropped.count)} of ${String(tv.ownerOverTv.dropped.of)}`,
            );
        }
      }
      if (CELLS.includes('tvfirst')) {
        for (const [index, tvOwner] of owners.slice(0, TVFIRST_OWNERS).entries())
          for (const [name, gap, seed] of [
            ['continuous TV', undefined, 300 + index * 11],
            ['podcast TV', PODCAST, 350 + index * 11],
          ] as const) {
            log(`tvfirst: ${name}, owner ${tvOwner}`);
            const first = await tvFirstCell(env, tvOwner, seed, gap);
            sections.push(
              `## 4. The TV is talking when Talk is pressed: ${name} (owner ${tvOwner})`,
              '',
              tvFirstTable(first),
              '',
              turnDetailTable(`tvfirst (${name}, owner ${tvOwner})`, first.details),
              '',
            );
            json[`tvfirst-${gap === undefined ? 'continuous' : 'podcast'}-${tvOwner}`] = { ...first, call: undefined };
            for (const failure of tvFirstFailures(first))
              failures.push(`tvfirst (${name}, owner ${tvOwner}): ${failure}`);
          }
      }
      if (CELLS.includes('reply')) {
        log("reply: the machine's reply is playing while the owner, a second person and a TV talk over it");
        // What the engine heard in each cut phrase is kept between runs (FY_SPEAKER_PHRASES): a phrase is read once.
        const heardFile = process.env.FY_SPEAKER_PHRASES;
        const heard = new Map<string, string>(
          heardFile !== undefined && existsSync(heardFile)
            ? (Object.entries(JSON.parse(readFileSync(heardFile, 'utf8')) as Record<string, string>) as [
                string,
                string,
              ][])
            : [],
        );
        const cell = await replyCell(
          env,
          owners.slice(0, Number(process.env.FY_SPEAKER_REPLY_OWNERS ?? owners.length)),
          900,
          heard,
        );
        if (heardFile !== undefined) writeFileSync(heardFile, JSON.stringify(Object.fromEntries(heard)));
        const table = replyTables(cell);
        sections.push(
          '## 7. The reply is playing: the owner, a second person and a TV talk over it',
          '',
          table.markdown,
          '',
          '<details><summary>Every phrase over a reply</summary>',
          '',
          replyDetail(cell),
          '',
          '</details>',
          '',
        );
        json.reply = cell.scores;
        for (const call of cell.calls)
          await writeFile(join(OUT, `turns-${call.label}.md`), `${turnDetailTable(call.label, turnDetails(call))}\n`);
        failures.push(...table.failures);
        // THROWAWAY (row R): the numbers the plan judges by, and a fingerprint of each call's audio (the same seeds must give the same).
        rowr.reply = extra('reply', () => replyNumbers(cell));
        const audio = extra('reply audio', () => cell.scenarios.map(audioOf)) ?? [];
        rowr.audio = audio;
        for (const each of audio)
          log(
            `reply audio ${each.owner}: seed ${String(each.seed)}, ${String(each.seconds)} s, ${String(each.replies)} replies, script ${each.script}, track ${each.track}`,
          );
        const reply = rowr.reply as ReturnType<typeof replyNumbers> | undefined;
        if (reply !== undefined)
          log(
            `rowr reply: owner phrases wrongly dropped ${String(reply.owner.dropped.count)} of ${String(reply.owner.dropped.of)} (recorded voices ${String(reply.ownerRecorded.dropped.count)} of ${String(reply.ownerRecorded.dropped.of)}; the synthetic owner ${String(reply.ownerSynthetic.dropped.count)} of ${String(reply.ownerSynthetic.dropped.of)}); second person's phrases accepted ${String(reply.other.accepted.count)} of ${String(reply.other.accepted.of)}; TV turns sent ${String(reply.tvTurns.sent)} of ${String(reply.tvTurns.n)} (+${String(reply.tvTurns.mixedSent)} mixed); TV phrases accepted ${String(reply.tvPhrases.accepted.count)} of ${String(reply.tvPhrases.accepted.of)}; stop-and-wait ${JSON.stringify(reply.stopAndWait)}`,
          );
      }
      if (CELLS.includes('latency')) {
        log('latency: lock on against lock off');
        const cell = await latencyCell(env, owners.slice(0, 3), 400, 2);
        const table = latencyTable(cell);
        sections.push('## 5. Added end-of-turn latency', '', table.markdown, '');
        json.latency = { on: [...cell.on.entries()], off: [...cell.off.entries()] };
        if (!(table.addedMedian < TARGETS.addedLatencyMs))
          failures.push(`added latency ${table.addedMedian.toFixed(0)} ms`);
      }
      // THROWAWAY (row R): whether every stream began with the bars asked for, said in the report and asserted.
      sections.push(
        `Bars each stream began with (the stream's own line at its start): ${String(streams)} streams; ${barProblems.length === 0 ? 'every one as asked above' : 'NOT every one as asked'}.`,
        '',
      );
      rowr.barsChecked = { streams, problems: barProblems };
      for (const problem of barProblems) failures.push(`bars: ${problem}`);
    } finally {
      clearInterval(flusher);
      clearInterval(loadSampler);
      flush();
      console.log(`[gate] results in ${OUT}\n${sections.join('\n')}`);
      // THROWAWAY (row R): one file and short lines with what the run is judged by, so the last lines of a log are enough to read it.
      try {
        const summary = {
          speakerLevel: LEVEL ?? 'none',
          rowR: ROW_R,
          // In the order of the line below: meScore, otherScore, loneScore, shortStrongScore, stageTwoMidScore, stageTwoLongScore, bareStopScore.
          bars: Object.values(judged(BARS)),
          cells: CELLS,
          engineTurns: overloaded,
          loadAtStart: Number(loadAtStart.toFixed(1)),
          loadAtEnd: Number((loadavg()[0] ?? 0).toFixed(1)),
          loadMax: Number(loadMax.toFixed(1)),
          loadOver60: loadOver,
          loadSamples,
          out: OUT,
          ...rowr,
        };
        writeFileSync(join(OUT, 'rowr.json'), JSON.stringify(summary));
        const reply = rowr.reply as ReturnType<typeof replyNumbers> | undefined;
        const calls = rowr.calls as ReturnType<typeof callsNumbers> | undefined;
        const pair = (of: { count: number; of: number }): string => `${String(of.count)}/${String(of.of)}`;
        console.log(
          `[rowr] ${JSON.stringify({
            speakerLevel: summary.speakerLevel,
            rowR: ROW_R,
            bars: summary.bars,
            cells: CELLS,
            streams,
            barProblems: barProblems.length,
            engineTurns: overloaded,
            load: [summary.loadAtStart, summary.loadMax, summary.loadAtEnd, loadOver, loadSamples],
            ...(reply === undefined
              ? {}
              : {
                  ownerDropped: pair(reply.owner.dropped),
                  ownerDroppedRecorded: pair(reply.ownerRecorded.dropped),
                  ownerDroppedSynthetic: pair(reply.ownerSynthetic.dropped),
                  otherAccepted: pair(reply.other.accepted),
                  tvTurnsSent: reply.tvTurns.sent,
                  tvTurns: reply.tvTurns.n,
                  tvTurnsMixedSent: reply.tvTurns.mixedSent,
                  tvPhrasesAccepted: pair(reply.tvPhrases.accepted),
                }),
            ...(calls === undefined
              ? {}
              : {
                  ownerLongDropped: pair(calls.ownerLong.dropped),
                  ownerShortDropped: pair(calls.ownerShort.dropped),
                  otherAccepted: pair(calls.other.accepted),
                }),
          })}`,
        );
        for (const each of (rowr.audio as ReturnType<typeof audioOf>[] | undefined) ?? [])
          console.log(`[rowr] audio ${each.owner} seed ${String(each.seed)} script ${each.script} track ${each.track}`);
      } catch (error) {
        console.log(`[rowr] the summary failed: ${String(error)}`);
      }
      await embedder.unload();
      await engines.stop();
    }
    void ENROL_S;
    expect(failures).toEqual([]);
  }, 5_400_000);
});
