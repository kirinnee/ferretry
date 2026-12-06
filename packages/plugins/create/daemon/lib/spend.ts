/**
 * The rules of spending, apart from any network: how much was spent today, whether this call may go, must ask, or is
 * refused, and the ask itself. The ask is the EXISTING owner path (Asks: an ask on the agenda, answered Approve or
 * Reject by the owner); Create raises it as the `create-spend` source and reads the owner's answer back. Nothing here
 * can spend: it says go, ask or refuse, and the caller does the one thing it says.
 */
import {
  type AskDraft,
  type AsksApi,
  type CloseReason,
  type EntryId,
  EntryIdSchema,
  type SourceKey,
} from '@ferretry/core-asks/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import {
  CREATE_SPEND_SOURCE,
  type MicroUsd,
  type ResolvedCreateConfig,
  SPEND_LEDGER,
  SPEND_DECISIONS,
  type SpendDecision,
  type SpendRecord,
  type SpendTool,
  usdWords,
} from '../../contract/index.ts';
import { holdsAny, requestStem, standingOf, type Standing } from './spend-holds.ts';
import { bindRecovery, readApproval, recoveryAnswer, recoveryState, showRecovery } from './spend-recovery.ts';

const MICRO = 1_000_000;

const SOURCE = CREATE_SPEND_SOURCE as SourceKey;
const decisionKey = (ferret: string, entry: string): string => JSON.stringify([ferret, entry]);

