/**
 * TELLING THE LEAD, ONCE: the one place a Warden finding that a lead should hear is sent, deduplicated and routed.
 *
 * `lead-report.ts` makes the message; this sends it. The route is `lead.ts`'s: the live AUTONOMOUS ancestor receives one passive
 * inbox message through Mailbox’s live-lead route (never a revive or a deferred wake); when there is none — a top-level ferret, an interactive
 * lead (the owner's own chat, never typed into), a lead that is gone — the owner gets a QUIET notice on their agenda, never a
 * buzz on their phone.
 *
 * ONE MESSAGE PER FERRET AND CAUSE. Every cause has a key (`<ferret>:<kind>:<cause key>`: the death, the proposal's
 * episode and structured refusal, the move attempt). Attempts and masked reports are persisted before delivery.
 * Resolved receipts expire after a day; unresolved reports survive until reconciled, independently of action dedupe. A lead that was told and
 * has FINISHED since no longer reads it, so the cause is told again — to the next lead, else the owner — once more.
 * A message that could not be typed is journalled, falls back to the owner's quiet notice, and is remembered as tried:
 * a refusal that repeats every time is not retried every sweep.
 *
 * Action paths record the masked outbox only. A separate bounded drain delivers, outside the recording lock.
 * It never throws at the caller: telling is a courtesy that must not stop a revive or a move.
 */

import { createHash } from 'node:crypto';
import { isTerminalStatus } from './types.ts';
import {
  type LeadCause,
  NO_LEAD_TAIL,
  UNREAD_TAIL,
  buildLeadReport,
  leadMessage,
  leadOwnerNotice,
  leadReportKey,
} from './lead-report.ts';
import { leadGoneFrom, leadOf } from './lead.ts';
import { instantMs, isoFromMs } from './time.ts';
import type { WardenSessionView } from './types.ts';

/** How long a lead may leave a passive notice unread before the owner gets the quiet fallback. */
const LEAD_UNREAD_MS = 30 * 60_000;

/** At most this many "was it read?" questions per drain; they never spend the delivery budget. */
const MAX_PROBES = 8;

/** How long a resolved receipt is remembered. Pending and unresolved incidents survive until reconciliation. */
export const LEAD_TOLD_RETENTION_MS = 24 * 60 * 60_000;

/**
 * A report that goes to the LEAD and to nobody else (a standing permission prompt): with no live lead, or a send that fails, it stays
 * pending and is tried again every {@link LEAD_ONLY_RETRY_MS}, at most {@link LEAD_ONLY_TRIES} times, and is then recorded as unheard.
 * It never falls back to the owner's agenda, and an unread notice is never probed for one.
 */
const LEAD_ONLY_KINDS: ReadonlySet<string> = new Set(['lead_prompt_stuck', 'lead_ci_wait']);
const LEAD_ONLY_RETRY_MS = 5 * 60_000;
const LEAD_ONLY_TRIES = 6;
const leadOnly = (payload: { readonly anomalyKind: string }): boolean => LEAD_ONLY_KINDS.has(payload.anomalyKind);

/** Masked report retained for delivery recovery and handoff when its recipient finishes. */
interface LeadPayload {
  readonly sessionId: string;
  readonly message: string;
  readonly subject: string;
  readonly why: string;
  readonly sourceRef: string;
  readonly ownerItem?: string;
  readonly anomalyKind: string;
  readonly unresolved: boolean;
  readonly from?: string;
  readonly status?: string;
  readonly diedAt?: string;
  readonly still?: LeadStill;
  readonly sendId?: string;
}

/** The durable delivery attempt/receipt for an incident. */
interface LeadToldRecord {
  readonly at: string;
  readonly to: 'lead' | 'owner' | 'unsent';
  /** The lead that was typed, when `to` is `lead`: the cause is told again once that lead has finished. */
  readonly lead?: string;
  readonly pending?: true;
  /** A lead-only report: how many times its delivery has been tried, and when it was last tried. */
  readonly tries?: number;
  readonly last?: string;
  /** The lead has read this notice (a turn that landed carried it): it is never probed again. */
  readonly read?: true;
  /** The lead that was told and never read it: this report fell back to the owner's quiet notice because of that. */
  readonly unreadBy?: string;
  /** The report was dropped at delivery (what it said was no longer true, or could not be read): its cause may be told afresh. */
  readonly dropped?: true;
  readonly payload?: LeadPayload;
}

