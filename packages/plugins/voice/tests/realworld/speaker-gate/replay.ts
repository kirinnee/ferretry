/**
 * THE REPLAY TIER: the product's own matcher (`SpeakerLock`, `readTurn`) and its own window embedding (`WindowEmbedder`, the 1.5 s windows the stream
 * cuts) run over a scenario's turns WITHOUT speech-to-text or real time, so the matcher's constants (`daemon/lib/speaker/thresholds.ts`)
 * can be swept in seconds. A "turn" here is one scenario segment with the stream's 0.3 s margin each side (the real stream also merges
 * utterances less than its turn-end pause apart, so a TV run is a little kinder here than it is live: the live cells are the check).
 * Embeddings are made once; each candidate set of thresholds is then a replay of the same vectors.
 */
import { SpeakerLock } from '../../../daemon/lib/speaker/lock.ts';
import { type ScoredWindow, readTurn, resolved } from '../../../daemon/lib/speaker/reading.ts';
import { SPEAKER_THRESHOLDS, type SpeakerThresholds } from '../../../daemon/lib/speaker/thresholds.ts';
import { type EmbeddedWindow, WindowEmbedder } from '../../../daemon/lib/speaker/window-embedder.ts';
import type { SpeakerEmbedder } from '../../../contract/speaker.ts';
import { RATE } from './mix.ts';
import type { Kind, Scenario } from './scenario.ts';

/** The stream keeps this much audio each side of the voice (`speaker-gate.ts` `MARGIN_SECONDS` = 0.6 total). */
const MARGIN_S = 0.3;
/** The stream's `seconds` of a turn is what it embedded less the margins (`MARGIN_SECONDS` in `daemon/lib/stream/speaker-gate.ts`). */
const MARGIN_TOTAL_S = 0.6;
const CHUNK = 640;

export interface ReplayTurn {
  /** The voice that speaks most inside the turn. */
  readonly kind: Kind;
  /** More than one voice speaks inside it (the owner over a TV). */
  readonly mixed: boolean;
  readonly short: boolean;
  /** The turn's windows, embedded, in order. */
  readonly windows: readonly EmbeddedWindow[];
  /** Seconds of audio in the turn (speech and margins). */
  readonly seconds: number;
  /** The speaker (LibriSpeech id) of the longest utterance in the turn. */
  readonly speaker: string;
  /** The turn's audio (speech and margins): what a second stage embeds again. */
  readonly audio: Float32Array;
  readonly atMs: number;
  readonly enrol: boolean;
}

/** Utterances less than this far apart are one turn: the stream's end-of-turn pause (Quick, 0.5 s). */
const PAUSE_S = 0.5;
/** A voice that speaks at least this long inside a turn is "in" it. */
const IN_S = 0.4;

interface Group {
  from: number;
  to: number;
  kinds: Record<Kind, number>;
  enrol: boolean;
  /** The speaker (LibriSpeech id) of the longest utterance in the turn. */
  speaker: string;
  longest: number;
}

/** Segments grouped into the turns the stream would cut: neighbours less than the end-of-turn pause apart are one turn. */
function groupTurns(scenario: Scenario): Group[] {
  const groups: Group[] = [];
  for (const segment of scenario.segments) {
    const last = groups.at(-1);
    if (last !== undefined && segment.startS - last.to < PAUSE_S) {
      last.to = Math.max(last.to, segment.endS);
      last.kinds[segment.kind] += segment.endS - segment.startS;
      last.enrol ||= segment.role === 'enrol';
      if (segment.endS - segment.startS > last.longest) {
        last.longest = segment.endS - segment.startS;
        last.speaker = segment.speaker;
      }
    } else
      groups.push({
        from: segment.startS,
        to: segment.endS,
        kinds: { owner: 0, other: 0, tv: 0, [segment.kind]: segment.endS - segment.startS },
        enrol: segment.role === 'enrol',
        speaker: segment.speaker,
        longest: segment.endS - segment.startS,
      });
  }
  return groups;
}

