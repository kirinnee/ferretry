/**
 * APPROVAL IS THE ONLY WAY TO A SPAWN (probe-runner rule 1). A watch row is approved when the digest the owner approved is the
 * digest of the spec it holds NOW. `approvedWatch` is the one function that mints an `ApprovedWatch`, and the probe runner
 * takes nothing else, so no code path reaches a child process with a spec nobody approved. Pure.
 */
import { requestDigest } from '@ferretry/kernel/worker-db';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { type CallerGovernance, cap, describeGrantRefusal } from '@ferretry/core-gate/contract';
import type { WatchSpec } from '../../../contract/index.ts';
import type { LoopCaller } from '../caller.ts';

declare const approvedBrand: unique symbol;

/** A spec whose digest the owner approved, with the ferret it runs as. Only {@link approvedWatch} makes one. */
export interface ApprovedWatch {
  readonly [approvedBrand]: true;
  readonly task: string;
  readonly spec: WatchSpec;
  readonly lead: FerretId;
  /** The lead's work folder the approval was bound to, as resolved when it was checked: a launch uses exactly this one, or nothing runs. */
  readonly folder: string | undefined;
  /** The start of the watch the approval is for (its stored generation, which no other start of the task ever has). */
  readonly generation: number;
  /** The lead started it for itself, nobody said yes: its check runs without a credential, whatever `fy` would otherwise take itself for. */
  readonly alone: boolean;
}

/** The sha-256 of a spec alone: how an approval stored BEFORE the binding digest was written (it stays valid until its watch stops). */
export const specDigest = (spec: WatchSpec): string => requestDigest(spec);

/** What an approval is bound to besides the command: who runs it, where, and which start of the watch it was. */
export interface ApprovalBinding {
  readonly spec: WatchSpec;
  readonly lead: string;
  /** The lead's work folder as the probe will resolve it; `undefined` when it cannot be read (bound as such: a folder that becomes readable asks again). */
  readonly folder: string | undefined;
  readonly startedAt: number;
  /**
   * The stored generation of this start of the task: a counter every start raises and no row ever loses, so no two starts of one task
   * share it whatever the clock says. It is what makes the consent identity unique to the start the owner looked at.
   */
  readonly generation: number;
}

/**
 * The digest on the wire: what `fy watch show` prints, the owner's card shows and `/approve` must name. It binds the spec, the
 * lead it runs as, that lead's folder and the start of this watch, so the same command under another lead or folder, or a restart
 * of the watch, is a different thing to approve.
 */
export const bindingDigest = (binding: ApprovalBinding): string =>
  requestDigest({
    spec: binding.spec,
    lead: binding.lead,
    folder: binding.folder ?? null,
    startedAt: binding.startedAt,
    generation: binding.generation,
  });

export interface ApprovalFacts extends ApprovalBinding {
  readonly task: string;
  readonly state: string;
  readonly approvedDigest: string | null;
  readonly approvedBy?: string | null;
}

/** Whether a stored approval stands for this watch now: the binding digest, or (stored before it existed) the spec alone. */
export const approvalHolds = (facts: ApprovalFacts): boolean =>
  facts.approvedDigest !== null &&
  // A binding names a folder that can be read: an unreadable one is nothing a person could have approved.
  ((facts.folder !== undefined && facts.approvedDigest === bindingDigest(facts)) ||
    facts.approvedDigest === specDigest(facts.spec));

/**
 * The watch as approved, or `undefined` when it is not active, was never approved, or was approved as something else: another spec,
 * another lead, another folder (a lead's folder that moved asks again) or another start.
 */
export const approvedWatch = (row: ApprovalFacts): ApprovedWatch | undefined =>
  row.state === 'active' && approvalHolds(row)
    ? ({
        task: row.task,
        spec: row.spec,
        lead: row.lead as FerretId,
        folder: row.folder,
        generation: row.generation,
        alone: row.approvedBy === 'self',
      } as ApprovedWatch)
    : undefined;

/**
 * Whether a watch may START ALONE as far as its window goes: it has an end, and the end is ahead and within `days` days. A watch that runs for ever,
 * or longer, asks the owner once; one whose end has passed is over. Pure.
 */
export const endsWithin = (spec: WatchSpec, nowMs: number, days: number): boolean => {
  if (spec.window === 'forever') return false;
  const until = Date.parse(spec.window.until);
  return Number.isFinite(until) && until > nowMs && until <= nowMs + days * 24 * 60 * 60 * 1000;
};

/**
 * Whether the KIND of check may start without a yes at all. A command that names `gh` would meet the person's own GitHub client (a ferret's `gh` is Ferretry's,
 * with its own question), so it asks the owner once. Lexical on purpose and only a first line: the check also runs with a closed GitHub configuration, so a `gh` hidden
 * from this test finds no login. A `github` probe is a read through Ferretry's linked account: see `githubReader`.
 */
export const mayStartAlone = (spec: WatchSpec): boolean =>
  !(spec.probe.kind === 'command' && /(^|[^\w.-])gh(?![\w-])/u.test(spec.probe.target));

/** The one sentence a lead is given when its command names `gh` and so waits for the owner. */
export const GH_HINT =
  'This command asks the owner once. To start at once with no question, watch the checks of a pull request of this project with --probe github --target owner/repo#12.';

export const namesGh = (spec: WatchSpec): boolean => spec.probe.kind === 'command' && !mayStartAlone(spec);

/** Who is asking, as the route knows it: the server-derived caller and what the owner's grants say about them. */
export interface Asker {
  readonly caller: LoopCaller;
  readonly governance: CallerGovernance | undefined;
}

export type Approval = { readonly allowed: true } | { readonly allowed: false; readonly why: string };

const CONFIGURE = cap('fleet', 'configure');
const TERMINAL = cap('terminal', 'use');

/**
 * THE ONE QUESTION "MAY THIS ASKER APPROVE THIS SPEC?", asked by BOTH `start` (to store an approval at once) and `/approve`. A
 * watch RUNS A COMMAND AS THE LEAD, so approving is at least what starting a ferret is (`fleet.configure`), and for a probe that
 * runs a command or reads a file in the lead's folder it is also what a terminal is (`terminal.use`). Only a person: a ferret
 * never approves, and no governance read is no approval (a missing answer fails closed). A start that is not approvable is stored
 * waiting, and a --limited device can make one, but it never runs.
 */
export const mayApprove = (asker: Asker, spec: WatchSpec): Approval => {
  if (asker.caller.kind !== 'owner') return { allowed: false, why: 'only the owner approves a watch' };
  const demands = spec.probe.kind === 'command' || spec.probe.kind === 'file' ? [CONFIGURE, TERMINAL] : [CONFIGURE];
  for (const demand of demands) {
    const decision = asker.governance?.decide(demand) ?? { allowed: false, refusal: 'undetermined' as const };
    if (!decision.allowed)
      return {
        allowed: false,
        why: describeGrantRefusal(demand, decision.refusal as Exclude<typeof decision.refusal, 'granted'>, 'fy'),
      };
  }
  return { allowed: true };
};
