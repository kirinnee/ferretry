import { unitLoudness } from './align.ts';
import {
  type RelearnLevels,
  type WindowRow,
  relearnLevels,
  relearnWindowRows,
  renderRules,
  renderWindowRows,
} from './levels.ts';
import { SPEAKER_THRESHOLDS } from '../../../daemon/lib/speaker/thresholds.ts';
/**
 * The gate's cells on the STREAM tier (no browser): each builds scenarios, runs them through `runCall`, and scores them.
 * The numbers each cell reports carry their n; `report.ts` turns them into the tables.
 */
import type { SpeakerEmbedder } from '../../../contract/speaker.ts';
import type { AnswerPolicy, CallResult } from './call-run.ts';
import type { Library } from './clips.ts';
import { type Scenario, buildCall } from './scenario.ts';
import {
  type CallScore,
  type SegmentFate,
  type Tally,
  type TurnDetail,
  UNITS_PER_S,
  coverage,
  fateOf,
  scoreCall,
  tally,
  turnDetails,
} from './score.ts';

export interface Env {
  readonly library: Library;
  readonly embedder: SpeakerEmbedder;
  /** One scripted call through whichever tier this run is (the stream tier or the rig). */
  readonly run: (call: {
    readonly scenario: Scenario;
    readonly lock: 'on' | 'off';
    readonly answer?: AnswerPolicy;
    readonly label: string;
  }) => Promise<CallResult>;
  /** The words the speech engine hears in a clean clip (for what leaked into a sent turn). */
  readonly transcribe: (samples: Float32Array) => Promise<string>;
  readonly log: (line: string) => void;
  /** Calls run at the same time (the engines are shared; the latency cell always runs one at a time). */
  readonly parallel: number;
}

/** Runs `jobs` with at most `width` in flight, keeping the order of the results. */
async function inBatches<T>(jobs: readonly (() => Promise<T>)[], width: number): Promise<T[]> {
  const results: T[] = [];
  for (let at = 0; at < jobs.length; at += width)
    results.push(...(await Promise.all(jobs.slice(at, at + width).map(job => job()))));
  return results;
}

/** Owner ids with enough speech for a call of 22 + 10 utterances, most speech first. */
export function ownersOf(library: Library, count: number): string[] {
  return [...library.speakers.entries()]
    .map(([id, clips]) => ({ id, total: clips.reduce((sum, clip) => sum + clip.samples.length, 0) }))
    .sort((a, b) => b.total - a.total)
    .slice(0, count)
    .map(item => item.id);
}

// ---- items 1 and 2: the owner's calls, with a second person ------------------------------------------------------------

export interface CallsCell {
  readonly scores: readonly CallScore[];
  readonly calls: readonly CallResult[];
}

export async function callsCell(env: Env, owners: readonly string[], seed: number): Promise<CallsCell> {
  const calls = await inBatches(
    owners.map((owner, index) => async () => {
      const scenario = buildCall(env.library, {
        owner,
        seed: seed + index,
        ownerLong: 22,
        ownerShort: 10,
        otherLong: 12,
      });
      env.log(`calls: ${owner} starts (${scenario.durationS.toFixed(0)} s)`);
      const call = await env.run({ scenario, lock: 'on', label: `calls-${owner}` });
      env.log(`calls: ${owner} done`);
      return call;
    }),
    env.parallel,
  );
  return { calls, scores: calls.map(scoreCall) };
}

// ---- item 3: a TV in the room ----------------------------------------------------------------------------------------

export interface TvRun {
  readonly label: string;
  readonly music: boolean;
  readonly tvBelowDb: number;
  readonly score: CallScore;
  readonly call: CallResult;
  /** Owner utterances during the TV (the owner speaking sometimes): how many were sent. */
  readonly ownerOverTv: Tally;
  readonly details: readonly TurnDetail[];
  /** Turns sent with the owner's words in them: how many words they hold, and how many of those are the TV's (heard in the TV's clips and not in the owner's). */
  readonly leaks: readonly { turn: number; words: number; tvWords: number }[];
}

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z']+/u)
    .filter(word => word.length >= 4);