/** The embeddings of every turn of a scenario, in order (utterances close together are one turn, as live). */
export async function embedTurns(scenario: Scenario, embedder: SpeakerEmbedder): Promise<ReplayTurn[]> {
  const turns: ReplayTurn[] = [];
  for (const group of groupTurns(scenario)) {
    const from = Math.max(0, Math.round((group.from - MARGIN_S) * RATE));
    const to = Math.min(scenario.track.length, Math.round((group.to + MARGIN_S) * RATE));
    const audio = scenario.track.subarray(from, to);
    const windows: EmbeddedWindow[] = [];
    const turn = new WindowEmbedder(
      samples => embedder.embed(samples),
      window => windows.push(window),
    );
    // The stream hands audio over as it is heard; the last piece comes with `finish`.
    // One second of audio at a time, with a moment for the embedder in between (the stream hears audio in real time, so no window ever
    // piles up; a turn handed over all at once would be cut as one 100 s window).
    for (let at = 0; at + CHUNK < audio.length - CHUNK; at += CHUNK) {
      turn.push(audio.subarray(at, at + CHUNK));
      if ((at / CHUNK) % 25 === 24) await Bun.sleep(30);
    }
    const rest = audio.subarray(Math.floor((audio.length - CHUNK) / CHUNK) * CHUNK);
    await turn.finish(rest);
    if (windows.length === 0) continue;
    const present = (['owner', 'other', 'tv'] as const).filter(kind => group.kinds[kind] >= IN_S);
    const dominant = (['owner', 'other', 'tv'] as const).reduce(
      (best, kind) => (group.kinds[kind] > group.kinds[best] ? kind : best),
      'owner' as Kind,
    );
    turns.push({
      kind: dominant,
      mixed: present.length > 1,
      short: group.to - group.from < 1,
      windows,
      seconds: turn.seconds,
      atMs: group.to * 1000,
      enrol: group.enrol,
      speaker: group.speaker,
      audio,
    });
  }
  return turns;
}

interface ReplayOutcome {
  readonly owner: { long: Counts; short: Counts };
  readonly other: Counts;
  readonly tv: Counts;
  readonly asks: number;
}

interface Counts {
  /** Turns the lock saw after it had learned the voice. */
  readonly n: number;
  /** Of those, the ones it let through (`me`). */
  readonly accepted: number;
}

const zero = (): Counts => ({ n: 0, accepted: 0 });

/** One scenario's turns through a fresh lock with `thresholds`. */
function replay(turns: readonly ReplayTurn[], thresholds: SpeakerThresholds = SPEAKER_THRESHOLDS): ReplayOutcome {
  const lock = new SpeakerLock(thresholds);
  const out = { ownerLong: zero(), ownerShort: zero(), other: zero(), tv: zero() };
  let asks = 0;
  for (const turn of turns) {
    const learned = lock.state === 'locked';
    // The stream's own order: each window is observed (and may be learned from or remembered), then the turn is read and judged.
    const scored: ScoredWindow[] = [];
    let best = -1;
    for (const window of turn.windows) {
      const seen = lock.observe({
        embedding: window.embedding,
        seconds: window.seconds,
        atMs: turn.atMs - turn.seconds * 1000 + window.endMs,
      });
      scored.push({ startMs: window.startMs, endMs: window.endMs, score: seen.score, label: seen.label });
      best = Math.max(best, seen.score);
    }
    const reading = readTurn(scored, turn.seconds * 1000, undefined, thresholds);
    const judgement = lock.judge({
      hasMe: reading.hasMe,
      best,
      seconds: Math.max(0, turn.seconds - MARGIN_TOTAL_S),
      atMs: turn.atMs,
      overReply: false,
      words: '',
    });
    if (judgement.asked !== undefined) asks += 1;
    if (!learned) continue;
    const bucket =
      turn.kind === 'owner'
        ? turn.short
          ? out.ownerShort
          : out.ownerLong
        : turn.kind === 'other'
          ? out.other
          : out.tv;
    const next = { n: bucket.n + 1, accepted: bucket.accepted + (judgement.verdict === 'me' ? 1 : 0) };
    if (turn.kind === 'owner') {
      if (turn.short) out.ownerShort = next;
      else out.ownerLong = next;
    } else if (turn.kind === 'other') out.other = next;
    else out.tv = next;
  }
  return { owner: { long: out.ownerLong, short: out.ownerShort }, other: out.other, tv: out.tv, asks };
}

export interface Candidate {
  readonly name: string;
  readonly thresholds: SpeakerThresholds;
}

/** The grid the sweep tries: the accept bar, the strong-short bar and how much of the opening is learned. */
function candidates(): Candidate[] {
  const out: Candidate[] = [];
  // The adaptation rule shipped is "from me windows >= updateScore in a clean turn, the enrolment staying >= enrolShareMin of the print".
  const adaptations = [
    { name: 'adapts (clean turns, >= 0.55, enrolment >= 50%)', change: {} },
    { name: 'never adapts', change: { updateScore: 2 } },
    { name: 'adapts freely (>= 0.40, enrolment >= 10%)', change: { updateScore: 0.4, enrolShareMin: 0.1 } },
  ] as const;
  for (const adaptation of adaptations)
    for (const [otherScore, meScore] of [
      [0.3, 0.4],
      [0.28, 0.38],
      [0.32, 0.42],
      [0.3, 0.45],
      [0.33, 0.45],
    ] as const)
      for (const shortStrongScore of [0.45, 0.55])
        out.push({
          name: `other < ${otherScore.toFixed(2)}, me >= ${meScore.toFixed(2)}, short-strong ${shortStrongScore.toFixed(2)}, ${adaptation.name}`,
          thresholds: { ...SPEAKER_THRESHOLDS, otherScore, meScore, shortStrongScore, ...adaptation.change },
        });
  return out;
}