export type LeadToldMemory = Readonly<Record<string, LeadToldRecord>>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The memory as stored. Anything that is not a record of told causes reads as nothing told: the cause is told afresh. */
export function parseLeadToldMemory(raw: unknown): LeadToldMemory {
  if (!isRecord(raw)) return {};
  const memory: Record<string, LeadToldRecord> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (!isRecord(entry) || typeof entry.at !== 'string') continue;
    if (entry.to !== 'lead' && entry.to !== 'owner' && entry.to !== 'unsent') continue;
    const p = entry.payload;
    // 4044 stored a base report's `still` with no `kind`: that shape is a base report.
    const still =
      isRecord(p) && isRecord(p.still) && p.still.kind === undefined && typeof p.still.check === 'string'
        ? { ...p.still, kind: 'base' }
        : isRecord(p)
          ? p.still
          : undefined;
    const payload =
      isRecord(p) &&
      ['sessionId', 'message', 'subject', 'why', 'sourceRef', 'anomalyKind'].every(
        field => typeof p[field] === 'string',
      ) &&
      typeof p.unresolved === 'boolean' &&
      (p.from === undefined || typeof p.from === 'string') &&
      (still === undefined || isStill(still)) &&
      (p.sendId === undefined || typeof p.sendId === 'string')
        ? ({ ...p, ...(still === undefined ? {} : { still }) } as unknown as LeadPayload)
        : undefined;
    memory[key] = {
      at: entry.at,
      to: entry.to,
      ...(typeof entry.lead === 'string' ? { lead: entry.lead } : {}),
      ...(entry.pending === true ? { pending: true } : {}),
      ...(entry.read === true ? { read: true } : {}),
      ...(entry.dropped === true ? { dropped: true } : {}),
      ...(typeof entry.tries === 'number' && Number.isFinite(entry.tries) ? { tries: entry.tries } : {}),
      ...(typeof entry.last === 'string' ? { last: entry.last } : {}),
      ...(typeof entry.unreadBy === 'string' ? { unreadBy: entry.unreadBy } : {}),
      ...(payload === undefined ? {} : { payload }),
    };
  }
  return memory;
}

/**
 * A CI episode's row (the cause is a pull request's conflict, a hung check or a broken base) is the dedupe of its EPISODE: it
 * lives exactly as long as the episode, whatever its age, and goes only when the one that owns the episode says it ended ({@link WardenLeadTeller.end}).
 */
const episodeRow = (record: LeadToldRecord): boolean => record.payload?.anomalyKind === 'lead_ci_wait';

/** Recent resolved receipts, every CI episode's row, and all pending/unresolved incidents. Invalid timestamps are dropped. */
export function pruneLeadTold(memory: LeadToldMemory, nowMs: number): LeadToldMemory {
  return Object.fromEntries(
    Object.entries(memory).filter(([, record]) => {
      const at = instantMs(record.at);
      return (
        at !== undefined &&
        (record.pending === true ||
          record.payload?.unresolved === true ||
          episodeRow(record) ||
          nowMs - at < LEAD_TOLD_RETENTION_MS)
      );
    }),
  );
}

/**
 * What must still be true at the moment a report is delivered, read again then; otherwise it is dropped.
 * `base`: a check failing on THIS head of a base (a base that moved on, is green or cannot be read drops it).
 * `conflict`: a pull request whose THIS head still conflicts with no CI begun, and whose builder is still stopped (a moved head, CI
 * running, a builder live again or a read that did not answer drops it).
 */
export type LeadStill =
  | {
      readonly kind: 'base';
      readonly project: string;
      readonly repo: { readonly owner: string; readonly name: string };
      readonly base: string;
      /** The base head the report was written about. */
      readonly sha: string;
      readonly check: string;
    }
  | {
      readonly kind: 'conflict';
      readonly project: string;
      readonly repo: { readonly owner: string; readonly name: string };
      readonly pr: number;
      /** The pull request head the report was written about. */
      readonly sha: string;
      /** The stopped builder that held it. */
      readonly holder: string;
      /** The base branch the report quoted: a live base that differs drops it. */
      readonly base?: string;
    };

