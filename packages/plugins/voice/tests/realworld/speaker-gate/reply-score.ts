/**
 * Scores the reply cell: what the machine did with every phrase and TV turn that reached the microphone while its reply played.
 * "Over the reply" is read from the sound that really went down (`CallResult.replyRuns`), not from the script, because the reply starts
 * when the voice is ready: a phrase counts as over it when at least half of the phrase falls inside a run.
 */
import { formatCutOnlyTurn } from '@ferretry/plugin-conversation/contract';
import { hasStopWord } from '../../../contract/backchannel.ts';
import type { CallResult } from './call-run.ts';
import type { EpisodeKind, ReplyScenario } from './reply-scenario.ts';
import {
  type SegmentFate,
  type Tally,
  UNITS_PER_S,
  addTallies,
  coverage,
  fateOf,
  spanOf,
  tally,
  wronglyAccepted,
  wronglyDropped,
} from './score.ts';

/** The sentence a stop and wait carries (the cut-only turn without its cut note). */
const WAIT = formatCutOnlyTurn('').trim();

const SHARE_MIN_S = 0.4;

interface KindScore {
  readonly kind: EpisodeKind;
  readonly episodes: number;
  /** The phrases of the voice that this kind is about, over the reply and after the lock learned the voice. */
  readonly phrases: Tally;
  /** Phrases that were not over the reply (it had not begun, or a stop had cut it, or it was over): not in `phrases`. */
  readonly notOver: number;
  /** Turns that carried TV speech (continuous episodes): how each ended. */
  readonly tvTurns: {
    readonly n: number;
    readonly sent: number;
    readonly mixedSent: number;
    readonly dropped: number;
    readonly notSent: number;
  };
  /** Messages that carried the stop-and-wait instruction, sent during these episodes. */
  readonly stopAndWait: number;
  /** Turns whose live words held a stop word, and how many of them the page would have cut the reply for (the verdict it read was not `other`). */
  readonly stopWordTurns: { readonly n: number; readonly pageCuts: number };
  readonly fates: readonly {
    readonly text: string;
    readonly over: boolean;
    readonly fate: SegmentFate['fate'];
    readonly code: string | undefined;
  }[];
}

export interface ReplyScore {
  readonly label: string;
  readonly owner: string;
  readonly lockedAtS: number | undefined;
  readonly replyRuns: number;
  /** Seconds of reply sound that went down against seconds scripted (a voice that was slow shows here). */
  readonly replyS: number;
  readonly kinds: readonly KindScore[];
  readonly errors: readonly string[];
  /** Every ask the machine raised during the call. */
  readonly asks: number;
}

const overlapS = (from: number, to: number, runs: readonly { fromS: number; toS: number }[]): number =>
  runs.reduce((sum, run) => sum + Math.max(0, Math.min(to, run.toS) - Math.max(from, run.fromS)), 0);

/** Pieces of sound less than this apart are one reply: the machine speaks sentence by sentence, with a breath between. */
const RUN_JOIN_S = 1.5;

/** The runs of sound as the person hears the reply: the phone's playing runs, joined across the machine's own pauses. */
function joinRuns(runs: readonly { fromS: number; toS: number }[]): { fromS: number; toS: number }[] {
  const out: { fromS: number; toS: number }[] = [];
  for (const run of runs) {
    const last = out.at(-1);
    if (last !== undefined && run.fromS - last.toS <= RUN_JOIN_S) last.toS = Math.max(last.toS, run.toS);
    else out.push({ ...run });
  }
  return out;
}