/** The words of each clip the scenario used, as the engine hears them clean, by clip id (cached across calls). */
const heard = new Map<string, Set<string>>();
async function vocabulary(env: Env, clipId: string): Promise<Set<string>> {
  const known = heard.get(clipId);
  if (known !== undefined) return known;
  const clip = [...env.library.speakers.values()].flat().find(each => each.id === clipId.split('@')[0]);
  const words = new Set(clip === undefined ? [] : wordsOf(await env.transcribe(clip.samples)));
  heard.set(clipId, words);
  return words;
}

/** For each sent turn that holds both the owner and the TV, how many of its words are only the TV's. */
async function leaks(env: Env, call: CallResult): Promise<{ turn: number; words: number; tvWords: number }[]> {
  const out: { turn: number; words: number; tvWords: number }[] = [];
  for (const detail of turnDetails(call)) {
    if (detail.outcome !== 'sent' || detail.owner < 0.4 || detail.tv < 0.4) continue;
    const turn = call.turns.find(each => each.turn === detail.turn);
    const message = call.sent.find(each => each.sendId === turn?.sendId)?.message;
    if (message === undefined) continue;
    const inside = call.scenario.segments.filter(segment => segment.endS > detail.fromS && segment.startS < detail.toS);
    const owner = new Set<string>();
    const tv = new Set<string>();
    for (const segment of inside)
      for (const word of await vocabulary(env, segment.clipId)) (segment.kind === 'tv' ? tv : owner).add(word);
    const said = wordsOf(message);
    out.push({
      turn: detail.turn,
      words: said.length,
      tvWords: said.filter(word => tv.has(word) && !owner.has(word)).length,
    });
  }
  return out;
}

export async function tvCell(
  env: Env,
  owners: readonly string[],
  seed: number,
  tvBelowDb: number,
  tvGapS: readonly [number, number] = [0.15, 0.7],
  prefix = 'tv',
): Promise<TvRun[]> {
  return await inBatches(
    owners.map((owner, index) => async (): Promise<TvRun> => {
      const music = index === 1;
      const scenario = buildCall(env.library, {
        owner,
        seed: seed + index,
        ownerLong: 5,
        ownerShort: 2,
        otherLong: 0,
        gapS: [7, 13],
        tv: { startS: 11, seconds: 80, music, gapS: tvGapS },
        levels: { ownerDb: -23, otherDb: -24, tvBelowDb, noiseDb: -52 },
      });
      env.log(
        `tv: run ${String(index + 1)} (${owner}, ${String(tvBelowDb)} dB below, ${music ? 'with music' : 'speech only'})`,
      );
      const call = await env.run({ scenario, lock: 'on', label: `${prefix}-${String(index + 1)}` });
      const score = scoreCall(call);
      const owned = scenario.segments
        .filter(segment => segment.kind === 'owner' && segment.role !== 'enrol')
        .map(segment => fateOf(call, segment));
      return {
        label: `${prefix}-${String(index + 1)}`,
        music,
        tvBelowDb,
        score,
        call,
        ownerOverTv: tally(owned),
        details: turnDetails(call),
        leaks: await leaks(env, call),
      };
    }),
    env.parallel,
  );
}

// ---- item 4: the TV is talking first -----------------------------------------------------------------------------------

export interface TvFirst {
  readonly call: CallResult;
  readonly lockedAtS: number | undefined;
  /** What the voiceprint was made from: seconds of each voice inside the first turns until `locked`. */
  readonly enrolledOn: Record<'owner' | 'other' | 'tv', number>;
  readonly ownerBeforeAnswer: Tally;
  readonly askAtS: number | undefined;
  readonly answeredAtS: number | undefined;
  readonly ownerAfterAnswer: Tally;
  readonly afterAnswerLockTimeline: readonly { atS: number; lock: string }[];
  readonly tvAfterAnswer: { n: number; sent: number; dropped: number; notSent: number };
  readonly details: readonly TurnDetail[];
  /** The level of the owner's and the TV's windows over the voice thrown away, after the answer (what the re-learning loudness rule reads). */
  readonly levels: RelearnLevels | undefined;
  /** Per window after the answer: the voice's distance from the thrown print and which rule turned the owner away (rendered). */
  readonly windowsReport: string;
  /** Every window after the answer with its cosine to the thrown print and its level gap (kept in results.json). */
  readonly windowRows: readonly WindowRow[];
}

