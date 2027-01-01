/**
 * The liveness layer: what the Warden actually SEES of each ferret between sweeps, ported from kteam's
 * reflex monitor (`liveness.ts`, `tmux-controller.ts`).
 *
 * Every tick the sampler looks at each live ferret — a hash of its screen, a hash of its transcript
 * tail, the work counters its harness paints ("✢ Fixing… (5m 45s · ↓ 17.2k tokens)") and whether its
 * pane has a live child process — and {@link foldLivenessSample} turns the differences into the ledger
 * the sus classifiers have always reasoned over and nothing ever filled: when the transcript last grew,
 * when the counters last advanced, when the tokens last climbed, when a subprocess was last alive and
 * since when, and when the screen last changed.
 *
 * TWO LAYERS, AS IN KTEAM. The REFLEX here is dumb and only catches a totally frozen agent: no life-sign
 * of any kind for `nudgeAfterSeconds` earns one nudge per episode, and no STRONG life-sign (the screen
 * excluded — the nudge itself repaints it) for `frozenAfterSeconds` after that makes it FROZEN. The
 * smart layer is the sweep: the sus classifiers read the same ledger for alive-but-weird ferrets.
 *
 * NOTHING HERE KILLS. kteam's reflex killed a frozen agent; the Warden never stops a ferret on its own,
 * so a frozen one becomes a flag — a restart candidate for an investigation, or the owner's to read.
 *
 * Pure: no IO, no clock, no globals.
 */

import type { LivenessSample as PaneLivenessSample } from '@ferretry/plugin-terminals/contract';
import { paneShowsActiveWork } from './pane-text.ts';
import { ledgerAges } from './sus.ts';
import { instantMs, isoFromMs } from './time.ts';
import type { WardenLivenessLedger, WardenSessionState } from './types.ts';

/** The counters a harness paints while it works. Undefined fields were not on screen. */
export interface PaneWorkCounters {
  readonly elapsedSeconds?: number;
  readonly tokens?: number;
}

/**
 * Elapsed-time and token counters from a frame that shows ACTIVE work. Undefined when no active-work
 * indicator is on screen at all — a bare number elsewhere must never read as progress.
 */
