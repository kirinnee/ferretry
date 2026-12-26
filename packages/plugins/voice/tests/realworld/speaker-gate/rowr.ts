/**
 * THROWAWAY (the row R measurement; never merged). What a run prints BESIDES the gate's own tables, so that the last lines of its log are
 * enough to read it: the bars asked for, whether every stream began with them, the numbers the plan judges by, and a fingerprint of the
 * audio a cell used (two runs on the same audio must show the same). Pure: it reads a cell's results and writes nothing. The gate's own
 * scoring (`score.ts`, `reply-score.ts`) is not touched: every number here is a sum of what those give.
 *
 * Run alone (`bun .../rowr.ts`) it counts a made-up reply cell and a made-up call, and leaves a non-zero code when its own sums are not
 * the ones written below: a check that this module links and counts, to run before a long run starts.
 */
import { createHash } from 'node:crypto';
import type { SpeakerThresholds } from '../../../daemon/lib/speaker/thresholds.ts';
import type { CallsCell, ReplyCell, TvRun } from './cells.ts';
import type { EpisodeKind, ReplyScenario } from './reply-scenario.ts';
import type { ReplyScore } from './reply-score.ts';
import { totalsOf } from './reply-score.ts';
import { addTallies, scoreCall, type CallScore, type Tally, wronglyAccepted, wronglyDropped } from './score.ts';
import type { CallResult } from './call-run.ts';

// ---- the bars ---------------------------------------------------------------------------------------------------------------

/** The bars the plan speaks about; every other bar is `normal`'s at each level (row R changes none of them). */
export const BARS_JUDGED = [
  'meScore',
  'otherScore',
  'loneScore',
  'shortStrongScore',
  'stageTwoMidScore',
  'stageTwoLongScore',
  'bareStopScore',
] as const;
export type JudgedBar = (typeof BARS_JUDGED)[number];
export type Judged = Record<JudgedBar, number>;

export const judged = (t: SpeakerThresholds): Judged => ({
  meScore: t.meScore,
  otherScore: t.otherScore,
  loneScore: t.loneScore,
  shortStrongScore: t.shortStrongScore,
  stageTwoMidScore: t.stageTwoMidScore,
  stageTwoLongScore: t.stageTwoLongScore,
  bareStopScore: t.bareStopScore,
});

const said = (bars: Readonly<Record<string, string | number | boolean | undefined>>): string =>
  BARS_JUDGED.map(bar => `${bar} ${String(bars[bar])}`).join(', ');

/** One line: the bars of a level as `barsOf` gives them. */
export const barsLine = (asked: string, rowR: boolean, t: SpeakerThresholds): string =>
  `bars in use: speakerLevel ${asked}, FY_SPEAKER_ROW_R ${rowR ? '1' : 'unset'}: ${said(judged(t))}`;

/**
 * What the stream logged when its lock began: a line to print, and what is wrong with the bars (nothing, when they are the ones asked for).
 */
export function checkBars(
  label: string,
  seen: Readonly<Record<string, string | number | boolean>> | undefined,
  wanted: Judged,
): { readonly line: string; readonly problems: readonly string[] } {
  if (seen === undefined)
    return { line: `${label}: the stream said no bars`, problems: [`${label}: the stream said no bars`] };
  const problems = BARS_JUDGED.filter(bar => seen[bar] !== wanted[bar]).map(
    bar => `${label}: ${bar} is ${String(seen[bar])}, asked ${String(wanted[bar])}`,
  );
  return {
    line: `${label}: the lock began with speakerLevel ${String(seen.level ?? 'none')}, FY_SPEAKER_ROW_R ${seen.rowR === true ? '1' : 'unset'}: ${said(seen)}`,
    problems,
  };
}

// ---- counts ---------------------------------------------------------------------------------------------------------------

/** `count` of `of`: the share is left to the reader (an empty `of` is no share at all). */
interface Of {
  readonly count: number;
  readonly of: number;
}

/** A tally with its two readings: `dropped` is what the lock wrongly dropped, `accepted` what it wrongly let in (both the gate's own). */
interface Counted extends Tally {
  readonly dropped: Of;
  readonly accepted: Of;
}

const counted = (item: Tally): Counted => {
  const dropped = wronglyDropped(item);
  const accepted = wronglyAccepted(item);
  return {
    ...item,
    dropped: { count: dropped.count, of: dropped.of },
    accepted: { count: accepted.count, of: accepted.of },
  };
};