export interface SweepRow {
  readonly name: string;
  readonly ownerLongDropped: number;
  readonly ownerLongN: number;
  readonly ownerShortDropped: number;
  readonly ownerShortN: number;
  readonly otherAccepted: number;
  readonly otherN: number;
  readonly tvAccepted: number;
  readonly tvN: number;
  readonly asks: number;
  readonly calls: number;
}

/** Every candidate over every call's turns, pooled. */
export function sweep(
  calls: readonly (readonly ReplayTurn[])[],
  grid: readonly Candidate[] = candidates(),
): SweepRow[] {
  return grid.map(candidate => {
    const outcomes = calls.map(turns => replay(turns, candidate.thresholds));
    const sum = (pick: (outcome: ReplayOutcome) => Counts): Counts =>
      outcomes.reduce(
        (total, outcome) => ({ n: total.n + pick(outcome).n, accepted: total.accepted + pick(outcome).accepted }),
        zero(),
      );
    const long = sum(outcome => outcome.owner.long);
    const short = sum(outcome => outcome.owner.short);
    const other = sum(outcome => outcome.other);
    const tv = sum(outcome => outcome.tv);
    return {
      name: candidate.name,
      ownerLongDropped: long.n - long.accepted,
      ownerLongN: long.n,
      ownerShortDropped: short.n - short.accepted,
      ownerShortN: short.n,
      otherAccepted: other.accepted,
      otherN: other.n,
      tvAccepted: tv.accepted,
      tvN: tv.n,
      asks: outcomes.reduce((total, outcome) => total + outcome.asks, 0),
      calls: calls.length,
    };
  });
}

const share = (count: number, of: number): string =>
  of === 0 ? 'n/a' : `${((count / of) * 100).toFixed(1)}% (${String(count)}/${String(of)})`;