const isStill = (value: unknown): value is LeadStill =>
  isRecord(value) &&
  typeof value.project === 'string' &&
  isRecord(value.repo) &&
  typeof value.repo.owner === 'string' &&
  typeof value.repo.name === 'string' &&
  typeof value.sha === 'string' &&
  (value.kind === 'base'
    ? typeof value.base === 'string' && typeof value.check === 'string'
    : value.kind === 'conflict' &&
      Number.isSafeInteger(value.pr) &&
      typeof value.holder === 'string' &&
      (value.base === undefined || typeof value.base === 'string'));

/** What a service asks the teller to say. */
export interface LeadRequest {
  readonly sessionId: string;
  readonly cause: LeadCause;
  /** What tells this cause from a later one on the same ferret: the death key, the proposal's from→to, the attempt. */
  readonly causeKey: string;
  /** Legacy caller hint; never suppresses fallback without a verified ownerItem. */
  readonly ownerFallback?: boolean;
  /** Exact existing approval/notice for this incident, checked at delivery; a boolean alone is never coverage. */
  readonly ownerItem?: string;
  /** A committed answer replaces the earlier proposal, including a pending or handoff report. */
  readonly supersedesOwnerItem?: string;
  /** Checked at delivery, every attempt: not true (or not readable) then, the report is dropped and never sent. */
  readonly still?: LeadStill;
  /** The Mailbox id to send under, when the cause already has one (another route told the same episode): else one from the cause key. */
  readonly sendId?: string;
}

/** The quiet notice the owner gets when no ferret leads this one. */
interface LeadOwnerNotice {
  readonly sessionId: string;
  readonly sourceRef: string;
  readonly subject: string;
  readonly why: string;
}

export interface WardenLeadTellerPorts {
  /** The fleet as it is now, to find the lead. */
  fleet(): Promise<readonly WardenSessionView[]>;
  /** Store through Mailbox’s passive live-lead route using the incident’s id. Only a confirmed inbox receipt succeeds. */
  nudge(lead: string, message: string, sendId?: string): Promise<void>;
  /** Whether `still` holds right now, given the fleet as it is. Absent, failing or false: a report that carries one is dropped. */
  stillTrue?(still: LeadStill, fleet: readonly WardenSessionView[]): Promise<boolean>;
  /** Whether the lead has read a notice stored under `sendId`. Absent or failing counts as unknown: nothing falls back. */
  passiveRead?(lead: string, sendId: string): Promise<'read' | 'unread' | 'absent'>;
  /**
   * What Mailbox's OWN record says of the report stored under `sendId` for `lead`: `received` (a row exists), `never` (it
   * provably has none, or only a taken-back one). Absent or failing is `unknown`, and unknown counts as received: a report
   * Warden cannot prove was not delivered is assumed delivered, so it is never dropped, reopened or sent to anyone else.
   */
  received?(lead: string, sendId: string): Promise<'received' | 'never' | 'unknown'>;
  /** Vault masking at the notification boundary. A failure sends and stores nothing unmasked. */
  mask(text: string): Promise<string>;
  /** Whether the exact existing owner item still covers this incident. Unknown counts as absent. */
  ownerItemExists?(key: string): Promise<boolean>;
  /** A quiet notice for the owner. `rejected`: it was refused. Total. */
  noteOwner(notice: LeadOwnerNotice): Promise<'created' | 'unchanged' | 'refreshed' | 'rejected'>;
  /** What was told, kept in the Warden's state. */
  readonly memory: { read(): Promise<unknown>; write(memory: LeadToldMemory): Promise<void> };
  journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  nowMs(): number;
}

/** What the telling came to: typed to a lead, listed for the owner, already told, or told to nobody. */
export type LeadOutcome = 'lead' | 'owner' | 'already' | 'unsent' | 'pending' | 'unread';

/** The way a service reaches the teller: one request, nothing thrown. */
export type TellLead = (request: LeadRequest) => Promise<LeadOutcome>;

/**
 * Type one message to a lead through the ordinary send path, and journal who was told (or that they could not be).
 * The sweep's stuck-queue notices and this teller's reports share it, so a lead is told the same way whichever it is.
 * `true` when it was typed.
 */
