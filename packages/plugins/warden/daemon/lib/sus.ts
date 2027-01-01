/**
 * The "sus" classifiers: alive-but-weird sessions the dumb per-session reflex
 * must never touch. Each finding earns ONE assigned warden that investigates
 * the actual work and returns a verdict.
 *
 * Pure: every input arrives through the arguments.
 */

import type { SessionTurnState } from './protocol.ts';
import { instantMs } from './time.ts';
import type { WardenLivenessLedger } from './types.ts';

export type LivenessSignal =
  | 'transcript'
  | 'counterAdvance'
  | 'tokenAdvance'
  | 'subprocess'
  | 'paneChange'
  | 'meaningfulPane';

const LEDGER_FIELDS: Readonly<Record<LivenessSignal, Exclude<keyof WardenLivenessLedger, 'commandHeld'>>> = {
  transcript: 'lastTranscriptAt',
  counterAdvance: 'lastCounterAdvanceAt',
  tokenAdvance: 'lastTokenAdvanceAt',
  subprocess: 'lastSubprocessAt',
  paneChange: 'lastPaneChangeAt',
  meaningfulPane: 'lastMeaningfulPaneAt',
};

export const DEFAULT_TICK_SECONDS = 30;

/** The host's one-minute load and the cores that share it. */
export interface HostLoad {
  readonly load1: number;
  readonly cores: number;
}

/** A command under a visibly working pane, or left running after the turn ended, is waited out this many times longer ... */
const EXTENDED_QUIET_FACTOR = 2;
/** ... but never past this: a command that quiet for an hour with the same screen is hung, whatever the pane still says. */
const EXTENDED_QUIET_CAP_SECONDS = 3_600;

/** The longest the judge of long commands waits from one look to the next (`LONG_WINDOWS_MINUTES`). */
const LONGEST_LOOK_SECONDS = 3_600;

/** The most a loaded host stretches a threshold: past four times, a wedge is waited out by the other checks. */
export const MAX_LOAD_FACTOR = 4;

/**
 * How much longer than usual everything takes on this host right now: the load per core, never below 1 and never above
 * {@link MAX_LOAD_FACTOR}. A host whose load cannot be read is not loaded.
 */
export function loadFactor(load: HostLoad | undefined): number {
  if (load === undefined || !(load.cores > 0) || !Number.isFinite(load.load1)) return 1;
  return Math.min(MAX_LOAD_FACTOR, Math.max(1, load.load1 / load.cores));
}

type SusKind = 'sus_thinking' | 'sus_subprocess';

export interface SusFinding {
  readonly kind: SusKind;
  /** Whole seconds the weirdness has been going on; `undefined` when the signal
   *  was never seen at all (the whole turn has been quiet). */
  readonly forSeconds?: number;
  readonly detail: string;
}

export interface SusOptions {
  /** Thinking with no transcript growth for this long is suspicious. */
  readonly susThinkingSeconds: number;
  /** A tool command running this long with nothing moving for this long is stuck. */
  readonly susSubprocessSeconds: number;
  /** Whose move it is; `undefined` (a session from before the field) is judged as mid-turn. */
  readonly turnState?: SessionTurnState;
  /** Monitor tick, seconds — "now" means within two ticks. */
  readonly tickSeconds?: number;
  /** Turn start; signals never seen are floored here so a fresh turn is never
   *  instantly suspicious. */
  readonly anchorMs?: number;
  /** How loaded the host is (`loadFactor`): both thresholds are stretched by it. Absent: 1. */
  readonly loadFactor?: number;
}

/**
 * Seconds since each ledger signal, floored by `anchorMs`. `Infinity` means the
 * signal was never seen and there is no anchor to fall back on.
 */
export function ledgerAges(
  ledger: WardenLivenessLedger,
  nowMs: number,
  anchorMs?: number,
): Readonly<Record<LivenessSignal, number>> {
  const ages: Record<LivenessSignal, number> = {
    transcript: Number.POSITIVE_INFINITY,
    counterAdvance: Number.POSITIVE_INFINITY,
    tokenAdvance: Number.POSITIVE_INFINITY,
    subprocess: Number.POSITIVE_INFINITY,
    paneChange: Number.POSITIVE_INFINITY,
    meaningfulPane: Number.POSITIVE_INFINITY,
  };
  for (const signal of Object.keys(LEDGER_FIELDS) as LivenessSignal[]) {
    const observed = instantMs(ledger[LEDGER_FIELDS[signal]]);
    const at = Math.max(observed ?? 0, anchorMs ?? 0);
    ages[signal] = at > 0 ? Math.max(0, (nowMs - at) / 1_000) : Number.POSITIVE_INFINITY;
  }
  return ages;
}

function minutes(seconds: number): number {
  return Math.floor(seconds / 60);
}

/**
 * Whether the ferret is waiting on its OWNER rather than on its own work: it ended its turn (or is parked
 * on a question or permission prompt) and no tool command of its own is still running. Nothing a warden
 * could find there is worth paying for — the owner's move is already on their screen, and a question
 * nobody answers is `unattended_question`, which Attention owns. Detection resumes by itself the moment
 * the ferret works again.
 *
 * A turn that ended while a command it started still runs in the background is NOT waiting on the
 * owner: the ferret is waiting on that command, and a command that can never finish (a poll loop whose
 * exit condition is never met) is exactly what the stuck check exists for.
 */
export function waitingOnOwner(turnState: SessionTurnState | undefined, commandRunningNow: boolean): boolean {
  if (turnState === 'needs-input') return true;
  return turnState === 'your-turn' && !commandRunningNow;
}