const emptyTv = (): { n: number; sent: number; mixedSent: number; dropped: number; notSent: number } => ({
  n: 0,
  sent: 0,
  mixedSent: 0,
  dropped: 0,
  notSent: 0,
});
type TvTurns = ReturnType<typeof emptyTv>;
const sumTv = (items: readonly TvTurns[]): TvTurns => {
  const out = emptyTv();
  for (const item of items)
    for (const key of Object.keys(out) as (keyof TvTurns)[]) out[key] += item[key];
  return out;
};

// ---- the reply cell --------------------------------------------------------------------------------------------------------

const isSynthetic = (score: ReplyScore): boolean => score.owner.startsWith('kokoro');

export interface ReplyNumbers {
  readonly calls: number;
  /** The owner's phrases over the reply (kinds `owner` and `both`), every call. */
  readonly owner: Counted;
  /** The same, the recorded LibriSpeech voices only. */
  readonly ownerRecorded: Counted;
  /** The same, the synthetic owner (the reply voice) only. */
  readonly ownerSynthetic: Counted;
  /** The second person's phrases over the reply (kind `other`); `accepted` = sent as the owner's turn. */
  readonly other: Counted;
  /** The TV's short phrases over the reply (kind `tv-phrases`); `accepted` = sent as the owner's turn. */
  readonly tvPhrases: Counted;
  /** Turns that carried TV speech over the continuous episodes (`tv`, `both`): `sent` is a TV-only turn sent, the failure. */
  readonly tvTurns: TvTurns;
  /** Messages that carry the stop-and-wait, by kind of reply. */
  readonly stopAndWait: Readonly<Record<string, number>>;
  /** Turns whose live words held a stop word, and how many the page would have cut the reply for, by kind. */
  readonly stopWordTurns: Readonly<Record<string, Of>>;
  /** The phrases over the reply of every kind, as the gate counts them. */
  readonly byKind: Readonly<Record<string, Tally>>;
  readonly perOwner: readonly {
    /** Who the call's owner is (the speaker id, or `kokoro1` to `kokoro3`). */
    readonly owner: string;
    readonly synthetic: boolean;
    readonly lockedAtS: number | undefined;
    readonly replies: number;
    /** The owner's phrases over the reply in this call. */
    readonly ownerPhrases: Counted;
    /** The second person's phrases over the reply in this call. */
    readonly otherPhrases: Counted;
    readonly tvTurns: TvTurns;
    readonly stopAndWaitOwnerStop: number;
    readonly stopAndWaitElsewhere: number;
    readonly replyS: number;
  }[];
}

export function replyNumbers(cell: ReplyCell): ReplyNumbers {
  const over = (scores: readonly ReplyScore[], ...kinds: readonly EpisodeKind[]): Tally =>
    addTallies(scores.flatMap(score => score.kinds.filter(each => kinds.includes(each.kind))).map(each => each.phrases));
  const tvOf = (scores: readonly ReplyScore[]): TvTurns =>
    sumTv(scores.flatMap(score => score.kinds.filter(each => each.kind === 'tv' || each.kind === 'both')).map(each => each.tvTurns));
  const stopAndWait: Record<string, number> = {};
  const stopWordTurns: Record<string, Of> = {};
  const byKind: Record<string, Tally> = {};
  for (const [kind, slot] of totalsOf(cell.scores).byKind) {
    stopAndWait[kind] = slot.stopAndWait;
    stopWordTurns[kind] = { count: slot.pageCuts, of: slot.stopTurns };
    byKind[kind] = slot.phrases;
  }
  return {
    calls: cell.scores.length,
    owner: counted(over(cell.scores, 'owner', 'both')),
    ownerRecorded: counted(over(cell.scores.filter(score => !isSynthetic(score)), 'owner', 'both')),
    ownerSynthetic: counted(over(cell.scores.filter(isSynthetic), 'owner', 'both')),
    other: counted(over(cell.scores, 'other')),
    tvPhrases: counted(over(cell.scores, 'tv-phrases')),
    tvTurns: tvOf(cell.scores),
    stopAndWait,
    stopWordTurns,
    byKind,
    perOwner: cell.scores.map(score => ({
      owner: score.owner,
      synthetic: isSynthetic(score),
      lockedAtS: score.lockedAtS,
      replies: score.kinds.reduce((sum, each) => sum + each.episodes, 0),
      ownerPhrases: counted(over([score], 'owner', 'both')),
      otherPhrases: counted(over([score], 'other')),
      tvTurns: tvOf([score]),
      stopAndWaitOwnerStop: score.kinds.filter(each => each.kind === 'owner-stop').reduce((sum, each) => sum + each.stopAndWait, 0),
      stopAndWaitElsewhere: score.kinds.filter(each => each.kind !== 'owner-stop').reduce((sum, each) => sum + each.stopAndWait, 0),
      replyS: Number(score.replyS.toFixed(0)),
    })),
  };
}