export async function sendToLead(
  ports: Pick<WardenLeadTellerPorts, 'nudge' | 'journal'>,
  told: {
    readonly sessionId: string;
    readonly lead: string;
    readonly message: string;
    readonly anomalyKind: string;
    readonly sendId?: string;
  },
): Promise<boolean> {
  const { sessionId, lead, anomalyKind } = told;
  const typed = await ports.nudge(lead, told.message, told.sendId).then(
    () => true,
    () => false,
  );
  ports.journal.record(typed ? 'fleet.warden_lead_told' : 'fleet.warden_lead_unreached', {
    sessionId,
    lead,
    anomalyKind,
  });
  return typed;
}

/**
 * Whether a cause is tracked until it is resolved (reconciliation reads a ferret that is no longer dead, or a login that moved, as
 * resolved). A silent ferret is a plain notice: it is still running, so that reading would drop it before it was typed.
 */
const unresolvedCause = (cause: LeadCause): boolean =>
  cause.kind === 'died'
    ? cause.outcome.status === 'left'
    : cause.kind !== 'unanswered' &&
      cause.kind !== 'finished' &&
      cause.kind !== 'stop_unfinished' &&
      cause.kind !== 'prompt_stuck' &&
      cause.kind !== 'ci_wait';

/** What Mailbox's record of a send says: a row is received, none (or one that was taken back) is never. */
export const receiptOf = (record: { readonly fate?: string } | undefined): 'received' | 'never' =>
  record === undefined || record.fate === 'cancelled' ? 'never' : 'received';

/** The id one incident is stored under for one lead: a restart or a replay finds the same receipt, never a second one. */
const leadSendId = (key: string, lead: string): string =>
  'warden-lead-' +
  createHash('sha256')
    .update(JSON.stringify([key, lead]))
    .digest('hex');