export async function tvFirstCell(
  env: Env,
  owner: string,
  seed: number,
  tvGapS: readonly [number, number] = [0.15, 0.7],
): Promise<TvFirst> {
  const scenario = buildCall(env.library, {
    owner,
    seed,
    ownerLong: 8,
    ownerShort: 2,
    otherLong: 0,
    gapS: [4, 8],
    ownerStartsS: 14,
    tv: { startS: 0, seconds: 110, music: false, gapS: tvGapS },
  });
  const call = await env.run({ scenario, lock: 'on', answer: () => ({ answer: 'me', afterS: 1.5 }), label: 'tvfirst' });
  const locked = call.lockTimeline.find(entry => entry.lock === 'locked');
  const ask = call.asks[0];
  const answeredUnit = ask?.answeredUnit;
  const enrolledOn = coverage(scenario.segments, 0, locked?.unit ?? 0);
  const owner_ = scenario.segments.filter(segment => segment.kind === 'owner');
  const fates = (segments: typeof owner_): SegmentFate[] => segments.map(segment => fateOf(call, segment));
  const beforeAnswer = owner_.filter(
    segment => answeredUnit === undefined || Math.floor(segment.startS * UNITS_PER_S) < answeredUnit,
  );
  const afterAnswer = owner_.filter(
    segment => answeredUnit !== undefined && Math.floor(segment.startS * UNITS_PER_S) >= answeredUnit,
  );
  let tvN = 0;
  let tvSent = 0;
  let tvDropped = 0;
  let tvNotSent = 0;
  for (const turn of call.turns) {
    if (
      answeredUnit === undefined ||
      turn.beganUnit === undefined ||
      turn.beganUnit < answeredUnit + 2 * UNITS_PER_S ||
      turn.outcome === undefined
    )
      continue;
    const end = turn.beganUnit + 1;
    const cover = coverage(scenario.segments, turn.beganUnit, end + 2 * UNITS_PER_S);
    if (cover.tv < 0.4 || cover.owner > cover.tv) continue;
    tvN += 1;
    if (turn.outcome === 'sent') tvSent += 1;
    else if (turn.code === 'other_speaker' || turn.code === 'speaker_unsure') tvDropped += 1;
    else tvNotSent += 1;
  }
  const measured =
    answeredUnit === undefined
      ? undefined
      : await relearnWindowRows(
          call.uplinkPcm ?? scenario.track,
          call.scenario.segments,
          answeredUnit / UNITS_PER_S,
          samples => env.embedder.embed(samples),
        );
  const windowsReport = [
    renderWindowRows('Windows after the answer', measured, SPEAKER_THRESHOLDS.thrownScore, [
      SPEAKER_THRESHOLDS.relearnLoudDb,
      3,
      0,
    ]),
    '',
    renderRules(measured, call.scenario.segments, (answeredUnit ?? 0) / UNITS_PER_S, [
      { name: 'B: +5 dB and cos < .40', clearDb: Infinity, gapDb: 5, cosBar: 0.4 },
      { name: 'B relaxed: +3 dB and cos < .40', clearDb: Infinity, gapDb: 3, cosBar: 0.4 },
      { name: 'G: +6 dB (any cos) OR +3 dB and cos < .40', clearDb: 6, gapDb: 3, cosBar: 0.4 },
      { name: 'G variant: +5 dB (any cos) OR +3 dB and cos < .40', clearDb: 5, gapDb: 3, cosBar: 0.4 },
    ]),
  ].join('\n');
  // The TV turns sent after the answer: while the lock was still learning again, or after it locked.
  const relockUnit = call.lockTimeline.find(
    entry => entry.lock === 'locked' && answeredUnit !== undefined && entry.unit > answeredUnit,
  )?.unit;
  const detailOf = new Map(turnDetails(call).map(detail => [detail.turn, detail]));
  const tvSentRows = call.turns
    .filter(
      turn =>
        answeredUnit !== undefined &&
        turn.beganUnit !== undefined &&
        turn.beganUnit >= answeredUnit &&
        turn.outcome === 'sent',
    )
    .flatMap(turn => {
      const cover = coverage(
        scenario.segments,
        turn.beganUnit as number,
        (turn.beganUnit as number) + 1 + 2 * UNITS_PER_S,
      );
      if (cover.tv < 0.4 || cover.owner > cover.tv) return [];
      const detail = detailOf.get(turn.turn);
      return [
        `| ${String(turn.turn)} | ${((turn.beganUnit as number) / UNITS_PER_S).toFixed(1)} | ${relockUnit === undefined || (turn.beganUnit as number) < relockUnit ? 'DURING re-learning' : 'AFTER re-lock'} | ${detail === undefined ? '-' : `${detail.owner.toFixed(1)} / ${detail.tv.toFixed(1)}`} | ${detail?.best === undefined ? '-' : detail.best.toFixed(2)} | ${detail?.windows === undefined ? '-' : `${String(detail.windows)} (${String(detail.otherWindows ?? 0)})`} | ${detail?.stage === undefined ? '-' : detail.stage.toFixed(2)} |`,
      ];
    });
  const tvSentReport =
    tvSentRows.length === 0
      ? 'No TV-only turn was sent after the answer.'
      : [
          'TV turns SENT after the answer:',
          '',
          '| Turn | from s | when | owner s / TV s inside | best window | windows (other) | stage 2 |',
          '| --- | --- | --- | --- | --- | --- | --- |',
          ...tvSentRows,
        ].join('\n');
  return {
    call,
    windowsReport: `${windowsReport}\n\n${tvSentReport}`,
    windowRows: measured?.rows ?? [],
    lockedAtS: locked === undefined ? undefined : locked.unit / UNITS_PER_S,
    enrolledOn,
    ownerBeforeAnswer: tally(fates(beforeAnswer)),
    askAtS: ask === undefined ? undefined : ask.unit / UNITS_PER_S,
    answeredAtS: answeredUnit === undefined ? undefined : answeredUnit / UNITS_PER_S,
    ownerAfterAnswer: tally(fates(afterAnswer)),
    levels: relearnLevels(
      call.uplinkRms ?? unitLoudness(scenario.track),
      call.scenario.segments,
      answeredUnit === undefined ? undefined : answeredUnit / UNITS_PER_S,
      call.lockTimeline.find(
        entry => entry.lock === 'locked' && answeredUnit !== undefined && entry.unit > answeredUnit,
      )?.unit === undefined
        ? undefined
        : (call.lockTimeline.find(
            entry => entry.lock === 'locked' && answeredUnit !== undefined && entry.unit > answeredUnit,
          )?.unit as number) / UNITS_PER_S,
    ),
    afterAnswerLockTimeline: call.lockTimeline
      .filter(entry => answeredUnit !== undefined && entry.unit >= answeredUnit)
      .map(entry => ({ atS: entry.unit / UNITS_PER_S, lock: entry.lock })),
    tvAfterAnswer: { n: tvN, sent: tvSent, dropped: tvDropped, notSent: tvNotSent },
    details: turnDetails(call),
  };
}