/** `YYYY-MM-DD` of an instant in an IANA zone. */
export function dayOf(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const part = (type: string): string => parts.find(each => each.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Everything the ledger adds up for one decision. */
export interface SpendFacts {
  readonly spentToday: MicroUsd;
  /** Gross reservations: an approval's next identity must never move backward when ANY reservation is refunded. */
  readonly receiptSequence: number;
}

export class SpendLedger {
  constructor(private readonly state: StatePort) {}

  async facts(day: string, request: string, ferret?: string): Promise<SpendFacts> {
    // A tail forgets old spends and makes their approvals reusable. Read every record, including after a restart.
    const { records, unreadable } = await this.state.records(SPEND_LEDGER);
    if (unreadable > 0) throw new Error('the creative spend history cannot be read, so nothing may be spent');
    // Refunds lower the money at risk, but never undo an approval's consumption.
    const sign = (record: SpendRecord): 1 | -1 => (record.refund === true ? -1 : 1);
    return {
      spentToday: records
        .filter(record => record.day === day)
        .reduce((sum, record) => sum + sign(record) * record.microUsd, 0),
      receiptSequence: records.filter(
        record =>
          record.request === request && record.refund !== true && (ferret === undefined || record.ferret === ferret),
      ).length,
    };
  }

  /** Every learned decision, including after restart and board archival. A failed read never grants permission. */
  async decisions(): Promise<ReadonlyMap<string, SpendDecision>> {
    const { records, unreadable } = await this.state.records(SPEND_DECISIONS);
    if (unreadable > 0) throw new Error('the creative approval history cannot be read, so nothing may be spent');
    return new Map(records.map(record => [decisionKey(record.ferret, record.entry), record]));
  }

  async remember(decision: SpendDecision): Promise<void> {
    await this.state.append(SPEND_DECISIONS, decision);
  }

  /** Where one ferret's request stands: held by a rejection, or asked and not yet answered. Read from the journal. */
  async standing(ferret: string, request: string): Promise<Standing> {
    return standingOf([...(await this.journal())], ferret, request);
  }

  /** The ferret ended: every rejection held against it is lifted (appended once, only when it held any). */
  async release(ferret: string): Promise<void> {
    if (holdsAny(await this.journal(), ferret))
      await this.remember({ ferret, entry: EntryIdSchema.parse('released'), attempt: 0, decision: 'released' });
  }

  private async journal(): Promise<readonly SpendDecision[]> {
    const { records, unreadable } = await this.state.records(SPEND_DECISIONS);
    if (unreadable > 0) throw new Error('the creative approval history cannot be read, so nothing may be spent');
    return records;
  }

  /** Reserves a spend BEFORE the run: money that may be billed is counted from the moment it is risked. */
  async record(entry: SpendRecord): Promise<void> {
    await this.state.append(SPEND_LEDGER, entry);
  }

  /** Gives a reservation back, after a run fal definitely did not bill. Appends; never rewrites the ledger. */
  async refund(entry: SpendRecord): Promise<void> {
    await this.state.append(SPEND_LEDGER, { ...entry, refund: true });
  }
}

export type SpendVerdict =
  | { readonly kind: 'go' }
  | { readonly kind: 'ask'; readonly threshold: MicroUsd }
  | { readonly kind: 'refuse'; readonly sentence: string };

/** The two limits, in order: the day's cap is a wall (nothing is asked), the per-call threshold is a question. */
export function judgeSpend(cost: MicroUsd, facts: SpendFacts, config: ResolvedCreateConfig): SpendVerdict {
  const cap = Math.round(config.limits.dailyUsd * MICRO);
  if (facts.spentToday + cost > cap)
    return {
      kind: 'refuse',
      sentence: `this would pass the daily limit of ${usdWords(cap)} for creative tools (${usdWords(facts.spentToday)} spent so far today, this call ${usdWords(cost)}). It resets at midnight in ${config.timeZone}; only the owner can raise the limit.`,
    };
  const threshold = askThreshold(config);
  return cost > threshold ? { kind: 'ask', threshold } : { kind: 'go' };
}

/** The price above which one call asks the owner. */
export const askThreshold = (config: ResolvedCreateConfig): MicroUsd => Math.round(config.limits.askAboveUsd * MICRO);

export type Approval =
  | { readonly kind: 'approved' }
  | { readonly kind: 'declined' }
  /** `held`: the owner rejected this request earlier, so it asks again whatever the price. */
  | { readonly kind: 'waiting'; readonly ask: string; readonly held?: true }
  | { readonly kind: 'renewed'; readonly ask: string; readonly why: ClosedWhy }
  /** A terminal decision without approval. Rejections and dismissals are never renewed. */
  | { readonly kind: 'closed'; readonly ask: string; readonly why: ClosedWhy }
  | { readonly kind: 'unavailable'; readonly sentence: string };

/** Why an ask ended with no approval: the daemon's own close reasons, plus `gone` (its item could not be read) and `unknown`. */
export type ClosedWhy = CloseReason | 'gone' | 'unknown';

/** What this plugin asks of Asks. */
export type SpendAsks = Pick<
  AsksApi,
  'raise' | 'answers' | 'get' | 'snapshots' | 'standing' | 'close' | 'ownerAnswerBarrier'
>;

export interface AskDetails {
  readonly tool: SpendTool;
  readonly ferret: string;
  readonly request: string;
  readonly receiptSequence: number;
  readonly cost: MicroUsd;
  readonly model: string;
  /** What is being bought, in the owner's words: `one picture`, `a voiceover`. */
  readonly what: string;
  readonly threshold: MicroUsd;
  /** `Prompt` or `Text`: the heading over the ferret's own words. */
  readonly promptLabel: string;
  /** The ferret's own words for it, shown so the owner knows what they are paying for. */
  readonly prompt: string;
  /** The price is under the ask threshold: only a standing rejection of this request makes it ask (and then at any price). */
  readonly below?: true;
}

const PROMPT_SHOWN = 400;

/**
 * The owner's say on one dear call. The ask is named by (ferret, request, gross reservations, the price
 * asked, renewal), so a ferret that asks again finds the same ask, an answered ask is spent by the one call it approved, the same
 * words asked for a second time ask a second time, and an approval holds only up to the price it was given for: a live
 * price above it asks again, one at or below it goes through.
 */
export async function approvalFor(asks: SpendAsks, details: AskDetails, ledger: SpendLedger): Promise<Approval> {
  // Asks obligations are globally keyed by (source, entry), even across different boards.
  const stem = requestStem(details.ferret, details.request);
  const prefix = `${stem}${details.receiptSequence}-`;
  const entry = EntryIdSchema.safeParse(`${prefix}${details.cost}`);
  if (!entry.success) return { kind: 'unavailable', sentence: 'the approval could not be named, so nothing was sent' };
  const shown = details.prompt.length > PROMPT_SHOWN ? `${details.prompt.slice(0, PROMPT_SHOWN - 1)}…` : details.prompt;
  let draft: AskDraft = {
    source: SOURCE,
    ref: { tool: details.tool, request: details.request },
    entry: entry.data as EntryId,
    kind: 'permission',
    subject: `Spend ${usdWords(details.cost)} on ${details.what} (${details.model})?`,
    why: `A ferret asked for ${details.what} that costs ${usdWords(details.cost)}, over your ${usdWords(details.threshold)} limit for one creative call. Nothing is spent until you approve.`,
    howToResolve:
      'Approve to let the ferret make it, or reject to refuse. Approving spends once; asking again asks again.',
    context: `${details.promptLabel}:\n${shown}`,
    raisedBy: { kind: 'daemon' },
    ferret: details.ferret,
    blocking: true,
  };
  const draftFor = (attempt: number, base: EntryId = entry.data): AskDraft => {
    // A lost initial receipt may be reconciled by a retry at another price. Keep the ask's original
    // amount: its entry is the upper bound an eventual approval can authorize.
    const price = usdWords(Number(base.slice(base.lastIndexOf('-') + 1)));
    return {
      ...draft,
      subject: draft.subject.replace(usdWords(details.cost), price),
      why: draft.why.replace(usdWords(details.cost), price),
      entry: EntryIdSchema.parse(attempt === 0 ? base : `${base}-r${attempt}`),
    };
  };
  try {
    const decisions = new Map(await ledger.decisions());
    const knownAt = (entry: string): SpendDecision | undefined => decisions.get(decisionKey(details.ferret, entry));
    const remember = async (record: SpendDecision): Promise<void> => {
      const key = decisionKey(record.ferret, record.entry);
      if (JSON.stringify(decisions.get(key)) === JSON.stringify(record)) return;
      await ledger.remember(record);
      decisions.set(key, record);
    };
    const cancel = async (record: SpendDecision): Promise<void> =>
      remember({
        ...record,
        ask: record.ask ?? record.predecessor,
        decision: 'declined',
        answeredAt: undefined,
        answerSequence: undefined,
        learnedAt: undefined,
        ...(await recoveryAnswer(asks, record)),
      });
    // Cancellation wins over a late approval, including after restart and across successor generations.
    for (let record of decisions.values()) {
      if (
        record.ferret !== details.ferret ||
        !record.entry.startsWith(stem) ||
        record.recovery === undefined ||
        record.decision === 'declined'
      )
        continue;
      record = await bindRecovery(asks, draft, record, remember);
      if (record.recovery === undefined) continue;
      const state = await recoveryState(asks, record);
      if (state === 'cleared') {
        await remember({ ...record, recovery: undefined });
        continue;
      }
      if (state === 'unavailable' || state === 'unbound') return await showRecovery(asks, draft, record, remember);
      if (state === 'cancelled') await cancel(record);
    }
    // A rejection holds across ALL receipts; an approval covers only its own, still-unspent receipt.
    let all: Awaited<ReturnType<SpendAsks['answers']>>;
    try {
      all = await asks.answers({ source: SOURCE });
    } catch (error) {
      const pending = [...decisions.values()].find(
        record => record.ferret === details.ferret && record.entry.startsWith(stem) && record.decision === 'pending',
      );
      if (pending !== undefined) return await showRecovery(asks, draft, pending, remember);
      throw error;
    }
    for (const answer of [...all].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
      if (!answer.entry.startsWith(stem)) continue;
      if (answer.effect === 'approve' && !answer.entry.startsWith(prefix)) continue;
      const parsed = /^(\d+-\d+)(?:-r(\d+))?$/u.exec(answer.entry.slice(stem.length));
      if (parsed === null) continue;
      const base = EntryIdSchema.parse(stem + parsed[1]);
      const attempt = Number(parsed[2] ?? 0);
      const known = knownAt(base);
      if (known?.decision === 'declined' || known?.decision === 'closed') continue;
      // Once renewed, only the successor can authorize the call; late answers to its predecessor do not.
      if (attempt !== (known?.attempt ?? 0)) continue;
      // A daemon ask about a child lands on its lineage home. Match BOTH parts of the returned
      // ref, never the requester or the entry alone: another board can contain the same entry/id.
      const landed = known?.ask ?? (await asks.raise(draftFor(attempt, base)));
      if (answer.ferret !== landed.ferret || answer.ask !== landed.id) continue;
      if (known?.recovery !== undefined) {
        // Only a verified matching answer can retire the owner's cancel action. Re-check both sides
        // of the close so an owner cancellation during the answer read or retirement still wins.
        let state = await recoveryState(asks, known);
        if (state === 'open') {
          await asks.close(known.recovery.ask!, 'superseded');
          state = await recoveryState(asks, known);
        }
        if (state === 'cancelled') {
          await cancel(known);
          continue;
        }
        if (state !== 'cleared') return await showRecovery(asks, draft, known, remember);
        await remember({ ...known, recovery: undefined });
      }
      await remember({
        ferret: details.ferret,
        entry: base,
        attempt,
        ask: landed,
        decision: answer.effect === 'approve' ? 'approved' : 'declined',
        answeredAt: answer.at,
        ...(answer.sequence === undefined ? {} : { answerSequence: answer.sequence }),
      });
    }
    // An unread answer may have disappeared with its board. Preserve that uncertainty as a durable
    // hold before considering cheaper calls or older approvals; only a fresh owner answer can clear it.
    for (let record of decisions.values()) {
      if (record.ferret !== details.ferret || !record.entry.startsWith(stem) || record.decision !== 'pending') continue;
      // An initial raise may have committed without returning its receipt. Reconcile its deterministic
      // name before the threshold, including when retrying at a different price.
      const ref = record.ask ?? record.predecessor ?? (await asks.raise(draftFor(record.attempt, record.entry)));
      if (record.ask === undefined && record.predecessor === undefined) {
        record = { ...record, ask: ref };
        await remember(record);
      }
      const pending = await readApproval(asks, ref);
      if (pending === 'unavailable') return await showRecovery(asks, draft, record, remember);
      if (pending?.state === 'open') continue;
      // A known daemon closure at any price leaves the normal threshold/renewal policy in effect.
      if (pending?.state === 'closed' && pending.closedAs !== undefined) continue;
      // An answer committed after the bulk read has no learned receipt yet. Recover before any auto-approval.
      if (pending !== undefined) return await showRecovery(asks, draft, record, remember);
      await remember({
        ...record,
        ask: record.ask ?? record.predecessor,
        decision: 'declined',
        why: 'gone',
        ...(asks.ownerAnswerBarrier === undefined ? {} : { answerSequence: await asks.ownerAnswerBarrier() }),
      });
    }
    // A rejection (or cancel) of this request holds at ANY price, checked before the threshold or an older approval.
    const { held } = await ledger.standing(details.ferret, details.request);
    if (details.below === true && !held) return { kind: 'approved' };
    if (held)
      draft = {
        ...draft,
        why: `A ferret asked again for ${details.what} at ${usdWords(details.cost)}. You rejected this same request earlier, so it asks again at any price. Nothing is spent until you approve.`,
      };
    const current = knownAt(entry.data);
    if (current?.decision === 'declined' && current.why !== 'gone') return { kind: 'declined' };
    if (current?.decision === 'closed') return { kind: 'closed', ask: current.ask!.id, why: current.why ?? 'unknown' };
    const covered = [...decisions.values()].some(
      record =>
        !held &&
        record.decision === 'approved' &&
        record.ferret === details.ferret &&
        record.entry.startsWith(prefix) &&
        Number(record.entry.slice(prefix.length)) >= details.cost,
    );
    if (covered) return { kind: 'approved' };
    const attempt = current?.attempt ?? 0;
    // Persist the initial obligation before raise too: losing its receipt must never lose a rejection.
    if (current === undefined)
      await remember({ ferret: details.ferret, entry: entry.data, attempt, decision: 'pending' });
    const raised = current?.ask ?? (await asks.raise(draftFor(attempt)));
    if (current === undefined || (current.decision === 'pending' && current.ask === undefined))
      await remember({
        ...current,
        ferret: details.ferret,
        entry: entry.data,
        attempt,
        decision: 'pending',
        ask: raised,
      });
    const now = await readApproval(asks, raised);
    const recover = () =>
      showRecovery(
        asks,
        draft,
        { ...current, ferret: details.ferret, entry: entry.data, attempt, ask: raised, decision: 'pending' },
        remember,
      );
    if (now === 'unavailable') return await recover();
    if (now?.state === 'open')
      return current?.why === undefined
        ? { kind: 'waiting', ask: raised.id, ...(held ? { held: true as const } : {}) }
        : { kind: 'renewed', ask: raised.id, why: current.why };
    // The answer list and item read can race or one board read can fail. An answered item without its
    // receipt cannot authorize spending and must not be remembered as a terminal refusal.
    if (now?.state === 'answered') return await recover();
    const why = now?.closedAs ?? (now === undefined ? 'gone' : 'unknown');
    if (why === 'dismissed' || why === 'answered' || why === 'unknown') {
      await remember({ ferret: details.ferret, entry: entry.data, attempt, ask: raised, decision: 'closed', why });
      return { kind: 'closed', ask: raised.id, why };
    }
    const successor: SpendDecision = {
      ferret: details.ferret,
      entry: entry.data,
      attempt: attempt + 1,
      decision: 'pending',
      predecessor: raised,
      ...(current?.recovery === undefined ? {} : { recovery: current.recovery }),
      why,
    };
    // Write the deterministic successor name BEFORE raising it: a crash/retry still raises the same ask.
    await remember(successor);
    const fresh = await asks.raise(draftFor(successor.attempt));
    await remember({ ...successor, ask: fresh });
    return { kind: 'renewed', ask: fresh.id, why };
  } catch (error) {
    return {
      kind: 'unavailable',
      sentence: `the owner could not be asked (${error instanceof Error ? error.message : 'the agenda refused'}), so nothing was sent`,
    };
  }
}