/** A call's audio, named so two runs can be compared: what was said and when (`script`), and the mixed track itself (`track`). */
export function audioOf(scenario: ReplyScenario): {
  readonly owner: string;
  readonly seed: number;
  readonly seconds: number;
  readonly replies: number;
  readonly script: string;
  readonly track: string;
} {
  const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  const script = JSON.stringify({
    segments: scenario.segments.map(segment => [
      segment.kind,
      segment.role,
      segment.speaker,
      segment.clipId,
      Math.round(segment.startS * 1000),
      Math.round(segment.endS * 1000),
      segment.text ?? '',
    ]),
    lines: scenario.lines,
  });
  return {
    owner: scenario.owner,
    seed: scenario.seed,
    seconds: Math.round(scenario.durationS),
    replies: scenario.episodes.length,
    script: sha(new TextEncoder().encode(script)),
    track: sha(new Uint8Array(scenario.track.buffer, scenario.track.byteOffset, scenario.track.byteLength)),
  };
}

// ---- the calls cell and the TV cell ------------------------------------------------------------------------------------------

export interface CallsNumbers {
  readonly calls: number;
  /** The owner's utterances of 1 s and more, after the lock learned: the gate's own number (< 2% dropped). */
  readonly ownerLong: Counted;
  /** The owner's utterances under 1 s, after the lock learned. */
  readonly ownerShort: Counted;
  /** The second person's utterances: `accepted` = sent as the owner's turn. */
  readonly other: Counted;
  readonly tvTurns: TvTurns;
  readonly asks: number;
  /** Calls whose lock never said `locked`. */
  readonly neverLocked: number;
  readonly perCall: readonly {
    readonly owner: string;
    readonly seconds: number;
    readonly lockedAtS: number | undefined;
    readonly ownerLong: Of;
    readonly ownerShort: Of;
    readonly other: Of;
    readonly asks: number;
    readonly errors: number;
  }[];
}

export function callsNumbers(cell: CallsCell): CallsNumbers {
  const sum = (pick: (score: CallScore) => Tally): Tally => addTallies(cell.scores.map(pick));
  const secondsOf = (label: string): number =>
    Math.round(cell.calls.find(call => call.label === label)?.scenario.durationS ?? 0);
  return {
    calls: cell.scores.length,
    ownerLong: counted(sum(score => score.ownerLong)),
    ownerShort: counted(sum(score => score.ownerShort)),
    other: counted(sum(score => score.other)),
    tvTurns: sumTv(cell.scores.map(score => score.tvTurns)),
    asks: cell.scores.reduce((total, score) => total + score.asks, 0),
    neverLocked: cell.scores.filter(score => score.lockedAtS === undefined).length,
    perCall: cell.scores.map(score => ({
      owner: score.owner,
      seconds: secondsOf(score.label),
      lockedAtS: score.lockedAtS,
      ownerLong: { count: wronglyDropped(score.ownerLong).count, of: wronglyDropped(score.ownerLong).of },
      ownerShort: { count: wronglyDropped(score.ownerShort).count, of: wronglyDropped(score.ownerShort).of },
      other: { count: wronglyAccepted(score.other).count, of: wronglyAccepted(score.other).of },
      asks: score.asks,
      errors: score.errors.length,
    })),
  };
}

export function tvNumbers(runs: readonly TvRun[], name: string): {
  readonly name: string;
  readonly runs: number;
  readonly tvTurns: TvTurns;
  /** The owner's utterances while the TV played: `dropped` = wrongly dropped by the lock. */
  readonly ownerOverTv: Counted;
  readonly perRun: readonly {
    readonly label: string;
    readonly owner: string;
    readonly music: boolean;
    readonly lockedAtS: number | undefined;
    readonly tvTurns: TvTurns;
    readonly ownerOverTv: Of;
    readonly tvWordsInSentTurns: number;
  }[];
} {
  return {
    name,
    runs: runs.length,
    tvTurns: sumTv(runs.map(run => run.score.tvTurns)),
    ownerOverTv: counted(addTallies(runs.map(run => run.ownerOverTv))),
    perRun: runs.map(run => ({
      label: run.label,
      owner: run.call.scenario.owner,
      music: run.music,
      lockedAtS: run.score.lockedAtS,
      tvTurns: run.score.tvTurns,
      ownerOverTv: { count: wronglyDropped(run.ownerOverTv).count, of: wronglyDropped(run.ownerOverTv).of },
      tvWordsInSentTurns: run.leaks.reduce((sum, leak) => sum + leak.tvWords, 0),
    })),
  };
}