/**
 * The two sus classifiers, both silent while the ferret is waiting on its owner ({@link waitingOnOwner}):
 *
 * - `sus_thinking` — only mid-turn: a work indicator advanced within the last two ticks, the token
 *   counter did NOT (climbing tokens are certain progress and are exempt however long the think runs),
 *   and the transcript has not grown for `susThinkingSeconds`. While a real tool command is seen running this is not called: a build that
 *   writes nothing for a quarter of an hour is no thought, and the command's own clock below decides. Only when that clock cannot (a command in
 *   the background that starts anew all the time) and the whole ferret has been quiet for longer than a command may be, it is called after all.
 *   While the judge of long commands waits for its look at the command (`commandHeld`) neither is called.
 * - `sus_subprocess` — STUCK MID-TURN: a tool command has run continuously for `susSubprocessSeconds`
 *   AND nothing moved for that long — no transcript growth, no token advance, no MEANINGFUL screen
 *   change (the spinner, the elapsed clock and the status line are masked out, or a wedged command
 *   under an animating spinner would always look alive). The harness's own helpers (`fy mcp serve`,
 *   MCP and language servers), a server the agent left listening and a leftover browser are never a
 *   tool command — see `pane-processes.ts`.
 */
export function susFindings(ledger: WardenLivenessLedger, nowMs: number, options: SusOptions): readonly SusFinding[] {
  const activeWithin = 2 * (options.tickSeconds ?? DEFAULT_TICK_SECONDS);
  const ages = ledgerAges(ledger, nowMs, options.anchorMs);
  const episodeStart = instantMs(ledger.subprocessSince);
  // A real command is running only while IT is seen: a footer-only look keeps its age (`foldLivenessSample`), but is no proof it still runs.
  const realAt = instantMs(ledger.lastRealChildAt);
  const realMissed =
    ledger.subprocessKey !== undefined && realAt !== undefined && nowMs - realAt > activeWithin * 1_000;
  const commandRunningNow = ages.subprocess <= activeWithin && episodeStart !== undefined && !realMissed;
  if (waitingOnOwner(options.turnState, commandRunningNow)) return [];
  const findings: SusFinding[] = [];
  // On a loaded host everything is slow: a command that looks wedged at 10 minutes may be fine at 28.
  const stretch = Math.max(1, options.loadFactor ?? 1);
  const thinkingSeconds = options.susThinkingSeconds * stretch;
  const subprocessSeconds = options.susSubprocessSeconds * stretch;
  // The harness says it is working right now ("esc to interrupt", its clock): a command it is waiting on is not a wedge to flag.
  const workedAt = instantMs(ledger.lastActiveWorkAt);
  const showsWork = workedAt !== undefined && nowMs - workedAt <= activeWithin * 1_000;
  // The harness's background-terminal footer, with no concrete command beside it, is shells at rest — not a command awaited, in any turn
  // state. A real child (a pid Terminals named) is never that, whatever footer is painted: it keeps the normal rule.
  const footerAt = instantMs(ledger.lastFooterOnlyAt);
  const backgroundAtRest =
    footerAt !== undefined && nowMs - footerAt <= activeWithin * 1_000 && (realAt === undefined || realAt < footerAt);
  // BOUNDED, NEVER FOR EVER: a visibly working command, or one left running after the turn, is waited out longer, up to a cap. The same
  // screen over the same live child for that long is a hung tool, whatever indicator the pane still paints.
  const patient = showsWork || options.turnState === 'your-turn';
  const quietLimit = patient
    ? Math.max(subprocessSeconds, Math.min(EXTENDED_QUIET_FACTOR * subprocessSeconds, EXTENDED_QUIET_CAP_SECONDS))
    : subprocessSeconds;

  const thinkingNow = ages.counterAdvance <= activeWithin;
  const tokensClimbing = ages.tokenAdvance <= activeWithin;
  const midTurn = options.turnState === undefined || options.turnState === 'working';
  const commandRuns = commandRunningNow && !backgroundAtRest;
  // Quiet is measured from the episode's start at the earliest: what moved before the command began says nothing about whether it is stuck.
  const commandSeconds = commandRuns ? Math.floor(Math.max(0, nowMs - episodeStart) / 1_000) : 0;
  const quietFor = Math.min(ages.transcript, ages.tokenAdvance, ages.meaningfulPane);
  const held = ledger.commandHeld === true;
  const isStuck = commandRuns && !held && commandSeconds >= quietLimit && quietFor >= quietLimit;
  // Beside a command it is a thought only when most of the quiet lies BEFORE that command: one that starts anew all the time. Such a one never
  // gets its first look, so a held command keeps the thought back for the longest wait between two looks more, and not for ever.
  const thoughtIsLong = commandRuns
    ? commandSeconds < quietFor / 2 &&
      quietFor >= Math.max(thinkingSeconds, quietLimit + (held ? LONGEST_LOOK_SECONDS : 0))
    : ages.transcript >= thinkingSeconds;
  if (midTurn && thinkingNow && !tokensClimbing && thoughtIsLong) {
    const forSeconds = Number.isFinite(ages.transcript) ? Math.floor(ages.transcript) : undefined;
    findings.push({
      kind: 'sus_thinking',
      forSeconds,
      detail: `the work indicator is active (duration climbing, tokens flat or absent) but the transcript has not grown for ${
        forSeconds === undefined ? 'the whole turn' : `${minutes(forSeconds)}m`
      }`,
    });
  }

  if (isStuck) {
    const background = options.turnState === 'your-turn' ? ' after its turn ended' : '';
    findings.push({
      kind: 'sus_subprocess',
      forSeconds: commandSeconds,
      detail: `a tool command has run for ${minutes(commandSeconds)}m${background} with nothing moving for ${minutes(
        Math.floor(Math.min(quietFor, commandSeconds)),
      )}m — no transcript growth, no token advance, no screen change beyond the spinner`,
    });
  }

  return findings;
}