export function paneWorkCounters(pane: string): PaneWorkCounters | undefined {
  if (!paneShowsActiveWork(pane)) return undefined;
  // The harness's OWN work line: `(12m 3s · …`, its clock followed by a dot. Static text anywhere else on the screen (a finished line above,
  // `(45s` in a draft, a queued message or a task list below) is never the running clock, and the clock is life only when it grows. The last such
  // line wins; only a screen with none reads any clock, the first, as before.
  const spinner = pane
    .split('\n')
    .filter(line => /\(\s*(?:\d+\s*h\s*)?(?:\d+\s*m\s*)?\d+\s*s\s*[·•∙]/u.test(line))
    .at(-1);
  const elapsed = /\(\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(\d+)\s*s\b/u.exec(spinner ?? pane);
  const tokens =
    /([\d.,]+)\s*(k?)\s*tokens/u.exec((spinner ?? pane).toLowerCase()) ??
    /([\d.,]+)\s*(k?)\s*tokens/u.exec(pane.toLowerCase());
  const counters: PaneWorkCounters = {
    ...(elapsed === null
      ? {}
      : { elapsedSeconds: Number(elapsed[1] ?? 0) * 3600 + Number(elapsed[2] ?? 0) * 60 + Number(elapsed[3]) }),
    ...(tokens === null
      ? {}
      : {
          tokens: Math.round(
            Number.parseFloat((tokens[1] ?? '0').replaceAll(',', '')) * (tokens[2] === 'k' ? 1000 : 1),
          ),
        }),
  };
  return counters.elapsedSeconds === undefined && counters.tokens === undefined ? undefined : counters;
}

// ── What counts as the screen moving ────────────────────────────────────────────────────────────

/** A line that is the harness's own work indicator: spinner verbs, elapsed clocks, token counters. */
const INDICATOR_LINES: readonly RegExp[] = [
  /esc to interrupt|ctrl\+c to interrupt/iu,
  /\(\s*(?:\d+\s*h\s*)?(?:\d+\s*m\s*)?\d+\s*s\s*[·•∙]/u,
  /\bworking\s*\(\s*\d+\s*[hms]/iu,
  /[\d.,]+\s*k?\s*tokens\b/iu,
  /^\s*[✻✳✶✽✢∗*·⏺●◐◓◑◒⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*\S[^\n…]{0,120}…/u,
];

/** The composer line both harnesses draw: `❯ …`, `› …`, `> …`. */
const COMPOSER = /^\s*[│|]?\s*[>›❯»](?:[\s ].*)?$/u;
const RULE = /^\s*[─━—-]{10,}/u;
/** A duration anywhere on screen — `12s`, `3m 2s`, `1h` — which ticks by itself. */
const DURATION = /\b\d+(?:\.\d+)?\s*(?:ms|s|m|h)\b/gu;

/**
 * The screen with everything that moves BY ITSELF taken out: the work-indicator lines (spinner, elapsed
 * clock, token counter), every duration, and the composer with the status line under it. What is left
 * changes only when the work does — new output, a new tool call, a changed result.
 *
 * Without this, a spinner animating over a wedged command repaints the screen every tick, and a stuck
 * ferret would always look alive.
 */
export function meaningfulPaneText(pane: string): string {
  const lines = pane.split('\n');
  let end = lines.length;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!COMPOSER.test(lines[index] ?? '')) continue;
    end = index > 0 && RULE.test(lines[index - 1] ?? '') ? index - 1 : index;
    break;
  }
  return lines
    .slice(0, end)
    .filter(line => !INDICATOR_LINES.some(pattern => pattern.test(line)))
    .map(line => line.replace(DURATION, '#').trimEnd())
    .join('\n')
    .trimEnd();
}

/**
 * A cheap fingerprint of a text — FNV-1a, 32 bits. Change detection only: it is never stored beside the
 * text, and a collision costs one missed "the screen moved", not a wrong verdict.
 */
export function textFingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * One look at a ferret. An `undefined` field could not be read this tick and changes nothing. The pane's part — screen
 * digest, masked screen, subprocess, leftover browser — is Terminals' sample (its contract owns that shape); the
 * transcript digest is taken beside it from Conversation, which owns the transcript.
 */
export interface LivenessSample extends PaneLivenessSample {
  /** A digest of the transcript's tail: it changes when the conversation grows. */
  readonly transcriptHash?: string;
  /**
   * What the MODEL has written, read from the transcript's structured events by who authored them: when its newest
   * assistant message or tool call was written. Present only when the tail was read, was not empty and its newest
   * model event is dated. Absent: this sample proved nothing about the model, and is no evidence of silence either.
   * The Warden's own words and the harness's echo of an interrupt are user-role events and never move it.
   */
  readonly model?: { readonly at?: string };
}

/**
 * How long a real command that was just seen keeps its episode when a look shows only the background-terminal footer. Terminals leaves a
 * child out of a look when its process row could not be read, so one such look is a gap in the reading, not the end of the command.
 * As long it keeps its episode when a look names a YOUNGER command: Terminals names only the youngest, and a status line or a hook is that for
 * one look. Only the transcript moving, or the younger one being all that is seen for longer, makes that one the command in front.
 */
const REAL_CHILD_GAP_MS = 120_000;
/**
 * How long after it was last seen the same command key still names the same command. Terminals' key is the process id, and an id can be
 * handed to another process: past this, a command is measured from when it is seen again.
 */
const REAL_CHILD_RESUME_MS = 15 * 60_000;
/** How many commands are remembered: one look names one, and more looks than this do not fit in REAL_CHILD_RESUME_MS. */
const MAX_REAL_CHILDREN = 64;

/** A real command, since when it runs and when a look last named it. */
interface SeenChild {
  readonly key: string;
  readonly since: string;
  readonly seenAt: string;
}

/**
 * What the judge says of the command a ferret waits for:
 *  - `working`: a look was taken NOW and read real work. That is movement;
 *  - `waiting`: its first look is still to come, or its newest one read real work and the next is not due. The old "nothing moves" flag
 *    waits for the look, but waiting is NO movement: the quiet clock runs on, so a command a look reads as dead is told as soon as it has
 *    been quiet long enough, and with the true number of minutes, not a whole quiet time later;
 *  - `quiet`: nothing holds the flag back.
 */
export type LongVerdict = 'working' | 'waiting' | 'quiet';

/** What the liveness layer remembers of one ferret between ticks. */
export interface LivenessTrack {
  readonly ledger: WardenLivenessLedger;
  /** The real commands seen lately, the last seen last: one seen again soon (REAL_CHILD_RESUME_MS) goes on with its own clock, whatever came between. */
  readonly realChildren?: readonly SeenChild[];
  /** The turn this track measures; a new turn starts every clock again. */
  readonly turn: number;
  /** When this track started watching the turn — no silence is measured from before it. */
  readonly anchorAt: string;
  readonly paneHash?: string;
  /** {@link textFingerprint} of {@link meaningfulPaneText}: moves only when the work on screen does. */
  readonly meaningfulPaneKey?: string;
  /**
   * Set when the newest look carried screen text AND the look before it did too, so {@link meaningfulPaneKey} was compared with an
   * earlier key. Cleared with the key. A first text frame (after hash-only looks, or a missed capture) is only a baseline: until a
   * second consecutive text frame, the reflex keeps judging the raw digest.
   */
  readonly meaningfulCompared?: true;
  readonly transcriptHash?: string;
  /** When the model last wrote anything, as the transcript dated it: the answer an interrupt waits for. */
  readonly modelAt?: string;
  readonly counters?: PaneWorkCounters;
  /** Since when a browser the agent launched has been running under the pane, this turn. */
  readonly leftoverBrowserSince?: string;
  /** When the reflex nudged it, this episode. Cleared when a strong life-sign returns. */
  readonly nudgedAt?: string;
  /** When a model last judged the quiet of this episode (S2): it is not asked again until a nudge interval passes. */
  readonly judgedAt?: string;
  /** The last answer was `unsure` (or the call failed): the frozen backstop keeps counting inside the re-ask window. */
  readonly judgedUnsure?: boolean;
  /**
   * How many answers in a row said `working`: each one leaves the ferret alone longer (15 min, then 30, 60, up to four hours).
   * Ended by a new turn (a new track) or by a sign of life (the ferret is revived).
   */
  readonly judgedStreak?: number;
  /** When it was judged frozen. Cleared when any strong life-sign returns. */
  readonly frozenAt?: string;
  /** Consecutive ticks whose verdict was frozen: two are needed before it is believed. */
  readonly frozenTicks: number;
}

/** A track for a ferret seen for the first time, or on a new turn. */
export function startTrack(turn: number, nowMs: number): LivenessTrack {
  return { ledger: {}, turn, anchorAt: isoFromMs(nowMs), frozenTicks: 0 };
}

/**
 * Fold one sample into a track. A hash that differs from the last one is a life-sign; the first hash of
 * a track is only a baseline. Counters that strictly advanced are a counter life-sign, and a token count
 * that climbed is the token one. A live subprocess stamps `lastSubprocessAt` and opens an episode that
 * closes the first tick it is gone — or when a DIFFERENT command is the one running (at once when the transcript moved, else
 * once the old one was not seen for two minutes), so a ferret running one short command after another is never read as one long
 * stuck one, and one that a status line or a hook passes by keeps its clock. A screen change
 * that survives {@link meaningfulPaneText} also stamps `lastMeaningfulPaneAt`.
 */
export function foldLivenessSample(
  previous: LivenessTrack | undefined,
  sample: LivenessSample,
  turn: number,
  nowMs: number,
): LivenessTrack {
  const base = previous === undefined || previous.turn !== turn ? startTrack(turn, nowMs) : previous;
  const at = isoFromMs(nowMs);
  const changed = (before: string | undefined, now: string | undefined): boolean =>
    before !== undefined && now !== undefined && before !== now;
  const counters = sample.pane === undefined ? undefined : paneWorkCounters(sample.pane);
  const before = base.counters;
  const elapsedAdvanced =
    before?.elapsedSeconds !== undefined &&
    counters?.elapsedSeconds !== undefined &&
    counters.elapsedSeconds > before.elapsedSeconds;
  const tokensAdvanced =
    before?.tokens !== undefined && counters?.tokens !== undefined && counters.tokens > before.tokens;
  const meaningfulPaneKey = sample.pane === undefined ? undefined : textFingerprint(meaningfulPaneText(sample.pane));
  const { subprocessSince: _episode, subprocessKey: _key, ...closed } = base.ledger;
  // What Terminals says a live child IS: a concrete command carries its key; the harness's background-terminal footer alone does not.
  const realChild = sample.subprocessAlive === true && sample.subprocessKey !== undefined;
  // A footer alone, right after a real command was seen, is a look that missed the command (REAL_CHILD_GAP_MS), not shells at rest.
  const realSeenMs =
    base.ledger.subprocessKey === undefined || base.ledger.lastRealChildAt === undefined
      ? Number.NaN
      : Date.parse(base.ledger.lastRealChildAt);
  const missedLook =
    sample.subprocessAlive === true && sample.subprocessKey === undefined && nowMs - realSeenMs <= REAL_CHILD_GAP_MS;
  const footerOnly = sample.subprocessAlive === true && sample.subprocessKey === undefined && !missedLook;
  // Only a look that read every child and found none ends them for good.
  const seen =
    sample.subprocessAlive === false
      ? []
      : (base.realChildren ?? []).filter(child => nowMs - Date.parse(child.seenAt) <= REAL_CHILD_RESUME_MS);
  const own = realChild ? seen.find(child => child.key === sample.subprocessKey) : undefined;
  const front = seen.find(child => child.key === base.ledger.subprocessKey);
  const movedAt = changed(base.transcriptHash, sample.transcriptHash) ? at : base.ledger.lastTranscriptAt;
  // A younger command passes beside the one in front (REAL_CHILD_GAP_MS).
  const passing =
    realChild &&
    front !== undefined &&
    front.key !== sample.subprocessKey &&
    nowMs - Date.parse(front.seenAt) <= REAL_CHILD_GAP_MS &&
    Date.parse(front.since) <= Date.parse(own?.since ?? at) &&
    !(movedAt !== undefined && Date.parse(movedAt) > Date.parse(front.seenAt));
  const otherCommand =
    realChild &&
    !passing &&
    base.ledger.subprocessKey !== undefined &&
    sample.subprocessKey !== base.ledger.subprocessKey;
  // An episode is of ONE kind of evidence: a footer that turns into a real command (or the other way) is a new episode, never the old one's age.
  const otherKind =
    sample.subprocessAlive === true &&
    !missedLook &&
    base.ledger.subprocessSince !== undefined &&
    (sample.subprocessKey === undefined) !== (base.ledger.subprocessKey === undefined);
  // The key is a process id: unseen for longer than REAL_CHILD_RESUME_MS it may name another process, so its open episode is over too.
  const expired = realChild && base.ledger.subprocessKey !== undefined && !(nowMs - realSeenMs <= REAL_CHILD_RESUME_MS);
  const episodeOpen = sample.subprocessAlive !== false && !otherCommand && !otherKind && !expired;
  const commandKey = passing
    ? base.ledger.subprocessKey
    : (sample.subprocessKey ?? (episodeOpen ? base.ledger.subprocessKey : undefined));
  const episodeSince =
    (passing ? undefined : own?.since) ?? (episodeOpen ? base.ledger.subprocessSince : undefined) ?? at;
  const ledger: WardenLivenessLedger = {
    ...(episodeOpen ? base.ledger : closed),
    ...(changed(base.transcriptHash, sample.transcriptHash) ? { lastTranscriptAt: at } : {}),
    ...(changed(base.paneHash, sample.paneHash) ? { lastPaneChangeAt: at } : {}),
    ...(changed(base.meaningfulPaneKey, meaningfulPaneKey) ? { lastMeaningfulPaneAt: at } : {}),
    ...(sample.pane !== undefined && paneShowsActiveWork(sample.pane) ? { lastActiveWorkAt: at } : {}),
    ...(footerOnly ? { lastFooterOnlyAt: at } : {}),
    ...(realChild ? { lastRealChildAt: at } : {}),
    ...(elapsedAdvanced || tokensAdvanced ? { lastCounterAdvanceAt: at } : {}),
    ...(tokensAdvanced ? { lastTokenAdvanceAt: at } : {}),
    ...(sample.subprocessAlive === true
      ? {
          lastSubprocessAt: at,
          subprocessSince: episodeSince,
          ...(commandKey === undefined ? {} : { subprocessKey: commandKey }),
        }
      : {}),
  };
  const realChildren =
    sample.subprocessAlive === true && sample.subprocessKey !== undefined
      ? [
          ...seen.filter(child => child.key !== sample.subprocessKey),
          { key: sample.subprocessKey, since: passing ? (own?.since ?? at) : episodeSince, seenAt: at },
        ].slice(-MAX_REAL_CHILDREN)
      : sample.subprocessAlive === false
        ? undefined
        : base.realChildren;
  const { leftoverBrowserSince: _leftover, ...withoutLeftover } = base;
  const observed = sample.subprocessAlive !== undefined;
  // A browser only becomes a leftover once nothing of the agent's own runs beside it: while a command
  // runs it may be that command's browser, so the clock starts again.
  const leftoverNow = sample.leftoverBrowser === true && sample.subprocessAlive === false;
  // A look with no screen text keeps no screen-work key: `reflexAssess` judges THIS look, so a stale key from an earlier text look must not outlive it.
  const {
    realChildren: _realChildren,
    meaningfulPaneKey: _staleKey,
    meaningfulCompared: _staleCompared,
    ...next
  } = observed && !leftoverNow ? withoutLeftover : base;
  return {
    ...next,
    ledger,
    ...(realChildren === undefined ? {} : { realChildren }),
    ...(sample.paneHash === undefined ? {} : { paneHash: sample.paneHash }),
    ...(meaningfulPaneKey === undefined ? {} : { meaningfulPaneKey }),
    ...(meaningfulPaneKey !== undefined && base.meaningfulPaneKey !== undefined
      ? { meaningfulCompared: true as const }
      : {}),
    ...(sample.transcriptHash === undefined ? {} : { transcriptHash: sample.transcriptHash }),
    ...(sample.model?.at === undefined ? {} : { modelAt: sample.model.at }),
    ...(counters === undefined ? {} : { counters }),
    ...(leftoverNow ? { leftoverBrowserSince: base.leftoverBrowserSince ?? at } : {}),
  };
}

/**
 * Whether a ferret's whole look is due: none was taken yet, or the last one is at least `everyMs` old LESS half a look. A round
 * that starts a few milliseconds early, or a whole look stamped late in its round, must not push the next one a full look
 * further (45 s in place of 30, 90 in place of 60). Pure.
 */
export function wholeLookDue(lastMs: number | undefined, nowMs: number, everyMs: number, tickMs: number): boolean {
  return lastMs === undefined || nowMs - lastMs >= everyMs - tickMs / 2;
}

export interface ReflexSettings {
  /** No life-sign of any kind for this long earns one nudge. */
  readonly nudgeAfterSeconds: number;
  /** No strong life-sign for this long — after the nudge, when nudging is allowed — is frozen. */
  readonly frozenAfterSeconds: number;
  /** The look, seconds. */
  readonly tickSeconds: number;
  /**
   * The unit the short windows are measured in, seconds (absent = the look): a subprocess seen within two of them counts as
   * running now, and a frozen verdict needs looks spanning one of them. A window in looks would be halved by a faster look.
   */
  readonly judgingSeconds?: number;
}

/** The unit of the short windows: the settings' own, else the look. */
const judgingOf = (settings: ReflexSettings): number => settings.judgingSeconds ?? settings.tickSeconds;

/** How many looks in a row make a frozen verdict believed: the first and the last one judging-unit apart (two at a 30 s look, three at 15). */
const frozenLooksOf = (settings: ReflexSettings): number =>
  1 + Math.max(1, Math.round(judgingOf(settings) / settings.tickSeconds));

type ReflexVerdict = 'alive' | 'nudge' | 'frozen';

export interface ReflexAssessment {
  readonly verdict: ReflexVerdict;
  /** Seconds since the freshest life-sign of any kind, the screen included. */
  readonly quietSeconds: number;
  /** The same without the screen: the strong life-signs only. */
  readonly strongQuietSeconds: number;
}

/**
 * The reflex rule. `quiet` is the youngest of every life-sign; `strong` leaves the screen out, because
 * the nudge's own typed message repaints it and a repaint must never end an episode (kteam watched a
 * frozen agent loop through endless nudges that way). Silence is floored at the track's anchor, so a
 * fresh turn, a restarted daemon or a lagged tick is never instantly quiet.
 *
 * `nudgeAllowed` is the owner's `mayActAlone.nudge`: when the Warden may not nudge, a frozen verdict
 * does not wait for a nudge that will never come.
 */
export function reflexAssess(
  track: LivenessTrack,
  nowMs: number,
  settings: ReflexSettings,
  nudgeAllowed: boolean,
): ReflexAssessment {
  const anchorMs = Date.parse(track.anchorAt);
  const ages = ledgerAges(track.ledger, nowMs, Number.isFinite(anchorMs) ? anchorMs : nowMs);
  const subprocessRunning = ages.subprocess <= 2 * judgingOf(settings);
  const strongQuietSeconds = Math.min(
    ages.transcript,
    ages.tokenAdvance,
    ages.counterAdvance,
    subprocessRunning ? 0 : Number.POSITIVE_INFINITY,
  );
  // The screen counts as moving only when the WORK on it moved (`lastMeaningfulPaneAt`): a retry or a nudge repainting the
  // composer or the status line is no life sign. A look with no screen text, or a text frame that only set a baseline (no earlier
  // text frame to compare with), falls back to the raw digest.
  const paneAge = track.meaningfulCompared === true ? ages.meaningfulPane : ages.paneChange;
  const quietSeconds = Math.min(strongQuietSeconds, paneAge);
  const nudged = track.nudgedAt !== undefined || !nudgeAllowed;
  if (nudged && strongQuietSeconds >= settings.frozenAfterSeconds)
    return { verdict: 'frozen', quietSeconds, strongQuietSeconds };
  if (nudgeAllowed && track.nudgedAt === undefined && quietSeconds >= settings.nudgeAfterSeconds)
    return { verdict: 'nudge', quietSeconds, strongQuietSeconds };
  return { verdict: 'alive', quietSeconds, strongQuietSeconds };
}

/** What the reflex does this tick, and the track it leaves. */
export interface ReflexStep {
  readonly track: LivenessTrack;
  /** Nudge it now: the first quiet tick of an episode, and the owner lets the Warden nudge. */
  readonly nudge: boolean;
  /** It has just been confirmed frozen. Reported once per episode. */
  readonly frozen: boolean;
  readonly assessment: ReflexAssessment;
}

/**
 * One reflex step. A frozen verdict must hold on consecutive looks spanning one judging unit (30 s: two looks at a 30 s look, three at 15 s) before it is believed: one late
 * observation must never mark a ferret frozen. A returning strong life-sign ends the episode — the nudge
 * and the frozen mark both clear — and a `suspended` ferret (waiting by declaration, or interactive) is
 * never nudged or frozen at all.
 */
export function reflexStep(
  track: LivenessTrack,
  nowMs: number,
  settings: ReflexSettings,
  options: { readonly nudgeAllowed: boolean; readonly suspended: boolean },
): ReflexStep {
  const assessment = reflexAssess(track, nowMs, settings, options.nudgeAllowed);
  const verdict = options.suspended ? 'alive' : assessment.verdict;
  if (verdict === 'alive') {
    // A sign of life ends the episode: one that came AFTER the nudge (a nudge asked for at the model's word may come before the five
    // quiet minutes, so the plain five minutes would read every such nudge as already answered), else the plain five minutes.
    const nudgedAtMs = track.nudgedAt === undefined ? Number.NaN : Date.parse(track.nudgedAt);
    const revived = Number.isFinite(nudgedAtMs)
      ? assessment.strongQuietSeconds < Math.max(0, nowMs - nudgedAtMs) / 1000
      : assessment.strongQuietSeconds < settings.nudgeAfterSeconds;
    const {
      nudgedAt: _nudged,
      frozenAt: _frozen,
      judgedAt: _judged,
      judgedUnsure: _unsure,
      judgedStreak: _streak,
      ...rest
    } = track;
    return {
      track: revived ? { ...rest, frozenTicks: 0 } : { ...track, frozenTicks: 0 },
      nudge: false,
      frozen: false,
      assessment,
    };
  }
  if (verdict === 'nudge') {
    // A frozen mark made before the nudge (nudging was off) is not the verdict on a ferret that has now been nudged.
    const { frozenAt: _earlier, ...fresh } = track;
    return { track: { ...fresh, nudgedAt: isoFromMs(nowMs), frozenTicks: 0 }, nudge: true, frozen: false, assessment };
  }
  const frozenTicks = track.frozenTicks + 1;
  const confirmed = frozenTicks >= frozenLooksOf(settings) && track.frozenAt === undefined;
  return {
    track: { ...track, frozenTicks, ...(confirmed ? { frozenAt: isoFromMs(nowMs) } : {}) },
    nudge: false,
    frozen: confirmed,
    assessment,
  };
}

/** The message a reflex nudge types, in kteam's words. */
export const REFLEX_NUDGE_MESSAGE =
  'Liveness check: no output, screen change or subprocess activity has been seen for several minutes. If you are alive, continue the task now and post a short status.';

/** How long a ferret may be quiet before the reflex nudges it, when its own settings name no time. */
const DEFAULT_REFLEX_NUDGE_SECONDS = 300;
/** How long a ferret may show no strong life-sign before it is frozen, when its settings name none. */
const DEFAULT_REFLEX_FROZEN_SECONDS = 900;

/**
 * The reflex times for one ferret: its own `nudgeAfterSeconds` / `killAfterSeconds` when it names them
 * (the kill time is read as the frozen time — nothing here kills), the defaults otherwise, and the
 * frozen time never closer than a tick after the nudge.
 */
export function reflexSettingsFor(
  config: { readonly nudgeAfterSeconds?: number; readonly killAfterSeconds?: number },
  tickSeconds: number,
  judgingSeconds?: number,
): ReflexSettings {
  const nudgeAfterSeconds =
    config.nudgeAfterSeconds !== undefined && config.nudgeAfterSeconds > 0
      ? config.nudgeAfterSeconds
      : DEFAULT_REFLEX_NUDGE_SECONDS;
  const frozen =
    config.killAfterSeconds !== undefined && config.killAfterSeconds > 0
      ? config.killAfterSeconds
      : DEFAULT_REFLEX_FROZEN_SECONDS;
  return {
    nudgeAfterSeconds,
    frozenAfterSeconds: Math.max(frozen, nudgeAfterSeconds + (judgingSeconds ?? tickSeconds)),
    tickSeconds,
    ...(judgingSeconds === undefined ? {} : { judgingSeconds }),
  };
}

/** The later of two instants, either of which may be missing. */
function later(left: string | undefined, right: string | undefined): string | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Date.parse(right) > Date.parse(left) ? right : left;
}

/**
 * A ferret's state with the liveness monitor's ledger laid over it: each signal is the later of what
 * the session's own documents say and what the monitor saw, so neither can make the other look older.
 * The subprocess episode and the meaningful screen change are the monitor's alone — it is the only thing that
 * watches the pane's children and masks its screen.
 */
export function withLivenessLedger(
  state: WardenSessionState,
  ledger: WardenLivenessLedger | undefined,
): WardenSessionState {
  if (ledger === undefined) return state;
  const merged = {
    lastTranscriptAt: later(state.lastTranscriptAt, ledger.lastTranscriptAt),
    lastCounterAdvanceAt: later(state.lastCounterAdvanceAt, ledger.lastCounterAdvanceAt),
    lastTokenAdvanceAt: later(state.lastTokenAdvanceAt, ledger.lastTokenAdvanceAt),
    lastSubprocessAt: later(state.lastSubprocessAt, ledger.lastSubprocessAt),
    lastPaneAt: later(state.lastPaneAt, ledger.lastPaneChangeAt),
    lastMeaningfulPaneAt: ledger.lastMeaningfulPaneAt,
    lastActiveWorkAt: later(state.lastActiveWorkAt, ledger.lastActiveWorkAt),
    lastFooterOnlyAt: later(state.lastFooterOnlyAt, ledger.lastFooterOnlyAt),
    lastRealChildAt: later(state.lastRealChildAt, ledger.lastRealChildAt),
    // A command whose judge still waits for its look is no proof of a turn that never ends, however still its screen.
    frameQuietSince: ledger.commandHeld === true ? undefined : ledger.lastMeaningfulPaneAt,
    commandHeld: ledger.commandHeld,
    subprocessSince: ledger.subprocessSince,
    subprocessKey: ledger.subprocessKey,
  };
  const { subprocessSince: _stale, subprocessKey: _staleKey, ...rest } = state;
  return {
    ...rest,
    ...Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)),
  };
}