// ---- item 5: end-of-turn latency, lock on against lock off, same clips ---------------------------------------------------

export interface LatencyCell {
  /** Speech end to send (ms) per owner utterance, keyed by round, owner and clip, for each mode. */
  readonly on: ReadonlyMap<string, number>;
  readonly off: ReadonlyMap<string, number>;
}

export async function latencyCell(
  env: Env,
  owners: readonly string[],
  seed: number,
  rounds: number,
): Promise<LatencyCell> {
  const on = new Map<string, number>();
  const off = new Map<string, number>();
  for (let round = 0; round < rounds; round += 1)
    for (const [index, owner] of owners.entries()) {
      // The same scenario twice, back to back, alternating which goes first (a drifting box hits both alike).
      const scenario = buildCall(env.library, {
        owner,
        seed: seed + index,
        ownerLong: 10,
        ownerShort: 4,
        otherLong: 0,
      });
      const order: ('on' | 'off')[] = (round + index) % 2 === 0 ? ['on', 'off'] : ['off', 'on'];
      for (const lock of order) {
        env.log(`latency: round ${String(round + 1)} ${owner} lock ${lock}`);
        const call = await env.run({ scenario, lock, label: `lat-${lock}-${owner}-${String(round)}` });
        for (const segment of scenario.segments) {
          if (segment.kind !== 'owner') continue;
          const fate = fateOf(call, segment);
          if (fate.latencyMs !== undefined)
            (lock === 'on' ? on : off).set(`${String(round)}|${owner}|${segment.clipId}`, fate.latencyMs);
        }
      }
    }
  return { on, off };
}

/** On minus off, for the utterances sent in both modes. */
export const pairedDifferences = (cell: LatencyCell): number[] =>
  [...cell.on.entries()].flatMap(([key, ms]) => {
    const other = cell.off.get(key);
    return other === undefined ? [] : [ms - other];
  });
