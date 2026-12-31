import type { NudgeDelivery } from '../../contract/ladder-state.ts';
/**
 * What a Warden decision DOES — the one place one turns into an act on a ferret.
 *
 * THE RULES, ALL ENFORCED HERE:
 *
 * - Two deciders act, through the same remedies and the same permissions: an assigned warden's verdict,
 *   and Jev as first responder when it is sure enough (`triage.ts` decides that; it reaches this module
 *   only as a {@link WardenVerdictAct} it already judged). Both are listed under Recent actions as who
 *   they are.
 * - Only the explicit `Verdict:` marker acts. The prose heuristics that index a report for reading
 *   carry no authority: a report that drifted off the template is shown, never executed.
 * - Each act is filtered by what the owner let the Warden do alone. An act that is not allowed is not
 *   dropped: it is HELD, which puts it in front of the owner as "the Warden recommends this".
 * - Stop is held unless the owner explicitly allowed it. It is never a default.
 *
 * Pure: the act itself is the caller's, through {@link WardenRemedyPort}.
 */

import { AGENT_ORIGIN, type LaunchOrigin } from '@ferretry/core-ferrets/contract';
import type { WardenActionKind, WardenMayActAlone } from './protocol.ts';
import type { WardenRecommendation, WardenVerdictKind } from './verdicts.ts';

/** A browser a leftover close left alone, by pid, and the closed reason why (Browsers' `LeftAloneWhy`, never text). */
export interface WardenLeftAlone {
  readonly pid: number;
  readonly why: string;
}

/**
 * Whether a close left a browser alone because ownership could not be proved (`not-proved`, `invalid-pid`). That is
 * the owner's business; `gone` and `tool-running` are a race with the browser or a tool, not an ownership question.
 */
export function leftAloneUnproved(leftAlone: readonly WardenLeftAlone[]): boolean {
  return leftAlone.some(browser => browser.why === 'not-proved' || browser.why === 'invalid-pid');
}

/** What one leftover close did: how many browsers closed, and each one left alone. */
export interface WardenLeftoverClose {
  readonly closed: number;
  readonly leftAlone: readonly WardenLeftAlone[];
}

/**
 * Who a Warden act is FOR when no person asked for it: the sweep and the auto-revive run unattended, so they are an
 * AGENT's launches and bind their folder under the state-home policy. A remedy always takes the origin of whatever asked
 * for it, so a person-triggered act would have to say so.
 */
export const WARDEN_SWEEP_ORIGIN: LaunchOrigin = AGENT_ORIGIN;

/** What Mailbox said of a typed message. */
export interface NudgeStatus {
  readonly state: NudgeDelivery;
  readonly provenAt?: string;
}
export interface NudgeReceipt {
  readonly delivered: boolean;
  readonly state?: NudgeDelivery;
  readonly sendId?: string;
  /** Why Mailbox did not type the message now (a person is typing, a dialog, a busy pane...): it holds it as an untyped send. Absent: it was typed. */
  readonly waitReason?: string;
}

/** What an interrupt did. */
interface InterruptResult {
  readonly pressed: boolean;
}

/** Carrying out a verdict. Each method throws when the act did not take. */
export interface WardenRemedyPort {
  /** `delivery` says the message is for a LEAD about its ferret: `live-lead` the passive notice, `lead` an ordinary one. One the owner chats with is told by `chat-leads.ts` either way. */
  nudge(sessionId: string, message: string, delivery?: 'live-lead' | 'lead' | 'lead-only'): Promise<void>;
  /**
   * The same nudge, answering what Mailbox said of it: `delivered` only when the message is already in the ferret (a receipt), and
   * its `sendId` so a later look can see a queued one land. The reflex's nudge goes this way: step 3 follows only a delivered one.
   */
  nudgeReceipt?(sessionId: string, message: string, sendId?: string): Promise<NudgeReceipt>;
  nudgeStatus?(sessionId: string, sendId: string): Promise<NudgeStatus>;
  handle?(sessionId: string): Promise<string | undefined>;
  /**
   * Resume the ferret. `message`, when given, is the turn it is handed instead of the resume domain's default
   * one: the Warden gives one only to a ferret with a focus card, naming the card (`focus-card.ts`).
   */
  resume(sessionId: string, message: string | undefined, origin: LaunchOrigin): Promise<void>;
  /** Relaunch a dead or frozen process with its conversation intact, even over a pane that looks alive. */
  restart(sessionId: string, message: string | undefined, origin: LaunchOrigin): Promise<void>;
  stop(sessionId: string, reason: string): Promise<void>;
  /**
   * Press the harness's stop key (Escape): the ferret's turn is cut short. The stuck ladder's third step. It answers whether
   * the key was REALLY pressed (`pressed: false`: the harness withheld it), and presses nothing at a pane that shows a
   * blocking prompt or a startup wait. Throws when it was refused.
   */
  interrupt(
    sessionId: string,
    only: { readonly launch: string; readonly confirm: () => Promise<boolean> },
  ): Promise<InterruptResult>;
  /**
   * Close the browsers a ferret launched that still run under its pane — the ferret itself untouched.
   * The process tree is read again at the moment of closing, and each browser re-proved just before its signal;
   * answers how many were closed and every one left alone (with why). Throws only when the pane could not be read.
   */
  closeLeftoverBrowsers(sessionId: string): Promise<WardenLeftoverClose>;
}