// ---- the check of this file, when it is run alone ----------------------------------------------------------------------------

if (import.meta.main) {
  const problem: string[] = [];
  const same = (name: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) !== JSON.stringify(want)) problem.push(`${name}: got ${JSON.stringify(got)}, wrote ${JSON.stringify(want)}`);
  };
  const tallyOf = (fate: 'sent' | 'dropped-unsure' | 'no-turn'): Tally => ({
    n: 3,
    sent: fate === 'sent' ? 3 : 0,
    droppedOther: 0,
    droppedUnsure: fate === 'dropped-unsure' ? 3 : 0,
    notSent: 0,
    noTurn: fate === 'no-turn' ? 3 : 0,
  });
  const kind = (
    name: EpisodeKind,
    phrases: Tally,
    tvTurns: TvTurns = emptyTv(),
  ): ReplyScore['kinds'][number] => ({
    kind: name,
    episodes: 1,
    phrases,
    notOver: 0,
    tvTurns,
    stopAndWait: name === 'owner-stop' ? 1 : 0,
    stopWordTurns: { n: 0, pageCuts: 0 },
    fates: [],
  });
  const score = (owner: string): ReplyScore => ({
    label: `reply-${owner}`,
    owner,
    lockedAtS: 4,
    replyRuns: 6,
    replyS: 100,
    errors: [],
    asks: 0,
    kinds: [
      kind('owner', tallyOf('dropped-unsure')),
      kind('other', tallyOf('sent')),
      kind('tv', tallyOf('no-turn'), { n: 4, sent: 1, mixedSent: 0, dropped: 3, notSent: 0 }),
      kind('both', tallyOf('sent'), { n: 2, sent: 0, mixedSent: 1, dropped: 1, notSent: 0 }),
      kind('owner-stop', tallyOf('sent')),
    ],
  });
  const reply = {
    calls: [],
    scenarios: [],
    scores: [score('a'), score('kokoro1')],
    banks: new Map(),
    bankExamples: new Map(),
  } as unknown as ReplyCell;
  const numbers = replyNumbers(reply);
  same('owner over the reply', numbers.owner, {
    n: 12,
    sent: 6,
    droppedOther: 0,
    droppedUnsure: 6,
    notSent: 0,
    noTurn: 0,
    dropped: { count: 6, of: 12 },
    accepted: { count: 6, of: 12 },
  });
  same('owner, recorded only', numbers.ownerRecorded.dropped, { count: 3, of: 6 });
  same('owner, synthetic only', numbers.ownerSynthetic.dropped, { count: 3, of: 6 });
  same('other accepted', numbers.other.accepted, { count: 6, of: 6 });
  same('TV turns', numbers.tvTurns, { n: 12, sent: 2, mixedSent: 2, dropped: 8, notSent: 0 });
  same('stop-and-wait', numbers.stopAndWait, { owner: 0, other: 0, tv: 0, both: 0, 'owner-stop': 2 });
  same('per owner, one row', [numbers.perOwner.length, numbers.perOwner[0]?.stopAndWaitOwnerStop, numbers.perOwner[1]?.synthetic], [2, 1, true]);

  const segment = (kind: 'owner' | 'other', startS: number, endS: number) => ({
    kind,
    role: 'long' as const,
    speaker: kind,
    clipId: `${kind}-${String(startS)}`,
    startS,
    endS,
  });
  const call = (label: string): CallResult => ({
    label,
    scenario: {
      name: label,
      seed: 1,
      owner: 'owner',
      track: new Float32Array(16_000 * 12),
      segments: [segment('owner', 1, 3), segment('other', 4, 6), segment('owner', 7, 9)],
      durationS: 12,
    },
    startAt: 0,
    turns: [
      { turn: 0, beganUnit: 25, outcome: 'sent', code: undefined, sendId: 's-0' },
      { turn: 1, beganUnit: 100, outcome: 'dropped', code: 'other_speaker', outcomeUnit: 160 },
      { turn: 2, beganUnit: 175, outcome: 'dropped', code: 'speaker_unsure', outcomeUnit: 240 },
    ],
    sent: [{ at: 3100, message: 'yes', sendId: 's-0' }],
    lockTimeline: [{ unit: 10, lock: 'locked', at: 400 }],
    asks: [],
    errors: [],
    snapshots: 3,
    recent: [],
    judged: {},
  });
  // The lock said `locked` at 0.4 s here, so all three utterances are scored: the owner's two (one sent, one dropped `unsure`) and the other's (dropped).
  const calls = { calls: [call('calls-a')], scores: [scoreCall(call('calls-a'))] } as unknown as CallsCell;
  const callNumbers = callsNumbers(calls);
  same('calls: the owner long after the lock', callNumbers.ownerLong, {
    n: 2,
    sent: 1,
    droppedOther: 0,
    droppedUnsure: 1,
    notSent: 0,
    noTurn: 0,
    dropped: { count: 1, of: 2 },
    accepted: { count: 1, of: 2 },
  });
  same('calls: the owner short after the lock', callNumbers.ownerShort, {
    n: 0,
    sent: 0,
    droppedOther: 0,
    droppedUnsure: 0,
    notSent: 0,
    noTurn: 0,
    dropped: { count: 0, of: 0 },
    accepted: { count: 0, of: 0 },
  });
  same('calls: the other voice', callNumbers.other, {
    n: 1,
    sent: 0,
    droppedOther: 1,
    droppedUnsure: 0,
    notSent: 0,
    noTurn: 0,
    dropped: { count: 1, of: 1 },
    accepted: { count: 0, of: 1 },
  });
  same('calls: per call', callNumbers.perCall, [
    {
      owner: 'owner',
      seconds: 12,
      lockedAtS: 0.4,
      ownerLong: { count: 1, of: 2 },
      ownerShort: { count: 0, of: 0 },
      other: { count: 0, of: 1 },
      asks: 0,
      errors: 0,
    },
  ]);
  const scenarioOf = (startS: number): ReplyScenario => ({
    name: 'made-up#1',
    seed: 1,
    owner: 'made-up',
    track: Float32Array.from([0, 0.5, -0.5, 0.25]),
    segments: [
      { kind: 'owner', role: 'short', speaker: 'made-up', clipId: 'a@0', startS, endS: startS + 1, episode: 'owner@9', text: 'yes' },
    ],
    durationS: 30,
    episodes: [{ kind: 'owner', fromS: 9, replyAtS: 10.4, toS: 36 }],
    lines: [{ atS: 9, id: 0, text: 'Welcome!' }],
  });
  same('audio: the same twice', audioOf(scenarioOf(10.4)), audioOf(scenarioOf(10.4)));
  if (audioOf(scenarioOf(10.4)).script === audioOf(scenarioOf(10.401)).script) problem.push('audio: a phrase 1 ms later gives the same script');
  if (audioOf(scenarioOf(10.4)).track.length !== 16) problem.push('audio: the track fingerprint is not 16 signs');
  const bars = checkBars(
    'made-up',
    { began: true, level: 'loose', rowR: true, meScore: 0.36, otherScore: 0.26, loneScore: 0.3, shortStrongScore: 0.4, stageTwoMidScore: 0.35, stageTwoLongScore: 0.42, bareStopScore: 0.4 },
    judged({ ...({} as SpeakerThresholds), meScore: 0.4, otherScore: 0.3, loneScore: 0.33, shortStrongScore: 0.45, stageTwoMidScore: 0.4, stageTwoLongScore: 0.47, bareStopScore: 0.4 }),
  );
  same('bars: six differ from normal, the stop bar does not', bars.problems.length, 6);
  same('bars: said', bars.line, 'made-up: the lock began with speakerLevel loose, FY_SPEAKER_ROW_R 1: meScore 0.36, otherScore 0.26, loneScore 0.3, shortStrongScore 0.4, stageTwoMidScore 0.35, stageTwoLongScore 0.42, bareStopScore 0.4');
  console.log(
    `[rowr] selfcheck ${problem.length === 0 ? 'ok' : 'WRONG'}: ${JSON.stringify({ owner: numbers.owner.dropped, other: numbers.other.accepted, tvTurns: numbers.tvTurns, stopAndWait: numbers.stopAndWait })}`,
  );
  for (const line of problem) console.log(`[rowr] ${line}`);
  process.exit(problem.length === 0 ? 0 : 1);
}
