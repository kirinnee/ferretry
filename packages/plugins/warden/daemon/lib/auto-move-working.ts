/**
 * Move a WORKING ferret before its login is cut off: from `autoMove.nearLimitWorkingPercent` on (98; 100 turns it off), at its next
 * break between two steps. The resting ferret's rule (`auto-move-near.ts`, 95) asks for the end of the turn, and a ferret that
 * works for hours has none before the limit.
 *
 * - WHO: a live ferret in the middle of a turn whose login's fullest window is used at or over that percent.
 * - WHEN: at a break (`step-break.ts`), never while a tool call is unanswered. The break is READ, nobody asks the model to stop: a
 *   message could be ignored, and a turn it ends reads as "finished" to whoever waits for the ferret.
 * - HOW: the move itself is the cut. Ferrets lets the pane go and resumes the conversation on the other login in one act, told that it
 *   was in the middle of its turn and goes on where it was. So there is no moment in which the ferret rests, and nothing to undo when
 *   the move is refused: it was never touched. The break is read AGAIN as the last thing before the pane goes ({@link BreakPassedError}).
 * - WHERE TO, and every hold: the resting rule's, unchanged (`nearTargets`, `nearHold`), and no message on its way to the ferret: one
 *   typed into the pane and not yet in the transcript would go with the pane.
 * - No break before the limit: the limit's own rule takes it.
 *
 * A round ({@link WorkingMoves.round}) begins every {@link WORKING_ROUND_EVERY_MS}, because the sweep's two minutes are longer than the
 * last two percent of a busy login. It reads the logins' own list first (no request to a maker) and ends there when none is that full; a
 * login can be full for days, so the facts are read only when a WORKING ferret stands on one.
 */
import type { AutoMoveSubject } from './auto-move.ts';
import { isWardenWork, moveTriggers, runtimeNamed, subjectOf } from './auto-move.ts';
import { nearSourceReadingOf } from './auto-move-near.ts';
import type { FleetRuntimeView, PackFleetFacts } from './foreign.ts';
import type { FleetCredentialView } from './foreign-pack.ts';
import { MovePreflightRefusal } from './move-retry.ts';
import type { WardenConfig } from './protocol.ts';
import { instantMs } from './time.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** The share of its fullest window a login may have used before its working ferrets are moved off it. */
const DEFAULT_NEAR_LIMIT_WORKING_PERCENT = 98;

/** How often a round begins. */
export const WORKING_ROUND_EVERY_MS = 15_000;
/** How long one round waits for the breaks of the ferrets it found, and how often it looks. */
const WORKING_ROUND_MS = 12_000;
const BREAK_LOOK_MS = 1_000;

/** `autoMove.nearLimitWorkingPercent`, or the default while a settings file or a test does not carry it. */
export function nearLimitWorkingPercentOf(autoMove: object): number {
  const value = (autoMove as { readonly nearLimitWorkingPercent?: unknown }).nearLimitWorkingPercent;
  return typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_NEAR_LIMIT_WORKING_PERCENT;
}

const nearLimitWorkingOn = (config: WardenConfig): boolean =>
  nearLimitWorkingPercentOf(config.autoMove) < 100 && moveTriggers(config).has('rate_limited');

/** A live ferret in the middle of a turn that is no Warden and not on a limit already. */
function workingCandidate(view: WardenSessionView): boolean {
  const { status, turnState } = view.state;
  return turnState === 'working' && !isTerminalStatus(status) && status !== 'rate_limited' && !isWardenWork(view);
}

/** The working ferrets whose login is that full. */
export function workingNearSubjects(
  fleet: readonly WardenSessionView[],
  config: WardenConfig,
  facts: PackFleetFacts,
): readonly AutoMoveSubject[] {
  if (!nearLimitWorkingOn(config)) return [];
  const percent = nearLimitWorkingPercentOf(config.autoMove);
  return fleet.flatMap(view => {
    if (!workingCandidate(view)) return [];
    const subject = subjectOf(view, 'rate_limited');
    if (subject === undefined) return [];
    const own = facts.runtimes.find(runtime => runtimeNamed(runtime, subject.agent));
    const near = own === undefined ? undefined : nearSourceReadingOf(own, facts);
    return near !== undefined && near.usedPercent >= percent ? [{ ...subject, near, working: true as const }] : [];
  });
}