export function renderSweep(rows: readonly SweepRow[]): string {
  const lines = [
    '| Thresholds | owner >= 1 s dropped | owner < 1 s dropped | other voice accepted | TV accepted | asks / call |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of rows)
    lines.push(
      `| ${row.name} | ${share(row.ownerLongDropped, row.ownerLongN)} | ${share(row.ownerShortDropped, row.ownerShortN)} | ${share(row.otherAccepted, row.otherN)} | ${share(row.tvAccepted, row.tvN)} | ${(row.asks / Math.max(1, row.calls)).toFixed(2)} |`,
    );
  return lines.join('\n');
}

// ---- explaining the verdicts -----------------------------------------------------------------------------------------------

type Reason =
  | 'learning (first seconds of the call)'
  | 'short-turn rule (strong score or the 8 s grace)'
  | 'a window at or above the me bar'
  | 'an unsure window took a me neighbour'
  | 'no window above the bars: dropped'
  | 'dropped as other';

export interface Explained {
  readonly kind: Kind;
  readonly speaker: string;
  readonly mixed: boolean;
  readonly seconds: number;
  readonly lockBefore: 'learning' | 'locked';
  readonly scores: readonly number[];
  readonly verdict: 'me' | 'other' | 'unsure';
  readonly reason: Reason;
}

/** One call's turns through a fresh lock, with every window's score and the reason for each verdict. */
export function explain(turns: readonly ReplayTurn[], thresholds: SpeakerThresholds = SPEAKER_THRESHOLDS): Explained[] {
  const lock = new SpeakerLock(thresholds);
  const out: Explained[] = [];
  for (const turn of turns) {
    const lockBefore = lock.state;
    const scored: ScoredWindow[] = [];
    let best = -1;
    for (const window of turn.windows) {
      const seen = lock.observe({
        embedding: window.embedding,
        seconds: window.seconds,
        atMs: turn.atMs - turn.seconds * 1000 + window.endMs,
      });
      scored.push({ startMs: window.startMs, endMs: window.endMs, score: seen.score, label: seen.label });
      best = Math.max(best, seen.score);
    }
    const reading = readTurn(scored, turn.seconds * 1000, undefined, thresholds);
    const seconds = Math.max(0, turn.seconds - MARGIN_TOTAL_S);
    const judgement = lock.judge({ hasMe: reading.hasMe, best, seconds, atMs: turn.atMs, overReply: false, words: '' });
    const labels = scored.map(window => window.label);
    const resolvedLabels = resolved(scored, thresholds);
    const reason: Reason =
      judgement.verdict !== 'me'
        ? judgement.verdict === 'other'
          ? 'dropped as other'
          : 'no window above the bars: dropped'
        : lockBefore === 'learning'
          ? 'learning (first seconds of the call)'
          : seconds < thresholds.longSeconds
            ? 'short-turn rule (strong score or the 8 s grace)'
            : labels.includes('me')
              ? 'a window at or above the me bar'
              : resolvedLabels.includes('me')
                ? 'an unsure window took a me neighbour'
                : 'a window at or above the me bar';
    out.push({
      kind: turn.kind,
      speaker: turn.speaker,
      mixed: turn.mixed,
      seconds,
      lockBefore,
      scores: scored.map(window => window.score),
      verdict: judgement.verdict,
      reason,
    });
  }
  return out;
}

/** The turns that went the wrong way (an other voice let in, the owner dropped), with why and every window's score. */
export function renderWrong(label: string, owner: string, rows: readonly Explained[]): string {
  const wrong = rows.filter(
    row =>
      (row.kind === 'other' && row.verdict === 'me') ||
      (row.kind === 'owner' && row.verdict !== 'me' && row.lockBefore === 'locked'),
  );
  if (wrong.length === 0) return `${label} (owner ${owner}): no turn went the wrong way.`;
  return [
    `${label} (owner ${owner}):`,
    '',
    '| Who | voice | seconds | lock before | verdict | why | window scores |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...wrong.map(
      row =>
        `| ${row.kind}${row.mixed ? ' (mixed)' : ''} | ${row.speaker} | ${row.seconds.toFixed(1)} | ${row.lockBefore} | ${row.verdict} | ${row.reason} | ${row.scores.map(score => score.toFixed(2)).join(' ')} |`,
    ),
  ].join('\n');
}

// ---- a second stage: the turn's own caller windows, embedded together ---------------------------------------------------------

export interface Stage2Row {
  readonly kind: Kind;
  readonly mixed: boolean;
  readonly short: boolean;
  /** The lock had learned the voice before this turn (turns while it was learning are nobody's to judge). */
  readonly lockedBefore: boolean;
  /** The first stage let the turn through and the lock was locked. */
  readonly passedFirst: boolean;
  /** Seconds of the turn that were the caller's windows. */
  readonly meSeconds: number;
  /** The cosine of the caller (`me`) windows' audio, embedded as ONE stretch, to the enrolment print; undefined when under 1.5 s or not applicable. */
  readonly cos: number | undefined;
  /** The same over every window that is not `other` (`me` and `unsure`), and the seconds of it. */
  readonly nonOtherSeconds: number;
  readonly nonOtherCos: number | undefined;
}