/** A short stable word for a cause key, so each cause has its own notice on the owner's agenda. */
function wordOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export class WardenLeadTeller {
  /** Tellings run one at a time, so two paths seeing the same cause at once tell it once. */
  private chain: Promise<unknown> = Promise.resolve();
  private draining = false;
  /** Notices whose receipt is gone from the lead's ledger (`absent`): asked once, never again each drain. */
  private readonly absentProbes = new Set<string>();

  constructor(private readonly ports: WardenLeadTellerPorts) {}

  /** Record this cause in the durable outbox, once. No recipient I/O. Total. */
  async tell(request: LeadRequest): Promise<LeadOutcome> {
    const run = this.chain.then(() => this.once(request)).catch(() => this.unsent(request, 'delivery'));
    this.chain = run.catch(() => undefined);
    return await run;
  }

  private unsent(request: LeadRequest, why: string): LeadOutcome {
    this.ports.journal.record('fleet.warden_lead_unsent', {
      sessionId: request.sessionId,
      anomalyKind: `lead_${request.cause.kind}`,
      why,
    });
    return 'unsent';
  }

  private async once(request: LeadRequest): Promise<LeadOutcome> {
    const nowMs = this.ports.nowMs();
    let memory: LeadToldMemory;
    let fleet: readonly WardenSessionView[];
    try {
      memory = pruneLeadTold(parseLeadToldMemory(await this.ports.memory.read()), nowMs);
    } catch {
      // Without the memory the cause could be told every sweep: nothing is sent blind.
      return this.unsent(request, 'memory');
    }
    try {
      fleet = await this.ports.fleet();
    } catch {
      return this.unsent(request, 'fleet');
    }
    let safeCauseKey: string;
    try {
      safeCauseKey = await this.ports.mask(request.causeKey);
    } catch {
      return this.unsent(request, 'redaction');
    }
    const key = leadReportKey(
      request.sessionId,
      request.cause.kind,
      request.cause.kind === 'died' ? safeCauseKey : wordOf(request.causeKey),
    );
    const told = memory[key];
    if (told?.pending === true) return 'already';
    // Told already — unless it went to a lead that has finished since, who can no longer look.
    if (
      told !== undefined &&
      told.pending !== true &&
      (told.payload?.unresolved === false ||
        !(told.to === 'lead' && told.lead !== undefined && leadGoneFrom(fleet)(told.lead)))
    )
      return 'already';

    let payload: LeadPayload;
    try {
      const byId = new Map(fleet.map(session => [session.config.id, session]));
      const maskFields = async (fields: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> =>
        Object.fromEntries(
          await Promise.all(
            Object.entries(fields).map(async ([name, value]) => [
              name,
              typeof value === 'string'
                ? await this.ports.mask(value)
                : isRecord(value)
                  ? await maskFields(value)
                  : value,
            ]),
          ),
        );
      const cause = (await maskFields(request.cause)) as unknown as LeadCause;
      const report = buildLeadReport(
        { id: request.sessionId, name: byId.get(request.sessionId)?.config.teammate ?? request.sessionId },
        cause,
      );
      const notice = leadOwnerNotice(report);
      payload = {
        sessionId: request.sessionId,
        message: await this.ports.mask(leadMessage(report)),
        subject: await this.ports.mask(notice.subject),
        why: await this.ports.mask(notice.why),
        sourceRef: `warden-lead-report.${request.cause.kind}.${wordOf(request.causeKey).slice(0, 40)}`,
        ...(request.ownerItem === undefined ? {} : { ownerItem: request.ownerItem }),
        ...(request.still === undefined ? {} : { still: request.still }),
        ...(request.sendId === undefined ? {} : { sendId: request.sendId }),
        anomalyKind: `lead_${request.cause.kind}`,
        unresolved: unresolvedCause(request.cause),
        status: byId.get(request.sessionId)?.state.status,
        ...(request.cause.kind === 'died'
          ? { diedAt: request.cause.diedAt }
          : request.cause.kind === 'unanswered' ||
              request.cause.kind === 'finished' ||
              request.cause.kind === 'stop_unfinished' ||
              request.cause.kind === 'prompt_stuck' ||
              request.cause.kind === 'ci_wait'
            ? {}
            : { from: await this.ports.mask(request.cause.from) }),
      };
    } catch {
      return this.unsent(request, 'redaction');
    }
    // The action path records only. Recipient I/O runs exclusively in the separate bounded drain.
    if (request.supersedesOwnerItem !== undefined) {
      for (const [oldKey, old] of Object.entries(memory)) {
        if (old.payload?.ownerItem !== request.supersedesOwnerItem) continue;
        const { pending: _pending, ...settled } = old;
        memory = { ...memory, [oldKey]: { ...settled, payload: { ...old.payload, unresolved: false } } };
      }
    }
    try {
      await this.ports.memory.write({
        ...memory,
        [key]: { at: isoFromMs(nowMs), to: 'unsent', pending: true, payload },
      });
      return 'pending';
    } catch {
      return this.unsent(request, 'remember');
    }
  }

  /**
   * A report of this cause that was DROPPED at delivery is taken out, so the cause can be told afresh: `true` when there was one.
   * Pending, delivered and unknown causes are left alone (`false`). Never throws.
   */
  async reopen(sessionId: string, kind: LeadCause['kind'], causeKey: string): Promise<boolean> {
    const key = leadReportKey(sessionId, kind, wordOf(causeKey));
    const run = this.chain.then(async () => {
      const { [key]: record, ...rest } = parseLeadToldMemory(await this.ports.memory.read());
      if (record?.dropped !== true || record.pending === true) return false;
      // Dropped is a claim that nothing was delivered: Mailbox is asked again before the cause is told afresh.
      const sendId = record.payload?.sendId ?? (record.lead === undefined ? undefined : leadSendId(key, record.lead));
      if (record.lead !== undefined && sendId !== undefined && (await this.mayHaveLanded(record.lead, sendId))) {
        const { dropped: _dropped, ...told } = record;
        await this.ports.memory.write({ ...rest, [key]: { ...told, to: 'lead' } });
        return false;
      }
      await this.ports.memory.write(rest);
      return true;
    });
    this.chain = run.catch(() => undefined);
    return await run.catch(() => false);
  }

  /**
   * The episode of this cause is over: its rows are taken out, so the same words may be told again if it ever happens again. A row
   * whose delivery is still pending stays (its drain settles it) and the answer is `false`: the caller asks again. Never throws.
   */
  async end(kind: LeadCause['kind'], causeKey: string): Promise<boolean> {
    const sourceRef = `warden-lead-report.${kind}.${wordOf(causeKey).slice(0, 40)}`;
    const run = this.chain.then(async () => {
      const memory = parseLeadToldMemory(await this.ports.memory.read());
      const rows = Object.entries(memory).filter(([, record]) => record.payload?.sourceRef === sourceRef);
      const settled = rows.filter(([, record]) => record.pending !== true);
      if (settled.length > 0) {
        const gone = new Set(settled.map(([key]) => key));
        await this.ports.memory.write(Object.fromEntries(Object.entries(memory).filter(([key]) => !gone.has(key))));
      }
      return settled.length === rows.length;
    });
    this.chain = run.catch(() => undefined);
    return await run.catch(() => false);
  }

  /**
   * Whether Mailbox may already hold the report stored under `sendId` for `lead` (its own record, never Warden's row): anything but a
   * proof that it never did. Asked by whoever would tell the same episode to another recipient.
   */
  async holds(lead: string, sendId: string): Promise<boolean> {
    return await this.mayHaveLanded(lead, sendId);
  }

  /** Drain at most eight reports; a slow recipient never holds the recording lock or a remedy. */
  async reconcile(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      const keys = Object.keys(parseLeadToldMemory(await this.ports.memory.read()));
      // ONE read of the fleet for the whole drain, outside the chain: a remedy's tell queues behind nothing slow.
      const fleet = await this.ports.fleet();
      let budget = 8;
      let probes = MAX_PROBES;
      for (const key of keys) {
        if (budget === 0 && probes === 0) break;
        const plan = this.chain.then(async () => {
          let memory = pruneLeadTold(parseLeadToldMemory(await this.ports.memory.read()), this.ports.nowMs());
          const record = memory[key];
          const payload = record?.payload;
          if (record === undefined) return;
          if (payload === undefined) {
            // A pending row this code cannot read could never be delivered and would be skipped by every drain: dropped, and said so.
            if (record.pending === true) {
              const { [key]: _gone, ...rest } = memory;
              await this.ports.memory.write(rest);
              this.ports.journal.record('fleet.warden_lead_dropped', { why: 'undecodable' });
            }
            return;
          }
          const child = fleet.find(session => session.config.id === payload.sessionId);
          const resolved =
            child === undefined
              ? record.pending !== true
              : payload.from === undefined
                ? !isTerminalStatus(child.state.status) ||
                  (payload.diedAt !== undefined &&
                    child.state.finishedAt !== undefined &&
                    payload.diedAt !== child.state.finishedAt)
                : child.config.agent !== payload.from ||
                  (['rate_limited', 'budget_exceeded', 'login_ended'].includes(payload.status ?? '') &&
                    child.state.status !== payload.status);
          if (payload.unresolved && resolved) {
            const { pending: _pending, ...settled } = record;
            memory = { ...memory, [key]: { ...settled, payload: { ...payload, unresolved: false } } };
            await this.ports.memory.write(memory);
            return;
          }
          if (!payload.unresolved && record.pending !== true) return;
          // A lead-only report is tried again at a bounded pace, never every sweep.
          if (
            leadOnly(payload) &&
            record.pending === true &&
            this.ports.nowMs() - (instantMs(record.last) ?? 0) < LEAD_ONLY_RETRY_MS
          )
            return;
          const handedOff = record.to === 'lead' && record.lead !== undefined && leadGoneFrom(fleet)(record.lead);
          if (record.pending !== true && !handedOff) {
            // Told, and the lead is still there: has it READ the notice? Probed only for an incident still open.
            const waited = this.ports.nowMs() - (instantMs(record.at) ?? 0);
            return record.to === 'lead' &&
              !leadOnly(payload) &&
              record.read !== true &&
              record.lead !== undefined &&
              !this.absentProbes.has(`${key}:${record.lead}`) &&
              waited >= LEAD_UNREAD_MS &&
              this.ports.passiveRead !== undefined
              ? { payload, memory, probe: record.lead }
              : undefined;
          }
          return { payload, memory };
        });
        this.chain = plan.catch(() => undefined);
        const next = await plan;
        if (next === undefined) continue;
        if (next.probe !== undefined) {
          // A probe spends the PROBE budget, not the delivery budget: one drain asks at most MAX_PROBES questions.
          if (probes === 0) continue;
          probes--;
          const state = await this.ports
            .passiveRead?.(next.probe, leadSendId(key, next.probe))
            .catch((): 'failed' => 'failed');
          if (state === 'read') await this.markRead(key);
          if (state === 'absent') this.absentProbes.add(`${key}:${next.probe}`);
          if (state !== 'unread') continue;
        }
        if (budget === 0) continue;
        budget--;
        // One row whose delivery throws (a masking failure, say) never stops the rest of the drain; its attempt was written first.
        await this.deliver(key, next.payload, next.memory, fleet, next.probe).catch(() => {
          this.ports.journal.record('fleet.warden_lead_unsent', {
            sessionId: next.payload.sessionId,
            anomalyKind: next.payload.anomalyKind,
            why: 'delivery',
          });
        });
      }
    } catch {
      // The durable pending rows remain available to the next sweep.
    } finally {
      this.draining = false;
    }
  }

  /** The lead read this notice: remembered, so it is never probed again. */
  private async markRead(key: string): Promise<void> {
    const write = this.chain.then(async () => {
      const current = parseLeadToldMemory(await this.ports.memory.read());
      const existing = current[key];
      if (existing !== undefined) await this.ports.memory.write({ ...current, [key]: { ...existing, read: true } });
    });
    this.chain = write.catch(() => undefined);
    await write.catch(() => undefined);
  }

  /**
   * THE ONE QUESTION behind every path that would clear, overwrite, drop, reopen or re-target an attempted send: may Mailbox
   * already hold this report for `lead`? Only Mailbox's own record answers, never Warden's row. A committed receipt, an unreadable
   * answer, a failing or absent port and an unknown are all "told"; only a proof that Mailbox never had it (no row, or one taken
   * back) is not. The id is the incident's own, so one question covers every earlier attempt at this lead.
   */
  private async mayHaveLanded(lead: string, sendId: string): Promise<boolean> {
    const answer = await this.ports.received?.(lead, sendId).catch((): 'unknown' => 'unknown');
    return answer !== 'never';
  }

  /** The id this incident is stored under for `lead`. */
  private sendIdFor(key: string, payload: LeadPayload, lead: string): string {
    return payload.sendId ?? leadSendId(key, lead);
  }

  private async deliver(
    key: string,
    payload: LeadPayload,
    memory: LeadToldMemory,
    fleet: readonly WardenSessionView[],
    /** The lead that was told and never read it: this delivery is the owner's quiet fallback for that, nothing else. */
    unreadNow?: string,
  ): Promise<LeadOutcome> {
    const at = isoFromMs(this.ports.nowMs());
    const previous = memory[key];
    // A fallback whose write was interrupted keeps saying why it is one.
    const unreadBy = unreadNow ?? previous?.unreadBy;
    const lead =
      unreadBy !== undefined || (previous?.pending === true && previous.to === 'owner')
        ? undefined
        : leadOf(payload.sessionId, new Map(fleet.map(session => [session.config.id, session])));
    const remember = async (record: LeadToldRecord): Promise<boolean> => {
      try {
        const write = this.chain.then(async () => {
          const current = parseLeadToldMemory(await this.ports.memory.read());
          // A committed No may have superseded a report while its delivery was in flight.
          const existing = current[key];
          if (existing?.payload?.unresolved === false && existing.pending !== true) return false;
          await this.ports.memory.write({ ...current, [key]: record });
          return true;
        });
        this.chain = write.catch(() => undefined);
        return await write;
      } catch {
        this.ports.journal.record('fleet.warden_lead_unsent', {
          sessionId: payload.sessionId,
          anomalyKind: payload.anomalyKind,
          why: 'remember',
        });
        return false;
      }
    };
    // A lead-only report counts THIS attempt (its number and time) BEFORE any recipient I/O, so a crash in between respects the pace and
    // the cap on the next sweep; past the cap it is given up on, unheard, and nothing is sent.
    const attempt = leadOnly(payload) ? (previous?.tries ?? 0) + 1 : undefined;
    if (attempt !== undefined && attempt > LEAD_ONLY_TRIES) {
      this.ports.journal.record('fleet.warden_lead_unheard', {
        sessionId: payload.sessionId,
        anomalyKind: payload.anomalyKind,
        tries: String(attempt - 1),
      });
      await remember({ at, to: 'unsent', payload: { ...payload, unresolved: false } });
      return 'unsent';
    }
    const attempts = attempt === undefined ? {} : { tries: attempt, last: at };
    // The attempt is durable BEFORE the side effect. A crash retries the SAME Mailbox id, never a fresh send.
    // An interrupted write leaves a pending row whose send may have committed. Whatever this drain would do next (resend, re-check,
    // drop, fall back to the owner, wait for a lead that is not there) Mailbox's own record decides first, never the row.
    if (previous?.pending === true && previous.to === 'lead' && previous.lead !== undefined) {
      if (await this.mayHaveLanded(previous.lead, this.sendIdFor(key, payload, previous.lead))) {
        await remember({ at: previous.at, to: 'lead', lead: previous.lead, payload });
        return 'lead';
      }
    }
    if (lead !== undefined) {
      // A report that says something about the world is true when it is sent, or it is never sent: read again, not at the sweep that wrote it.
      if (payload.still !== undefined && !(await this.ports.stillTrue?.(payload.still, fleet).catch(() => false))) {
        this.ports.journal.record('fleet.warden_lead_dropped', {
          sessionId: payload.sessionId,
          anomalyKind: payload.anomalyKind,
        });
        await remember({
          at,
          to: 'unsent',
          dropped: true,
          ...(previous?.lead === undefined ? { lead } : { lead: previous.lead }),
          payload: { ...payload, unresolved: false },
        });
        return 'unsent';
      }
      if (!(await remember({ at, to: 'lead', lead, pending: true, ...attempts, payload }))) return 'unsent';
      const sendId = this.sendIdFor(key, payload, lead);
      const message = await this.ports.mask(payload.message);
      if (
        await sendToLead(this.ports, {
          sessionId: payload.sessionId,
          lead,
          message,
          anomalyKind: payload.anomalyKind,
          sendId,
        })
      ) {
        await remember({ at, to: 'lead', lead, payload });
        return 'lead';
      }
      // A send that reported a failure may still have committed (an error after Mailbox's append): it is cleared only when Mailbox
      // proves it never held it, and otherwise the lead stays told, never the next lead and never the owner.
      if (await this.mayHaveLanded(lead, sendId)) {
        await remember({ at, to: 'lead', lead, payload });
        return 'lead';
      }
    }
    // A lead-only report is kept for the lead: no live lead, or a send that failed, is another try later and never an owner item.
    if (leadOnly(payload)) {
      await remember({ at, to: 'unsent', pending: true, ...attempts, payload });
      return 'unsent';
    }
    // A caller's boolean is not evidence that the owner actually has an item for this exact cause. The notice's
    // stable sourceRef deduplicates it; every unreachable report gets a quiet fallback, including failed sends.
    const unread = unreadBy === undefined ? {} : { unreadBy };
    if (!(await remember({ at, to: 'owner', pending: true, ...unread, payload }))) return 'unsent';
    const covered =
      payload.ownerItem === undefined
        ? false
        : await this.ports.ownerItemExists?.(payload.ownerItem).catch(() => false);
    const written =
      covered === true
        ? 'unchanged'
        : await this.ports
            .noteOwner({
              sessionId: payload.sessionId,
              sourceRef: payload.sourceRef,
              subject: await this.ports.mask(payload.subject),
              why: await this.ports.mask(
                unreadBy === undefined
                  ? payload.why
                  : payload.why.includes(NO_LEAD_TAIL)
                    ? payload.why.replace(NO_LEAD_TAIL, UNREAD_TAIL)
                    : `${payload.why}\n${UNREAD_TAIL}`,
              ),
            })
            .catch((): 'rejected' => 'rejected');
    const to = written === 'rejected' ? 'unsent' : 'owner';
    const noted = unreadBy === undefined ? 'fleet.warden_lead_owner_noted' : 'fleet.warden_lead_unread';
    this.ports.journal.record(written === 'rejected' ? 'fleet.warden_lead_unsent' : noted, {
      sessionId: payload.sessionId,
      anomalyKind: payload.anomalyKind,
      ...(written === 'rejected' ? { why: 'owner_notice' } : {}),
    });
    await remember({ at, to, ...unread, payload });
    return to === 'owner' && unreadBy !== undefined ? 'unread' : to;
  }
}