/**
 * Whether the signals are MIXED: some work counter (the harness's clock, its token count, a tool command running under
 * the pane) moved this turn, although none has for the whole nudge interval. A ferret that never showed any work is
 * plainly silent and the reflex nudges it as before; one that worked and then went quiet may be mid-thought or wedged,
 * which the cheap signals cannot tell apart — that is the one question a model is asked (`stuck-judge.ts`).
 */
export function workCountersMoved(ledger: WardenLivenessLedger): boolean {
  return (
    ledger.lastCounterAdvanceAt !== undefined ||
    ledger.lastTokenAdvanceAt !== undefined ||
    ledger.lastSubprocessAt !== undefined
  );
}

/** What step 3 of the stuck ladder types after it presses Escape. */
export const INTERRUPT_MESSAGE = 'You looked stuck. Resume, or retry the last step.';

/** How much valid observation of silence a ferret gets after Escape was pressed before step 4 stops it. */
const INTERRUPT_ANSWER_MS = 5 * 60_000;

export type InterruptLook = 'waiting' | 'answered' | 'unanswered';

/**
 * Where a ferret whose Escape was CONFIRMED pressed stands. An answer is any activity of the ferret itself after the
 * press: the model wrote something (dated by the transcript, so a delayed read still sees it), or a work counter, the
 * token count or a command moved after it. Nothing the Warden or the harness wrote counts — those are user-role events —
 * and no time is discounted blind: whatever the ferret did after the press is an answer, however soon.
 *
 * Silence is {@link INTERRUPT_ANSWER_MS} of VALID observation (`silentMs`, kept by the monitor on a monotonic clock): a look
 * that could not read the screen or the transcript adds none, a restart or a starved tick starts it again.
 */
export function lookAfterInterrupt(
  pressedAt: string,
  track: LivenessTrack,
  sample: LivenessSample,
  silentMs: number,
): InterruptLook {
  const pressedMs = Date.parse(pressedAt);
  if (!Number.isFinite(pressedMs)) return 'waiting';
  const modelMs = instantMs(sample.model?.at ?? track.modelAt);
  const answered =
    (modelMs !== undefined && modelMs > pressedMs) ||
    [track.ledger.lastTokenAdvanceAt, track.ledger.lastCounterAdvanceAt, track.ledger.lastSubprocessAt].some(
      stamp => (instantMs(stamp) ?? Number.NEGATIVE_INFINITY) > pressedMs,
    );
  if (answered) return 'answered';
  return silentMs >= INTERRUPT_ANSWER_MS ? 'unanswered' : 'waiting';
}
