/**
 * TELLING THE LEAD, ONCE: the one place a Warden finding that a lead should hear is sent, deduplicated and routed.
 *
 * `lead-report.ts` makes the message; this sends it. The route is `lead.ts`'s: the live AUTONOMOUS ancestor is typed one
 * ordinary message (the same send path every Warden nudge takes); when there is none — a top-level ferret, an interactive
 * lead (the owner's own chat, never typed into), a lead that is gone — the owner gets a QUIET notice on their agenda, never a
 * buzz on their phone.
 *
 * ONE MESSAGE PER FERRET AND CAUSE. Every cause has a key (`<ferret>:<kind>:<cause key>`: the death, the proposal's
 * from→to, the move attempt). The key is remembered in the Warden's state, and pruned after a day like a revive refusal,
 * so the same death seen every sweep is told once, and a new death (a new `diedAt`) is told again. A lead that was told and
 * has FINISHED since no longer reads it, so the cause is told again — to the next lead, else the owner — once more.
 * A message that could not be typed is journalled, falls back to the owner's quiet notice, and is remembered as tried:
 * a refusal that repeats every time is not retried every sweep.
 *
 * It never throws at the caller: telling is a courtesy that must not stop a revive or a move.
 */

import { type LeadCause, buildLeadReport, leadMessage, leadOwnerNotice, leadReportKey } from './lead-report.ts';
import { leadGoneFrom, leadOf } from './lead.ts';
import { instantMs, isoFromMs } from './time.ts';
import type { WardenSessionView } from './types.ts';

/** How long a told cause is remembered: like a revive refusal, a day. */
export const LEAD_TOLD_RETENTION_MS = 24 * 60 * 60_000;

/** Where a cause was last told. `owner` also stands for "left to the list Logins keeps"; `unsent` for "could not be told". */
interface LeadToldRecord {
  readonly at: string;
  readonly to: 'lead' | 'owner' | 'unsent';
  /** The lead that was typed, when `to` is `lead`: the cause is told again once that lead has finished. */
  readonly lead?: string;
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
    memory[key] = { at: entry.at, to: entry.to, ...(typeof entry.lead === 'string' ? { lead: entry.lead } : {}) };
  }
  return memory;
}

/** What was told within the last day. A record with no readable time is dropped. */
export function pruneLeadTold(memory: LeadToldMemory, nowMs: number): LeadToldMemory {
  return Object.fromEntries(
    Object.entries(memory).filter(([, record]) => {
      const at = instantMs(record.at);
      return at !== undefined && nowMs - at < LEAD_TOLD_RETENTION_MS;
    }),
  );
}

/** What a service asks the teller to say. */
export interface LeadRequest {
  readonly sessionId: string;
  readonly cause: LeadCause;
  /** What tells this cause from a later one on the same ferret: the death key, the proposal's from→to, the attempt. */
  readonly causeKey: string;
  /**
   * `false` when nobody leads the ferret and the owner already has an item for it (a login's end is ONE item for the whole login,
   * never one per ferret): then only a lead is told.
   */
  readonly ownerFallback?: boolean;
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
  /** Type one message to a ferret, the ordinary send path. Throws when it could not be typed. */
  nudge(lead: string, message: string): Promise<void>;
  /** A quiet notice for the owner. `rejected`: it was refused. Total. */
  noteOwner(notice: LeadOwnerNotice): Promise<'created' | 'unchanged' | 'refreshed' | 'rejected'>;
  /** What was told, kept in the Warden's state. */
  readonly memory: { read(): Promise<unknown>; write(memory: LeadToldMemory): Promise<void> };
  journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  nowMs(): number;
}

/** What the telling came to: typed to a lead, listed for the owner, already told, or told to nobody. */
export type LeadOutcome = 'lead' | 'owner' | 'already' | 'unsent';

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
  },
): Promise<boolean> {
  const { sessionId, lead, anomalyKind } = told;
  const typed = await ports.nudge(lead, told.message).then(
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

/** A short stable word for a cause key, so each cause has its own notice on the owner's agenda. */
function wordOf(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

export class WardenLeadTeller {
  /** Tellings run one at a time, so two paths seeing the same cause at once tell it once. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly ports: WardenLeadTellerPorts) {}

  /** Tell the lead (or the owner, quietly) about this cause, once. Total. */
  async tell(request: LeadRequest): Promise<LeadOutcome> {
    const run = this.chain.then(() => this.once(request));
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
    const key = leadReportKey(request.sessionId, request.cause.kind, request.causeKey);
    const told = memory[key];
    // Told already — unless it went to a lead that has finished since, who can no longer look.
    if (told !== undefined && !(told.to === 'lead' && told.lead !== undefined && leadGoneFrom(fleet)(told.lead)))
      return 'already';

    const byId = new Map(fleet.map(session => [session.config.id, session]));
    const ferret = { id: request.sessionId, name: byId.get(request.sessionId)?.config.teammate ?? request.sessionId };
    const report = buildLeadReport(ferret, request.cause);
    const at = isoFromMs(nowMs);
    const lead = leadOf(request.sessionId, byId);
    const anomalyKind = `lead_${request.cause.kind}`;

    let record: LeadToldRecord | undefined;
    if (
      lead !== undefined &&
      (await sendToLead(this.ports, { sessionId: request.sessionId, lead, message: leadMessage(report), anomalyKind }))
    )
      record = { at, to: 'lead', lead };
    else if (request.ownerFallback === false) record = { at, to: 'unsent' };
    else {
      const notice = leadOwnerNotice(report);
      const written = await this.ports
        .noteOwner({
          sessionId: request.sessionId,
          sourceRef: `warden-lead-report.${request.cause.kind}.${wordOf(request.causeKey)}`,
          ...notice,
        })
        .catch((): 'rejected' => 'rejected');
      if (written === 'rejected')
        this.ports.journal.record('fleet.warden_lead_unsent', {
          sessionId: request.sessionId,
          anomalyKind,
          why: 'owner_notice',
        });
      else this.ports.journal.record('fleet.warden_lead_owner_noted', { sessionId: request.sessionId, anomalyKind });
      record = { at, to: written === 'rejected' ? 'unsent' : 'owner' };
    }
    try {
      await this.ports.memory.write({ ...memory, [key]: record });
    } catch {
      this.unsent(request, 'remember');
    }
    return record.to === 'lead' ? 'lead' : record.to === 'owner' ? 'owner' : 'unsent';
  }
}