/** The union length (seconds) and audio of the windows labelled `me` in a turn. */
function meAudio(turn: ReplayTurn, keep: (index: number) => boolean): Float32Array {
  const parts: Float32Array[] = [];
  let reached = 0;
  turn.windows.forEach((window, index) => {
    if (!keep(index)) return;
    const from = Math.max(reached, Math.round((window.startMs / 1000) * RATE));
    const to = Math.min(turn.audio.length, Math.round((window.endMs / 1000) * RATE));
    if (to > from) parts.push(turn.audio.subarray(from, to));
    reached = Math.max(reached, to);
  });
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Every turn through the first stage (the product lock), and for those it let through, the second stage's cosine. */
export async function stage2Rows(
  turns: readonly ReplayTurn[],
  embedder: SpeakerEmbedder,
  thresholds: SpeakerThresholds = SPEAKER_THRESHOLDS,
): Promise<Stage2Row[]> {
  const lock = new SpeakerLock(thresholds);
  const rows: Stage2Row[] = [];
  for (const turn of turns) {
    const lockBefore = lock.state;
    const scored: ScoredWindow[] = [];
    let best = -1;
    for (const window of turn.windows) {
      const seen = lock.observe({
        embedding: window.embedding,
        seconds: window.seconds,
        atMs: turn.atMs - turn.seconds * 1000 + window.endMs,
      });
      scored.push({ startMs: window.startMs, endMs: window.endMs, score: seen.score, label: seen.label });
      best = Math.max(best, seen.score);
    }
    const reading = readTurn(scored, turn.seconds * 1000, undefined, thresholds);
    const seconds = Math.max(0, turn.seconds - MARGIN_TOTAL_S);
    const judgement = lock.judge({ hasMe: reading.hasMe, best, seconds, atMs: turn.atMs, overReply: false, words: '' });
    const passedFirst = judgement.verdict === 'me' && lockBefore === 'locked';
    let cos: number | undefined;
    let nonOtherCos: number | undefined;
    let meSeconds = 0;
    let nonOtherSeconds = 0;
    if (passedFirst && seconds >= thresholds.longSeconds) {
      const resolvedLabels = resolved(scored, thresholds);
      const print = (lock as unknown as { voiceprints: { unit: Float32Array }[] }).voiceprints[0]?.unit;
      const against = async (audio: Float32Array): Promise<number | undefined> => {
        if (audio.length / RATE < 1.5 || print === undefined) return undefined;
        const vector = await embedder.embed(audio.subarray(0, 30 * RATE));
        return vector.reduce((sum, value, index) => sum + value * (print[index] ?? 0), 0);
      };
      const me = meAudio(turn, index => resolvedLabels[index] === 'me');
      const nonOther = meAudio(turn, index => scored[index]?.label !== 'other');
      meSeconds = me.length / RATE;
      nonOtherSeconds = nonOther.length / RATE;
      cos = await against(me);
      nonOtherCos = await against(nonOther);
    }
    rows.push({
      kind: turn.kind,
      mixed: turn.mixed,
      short: turn.short,
      lockedBefore: lockBefore === 'locked',
      passedFirst,
      meSeconds,
      cos,
      nonOtherSeconds,
      nonOtherCos,
    });
  }
  return rows;
}

export interface Stage2Counts {
  readonly bar: string;
  readonly ownerDropped: number;
  readonly ownerN: number;
  readonly otherAccepted: number;
  readonly otherN: number;
  readonly tvAccepted: number;
  readonly tvN: number;
}

/** The bar a caller stretch must reach: `longBar` from 3 s, 0.40 from 1.5 s, nothing below (the short-turn rule decides those). */
const barFor = (meSeconds: number, longBar: number): number | undefined =>
  meSeconds >= 3 ? longBar : meSeconds >= 1.5 ? 0.4 : undefined;

/** What each choice of long-stretch bar does to the calls' turns (`undefined`: no second stage). Only turns after learning count. */
export function stage2Counts(
  calls: readonly (readonly Stage2Row[])[],
  longBar: number | undefined,
  audio: 'me' | 'non-other' = 'me',
): Stage2Counts {
  let out = { ownerDropped: 0, ownerN: 0, otherAccepted: 0, otherN: 0, tvAccepted: 0, tvN: 0 };
  for (const rows of calls)
    for (const row of rows.filter(each => each.lockedBefore)) {
      const cos = audio === 'me' ? row.cos : row.nonOtherCos;
      const seconds = audio === 'me' ? row.meSeconds : row.nonOtherSeconds;
      const bar = longBar === undefined || cos === undefined ? undefined : barFor(seconds, longBar);
      const accepted = row.passedFirst && (bar === undefined || (cos as number) >= bar);
      if (row.kind === 'owner' && !row.mixed && !row.short)
        out = { ...out, ownerN: out.ownerN + 1, ownerDropped: out.ownerDropped + (accepted ? 0 : 1) };
      else if (row.kind === 'other')
        out = { ...out, otherN: out.otherN + 1, otherAccepted: out.otherAccepted + (accepted ? 1 : 0) };
      else if (row.kind === 'tv') out = { ...out, tvN: out.tvN + 1, tvAccepted: out.tvAccepted + (accepted ? 1 : 0) };
    }
  return {
    bar:
      longBar === undefined
        ? 'no second stage'
        : `stage 2 on ${audio === 'me' ? 'me windows only' : 'me + unsure windows'}: >= 3 s ${longBar.toFixed(2)}, 1.5-3 s 0.40`,
    ...out,
  };
}

export function renderStage2(rows: readonly Stage2Counts[]): string {
  const share = (count: number, of: number): string =>
    of === 0 ? 'n/a' : `${((count / of) * 100).toFixed(1)}% (${String(count)}/${String(of)})`;
  return [
    '| Second stage | owner turns >= 1 s dropped | other voice accepted | TV-only turns accepted |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      row =>
        `| ${row.bar} | ${share(row.ownerDropped, row.ownerN)} | ${share(row.otherAccepted, row.otherN)} | ${share(row.tvAccepted, row.tvN)} |`,
    ),
  ].join('\n');
}