export function scoreReply(call: CallResult, scenario: ReplyScenario): ReplyScore {
  const runs = joinRuns(call.replyRuns ?? []);
  const lockedUnit = call.lockTimeline.find(entry => entry.lock === 'locked')?.unit ?? Number.POSITIVE_INFINITY;
  const kinds = [...new Set(scenario.episodes.map(episode => episode.kind))];
  const scored = kinds.map((kind): KindScore => {
    const windows = scenario.episodes.filter(episode => episode.kind === kind);
    const inWindow = (seconds: number): boolean => windows.some(w => seconds >= w.fromS && seconds < w.toS);
    const mine = scenario.segments.filter(
      segment =>
        segment.role === 'short' && windows.some(w => segment.episode === `${w.kind}@${String(Math.round(w.fromS))}`),
    );
    const fates = mine.map(segment => {
      const lengthS = segment.endS - segment.startS;
      const over = overlapS(segment.startS, segment.endS, runs) >= lengthS / 2;
      return { segment, over, fate: fateOf(call, segment) };
    });
    const counted = fates.filter(item => item.over && Math.floor(item.segment.startS * UNITS_PER_S) >= lockedUnit);
    // TV turns, in these episodes only.
    let n = 0;
    let sent = 0;
    let mixedSent = 0;
    let dropped = 0;
    let notSent = 0;
    let stopTurns = 0;
    let pageCuts = 0;
    for (const turn of call.turns) {
      const span = spanOf(call, turn);
      if (span === undefined || turn.outcome === undefined || !inWindow(span[0] / UNITS_PER_S)) continue;
      const words = turn.wordLog?.at(-1)?.text ?? turn.words ?? '';
      if (hasStopWord(words)) {
        stopTurns += 1;
        if (turn.earlyVerdict !== 'other') pageCuts += 1;
      }
      const cover = coverage(call.scenario.segments, span[0], span[1]);
      if (cover.tv < SHARE_MIN_S) continue;
      n += 1;
      const tvOnly = cover.owner < SHARE_MIN_S && cover.other < SHARE_MIN_S;
      if (turn.outcome === 'sent') {
        if (tvOnly) sent += 1;
        else mixedSent += 1;
      } else if (turn.code === 'other_speaker' || turn.code === 'speaker_unsure') dropped += 1;
      else notSent += 1;
    }
    const stopAndWait = call.sent.filter(item => {
      const seconds = (item.at - call.startAt) / 1000;
      // THROWAWAY (row R): our product names a send `<stream>-stop-<turn>` (the test branch knew `<stream>:stop:<turn>`); the sentence is the same.
      return inWindow(seconds) && (item.message.includes(WAIT) || /[-:]stop[-:]/u.test(item.sendId));
    }).length;
    return {
      kind,
      episodes: windows.length,
      phrases: tally(counted.map(item => item.fate)),
      notOver: fates.length - counted.length,
      tvTurns: { n, sent, mixedSent, dropped, notSent },
      stopAndWait,
      stopWordTurns: { n: stopTurns, pageCuts },
      fates: fates.map(item => ({
        text: item.segment.text ?? '',
        over: item.over,
        fate: item.fate.fate,
        code: item.fate.code,
      })),
    };
  });
  return {
    label: call.label,
    owner: scenario.owner,
    lockedAtS: Number.isFinite(lockedUnit) ? lockedUnit / UNITS_PER_S : undefined,
    replyRuns: runs.length,
    replyS: (call.replyRuns ?? []).reduce((sum, run) => sum + (run.toS - run.fromS), 0),
    kinds: scored,
    errors: call.errors,
    asks: call.asks.length,
  };
}

/** The numbers the gate quotes, over all calls. */
export interface ReplyTotals {
  /** The owner's phrases over the reply (kinds `owner` and `both`) wrongly dropped by the lock. */
  readonly ownerDropped: ReturnType<typeof wronglyDropped>;
  /** The second person's phrases over the reply (kind `other`) sent as the owner's turn. */
  readonly otherAccepted: ReturnType<typeof wronglyAccepted>;
  /** The TV's phrases over the reply (kind `tv-phrases`) sent. */
  readonly tvPhrasesAccepted: ReturnType<typeof wronglyAccepted>;
  /** TV-only turns SENT in the continuous episodes (`tv`, `both`): the failure. */
  readonly tvTurnsSent: number;
  readonly tvTurnsMixedSent: number;
  readonly tvTurns: number;
  readonly byKind: ReadonlyMap<
    EpisodeKind,
    { stopAndWait: number; episodes: number; stopTurns: number; pageCuts: number; phrases: Tally }
  >;
}

export function totalsOf(scores: readonly ReplyScore[]): ReplyTotals {
  const of = (...kinds: EpisodeKind[]): KindScore[] =>
    scores.flatMap(score => score.kinds.filter(each => kinds.includes(each.kind)));
  const byKind = new Map<
    EpisodeKind,
    { stopAndWait: number; episodes: number; stopTurns: number; pageCuts: number; phrases: Tally }
  >();
  for (const score of scores)
    for (const each of score.kinds) {
      const slot = byKind.get(each.kind) ?? {
        stopAndWait: 0,
        episodes: 0,
        stopTurns: 0,
        pageCuts: 0,
        phrases: tally([]),
      };
      byKind.set(each.kind, {
        stopAndWait: slot.stopAndWait + each.stopAndWait,
        episodes: slot.episodes + each.episodes,
        stopTurns: slot.stopTurns + each.stopWordTurns.n,
        pageCuts: slot.pageCuts + each.stopWordTurns.pageCuts,
        phrases: addTallies([slot.phrases, each.phrases]),
      });
    }
  const tvKinds = of('tv', 'both');
  return {
    ownerDropped: wronglyDropped(addTallies(of('owner', 'both').map(each => each.phrases))),
    otherAccepted: wronglyAccepted(addTallies(of('other').map(each => each.phrases))),
    tvPhrasesAccepted: wronglyAccepted(addTallies(of('tv-phrases').map(each => each.phrases))),
    tvTurnsSent: tvKinds.reduce((sum, each) => sum + each.tvTurns.sent, 0),
    tvTurnsMixedSent: tvKinds.reduce((sum, each) => sum + each.tvTurns.mixedSent, 0),
    tvTurns: tvKinds.reduce((sum, each) => sum + each.tvTurns.n, 0),
    byKind,
  };
}