/** The act a verdict asks for, before the owner's permissions are applied. */
export type WardenVerdictAct =
  | {
      readonly action: Exclude<
        WardenActionKind,
        | 'bless'
        | 'failover'
        | 'close_leftover'
        | 'revive'
        | 'approve_command'
        | 'refuse_command'
        | 'interrupt'
        | 'dismiss_dialog'
      >;
      readonly reason: string;
    }
  | { readonly action: 'failover'; readonly reason: string; readonly agent: string };

const DEFAULT_REASONS: Readonly<
  Record<
    Exclude<
      WardenActionKind,
      'bless' | 'close_leftover' | 'revive' | 'approve_command' | 'refuse_command' | 'interrupt' | 'dismiss_dialog'
    >,
    string
  >
> = {
  nudge: 'it looks wedged but recoverable',
  resume: 'its turn died but the work should continue',
  restart: 'its process is dead or frozen',
  stop: 'it is burning time with no progress',
  failover: 'its login is out of quota',
};

/**
 * The act an explicit verdict asks for, or `undefined` for a verdict that asks for none.
 *
 * `structured` is the marker's verdict and nothing else. `MOVE (agent)` and `RESTART` are the acts no
 * verdict word names, so they are read from the recommendation line — but only alongside a marker that
 * is not a clear, and a move only when it names the account to move to.
 */
export function verdictAct(
  structured: WardenVerdictKind | undefined,
  recommendation: WardenRecommendation | undefined,
): WardenVerdictAct | undefined {
  if (structured === undefined) return undefined;
  const reason = (fallback: string): string =>
    recommendation?.reason !== undefined && recommendation.reason.trim() !== '' ? recommendation.reason : fallback;
  if (recommendation?.action === 'move' && recommendation.agent !== undefined && structured !== 'cleared')
    return { action: 'failover', agent: recommendation.agent, reason: reason(DEFAULT_REASONS.failover) };
  if (recommendation?.action === 'restart' && structured !== 'cleared')
    return { action: 'restart', reason: reason(DEFAULT_REASONS.restart) };
  switch (structured) {
    case 'nudged':
      return { action: 'nudge', reason: reason(DEFAULT_REASONS.nudge) };
    case 'revived':
      return { action: 'resume', reason: reason(DEFAULT_REASONS.resume) };
    case 'killed':
      return { action: 'stop', reason: reason(DEFAULT_REASONS.stop) };
    default:
      return undefined;
  }
}

/** Whether the owner let the Warden carry this act out alone. */
export function mayActAlone(act: WardenVerdictAct, permissions: WardenMayActAlone): boolean {
  return permissions[act.action];
}

const PAST: Readonly<Record<WardenVerdictAct['action'], string>> = {
  nudge: 'Nudged',
  resume: 'Resumed',
  restart: 'Restarted with its conversation intact',
  stop: 'Stopped',
  failover: 'Moved to another login',
};

const ASKS: Readonly<Record<WardenVerdictAct['action'], string>> = {
  nudge: 'The Warden recommends a nudge',
  resume: 'The Warden recommends resuming it',
  restart: 'The Warden recommends restarting it with its conversation intact',
  stop: 'The Warden recommends stopping it',
  failover: 'The Warden recommends moving it to another login',
};

/** The message a Jev nudge types into the ferret: the specific message Jev chose, in the Warden's voice. */
export function jevNudgeMessage(message: string): string {
  return `The Warden checked on you: ${message.trim()}`;
}

const JEV_DID: Readonly<Record<Exclude<WardenVerdictAct['action'], 'failover'>, string>> = {
  nudge: 'Jev nudged it',
  resume: 'Jev resumed it',
  restart: 'Jev restarted it with its conversation intact',
  stop: 'Jev stopped it',
};

const JEV_ASKS: Readonly<Record<WardenVerdictAct['action'], string>> = {
  nudge: 'Jev recommends a nudge',
  resume: 'Jev recommends resuming it',
  restart: 'Jev recommends restarting it with its conversation intact',
  stop: 'Jev recommends stopping it',
  failover: 'Jev recommends moving it to another login',
};

const sure = (confidence: number): string => `${Math.round(confidence * 100)}% sure`;

/** One plain sentence for the actions list about Jev's own act: what, how sure, and why. */
export function jevActDetail(
  action: WardenVerdictAct['action'],
  reason: string,
  confidence: number,
  outcome: 'done' | 'held' | 'failed',
  error?: string,
): string {
  const why = reason.trim().replace(/\.$/u, '');
  if (outcome === 'held') return `${JEV_ASKS[action]} (${sure(confidence)}): ${why}. It waits for you.`;
  const did = action === 'failover' ? 'Jev moved it to another login' : JEV_DID[action];
  if (outcome === 'done') return `${did} (${sure(confidence)}): ${why}.`;
  return `${did} — it did not take: ${error ?? 'the daemon refused it'}. The flag goes on to be looked at.`;
}

/** One plain sentence for the actions list: what happened, and why. */
export function wardenActDetail(act: WardenVerdictAct, outcome: 'done' | 'held' | 'failed', error?: string): string {
  const why = act.reason.trim().replace(/\.$/u, '');
  const target = act.action === 'failover' ? ` (${act.agent})` : '';
  if (outcome === 'done') return `${PAST[act.action]}${target}: ${why}.`;
  if (outcome === 'held') return `${ASKS[act.action]}${target}: ${why}. It waits for you.`;
  return `${PAST[act.action]}${target} did not take: ${error ?? 'the daemon refused it'}.`;
}