/**
 * The logins used at or over `percent` in a window that has not reset: the cheap question a round begins with. A window only fills until
 * its reset, so an old number counts. (Which ferret stands on one, and how, is judged afterwards from the facts.)
 */
export function loginsUsed(
  logins: readonly { readonly id: string; readonly usage?: unknown }[],
  percent: number,
  nowMs: number,
): ReadonlySet<string> {
  const full = logins.filter(({ usage }) => {
    const { fiveHour, weekly, provider } = (usage ?? {}) as Partial<FleetCredentialView['usage']>;
    return [fiveHour, weekly, ...(provider?.windows ?? [])].some(
      window => (window?.usedPercent ?? 0) >= percent && (instantMs(window?.resetsAt) ?? Infinity) > nowMs,
    );
  });
  return new Set(full.map(login => login.id));
}

/** The break was over when the pane was about to go: nothing was touched, and the next break is waited for. */
export class BreakPassedError extends MovePreflightRefusal {
  constructor() {
    super({ code: 'refused', reason: 'it had begun its next step' });
  }
}

/** What the ferret is told, before Ferrets' own words about the turn that was cut. */
export const workingMoveNote = (from: string, to: string, because: string): string =>
  `Ferretry's Warden moved you from ${from} to ${to} between two steps because ${because}. Every step you had finished is in your conversation: do none of them again, and go on with your task where you were.`;

export interface WorkingMovesPorts {
  config(): Promise<WardenConfig>;
  fleet(): Promise<readonly WardenSessionView[]>;
  /** The runtimes whose login is used at or over `percent`, by the lists Logins and Runtimes keep: asks no maker. */
  runtimesAt(percent: number): Promise<readonly Pick<FleetRuntimeView, 'name' | 'wrapper'>[]>;
  facts(): Promise<PackFleetFacts>;
  /** Whether the ferret stands between two steps now. */
  atBreak(sessionId: string): Promise<boolean>;
  /** Tries the move now; `wait`: not at this moment, look again at its next break. */
  tryMove(subject: AutoMoveSubject, config: WardenConfig): Promise<'moved' | 'stays' | 'wait'>;
  /** A new round of moves begins: one ferret for each target in it. */
  begin(): Promise<void>;
  nowMs(): number;
  sleep(ms: number): Promise<void>;
  record(type: string, data: Readonly<Record<string, unknown>>): void;
}

export class WorkingMoves {
  #running = false;

  constructor(private readonly ports: WorkingMovesPorts) {}

  /** One round. Never throws, and never two at once. */
  async round(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      await this.#round();
    } catch (error) {
      this.ports.record('fleet.warden_working_move_unread', {
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.#running = false;
    }
  }

  async #round(): Promise<void> {
    const { ports } = this;
    const config = await ports.config();
    if (!nearLimitWorkingOn(config)) return;
    const full = await ports.runtimesAt(nearLimitWorkingPercentOf(config.autoMove));
    if (full.length === 0) return;
    const fleet = await ports.fleet();
    const standsOnOne = ({ config: { agent } }: WardenSessionView): boolean =>
      agent !== undefined && full.some(runtime => runtimeNamed(runtime, agent));
    if (!fleet.some(view => workingCandidate(view) && standsOnOne(view))) return;
    let waiting = workingNearSubjects(fleet, config, await ports.facts());
    if (waiting.length === 0) return;
    await ports.begin();
    const until = ports.nowMs() + WORKING_ROUND_MS;
    while (waiting.length > 0) {
      const still: AutoMoveSubject[] = [];
      for (const subject of waiting) {
        const atBreak = await ports.atBreak(subject.id).catch(() => false);
        if (!atBreak || (await ports.tryMove(subject, config)) === 'wait') still.push(subject);
      }
      waiting = still;
      if (waiting.length === 0 || ports.nowMs() + BREAK_LOOK_MS > until) return;
      await ports.sleep(BREAK_LOOK_MS);
    }
  }
}
