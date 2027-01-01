/**
 * TELLING THE LEAD, ONCE: the one place a Warden finding that a lead should hear is sent, deduplicated and routed.
 *
 * `lead-report.ts` makes the message; this sends it. The route is `lead.ts`'s: the live ancestor receives one passive
 * inbox message through Mailbox’s live-lead route (never a revive or a deferred wake), or, when the owner chats with it, one ordinary
 * message (`chat-leads.ts`); when there is none — a top-level ferret, a lead that is gone — the owner gets a QUIET notice on their
 * agenda. It never buzzes their phone, but for a ferret that hangs and that no lead could help: once, when every lead above had its time,
 * or at once where nobody leads it.
 *
 * ONE MESSAGE PER FERRET AND CAUSE. Every cause has a key (`<ferret>:<kind>:<cause key>`: the death, the proposal's
 * episode and structured refusal, the move attempt). Attempts and masked reports are persisted before delivery.
 * Resolved receipts expire after a day; unresolved reports survive until reconciled, independently of action dedupe. A lead that was told and
 * has FINISHED since no longer reads it, so the cause is told again — to the next lead, else the owner — once more.
 * A HANG IS ONE CAUSE whatever its key: the sweep and the stuck ladder both find it, and the ladder goes on after it was told. While the
 * ferret's mark stands (`hangs-told.ts`) the next step sends nothing; it only becomes the words of whoever has not got them yet.
 * That the Warden STOPPED it is another fact: a lead that waits for that ferret would wait for ever. The stop ladder asks the lead about
 * it, and only where it does not is it said here, once.
 * A notice a lead did not read in 30 minutes, and one it could not be given, goes to the NEXT LEAD ABOVE it, and so on up; the owner's
 * quiet notice comes only when no lead is left, and is remembered as tried: a refusal that repeats is not retried every sweep.
 *
 * Action paths record the masked outbox only. A separate bounded drain delivers, outside the recording lock.
 * It never throws at the caller: telling is a courtesy that must not stop a revive or a move.
 */

import { NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH, ferretInTitle, idInWords } from '@ferretry/core-asks/contract/v2';
import { createHash } from 'node:crypto';
import { OfflineRefusedError } from './offline-guard.ts';
import { isTerminalStatus } from './types.ts';
import {
  type LeadCause,
  NO_HELP_TAIL,
  NO_LEAD_TAIL,
  tellsOfStop,
  UNREAD_TAIL,
  buildLeadReport,
  leadMessage,
  leadOwnerNotice,
  leadReportKey,
  ownerTitleOf,
  readOwnerReason,
} from './lead-report.ts';
import { clipAtWord } from './protocol.ts';
import { leadGoneFrom, leadsAbove } from './lead.ts';
import { instantMs, isoFromMs } from './time.ts';
import { hangRef, refTellsOfStop } from './hang-case.ts';
import type { WardenSessionView } from './types.ts';

/** How long a lead may leave a passive notice unread before the next lead above it is told (the owner when none is left). */
const LEAD_UNREAD_MS = 30 * 60_000;

/** At most this many "was it read?" questions per drain; they never spend the delivery budget. */
const MAX_PROBES = 8;

/** How long a resolved receipt is remembered. Pending and unresolved incidents survive until reconciliation. */
export const LEAD_TOLD_RETENTION_MS = 24 * 60 * 60_000;

/**
 * A report that goes to the LEAD and to nobody else (a standing permission prompt): with no live lead, or a send that fails, it stays
 * pending and is tried again every {@link LEAD_ONLY_RETRY_MS}, at most {@link LEAD_ONLY_TRIES} times, and is then recorded as unheard.
 * It never falls back to the owner's agenda, and an unread notice is probed only for those that go up the line ({@link GOES_UP_KINDS}).
 */
const LEAD_ONLY_KINDS: ReadonlySet<string> = new Set([
  'lead_prompt_stuck',
  'lead_ci_wait',
  'lead_spend_cap',
  'lead_stop_unfinished',
  'lead_slow_start',
]);
/** Lead-only reports that go to the next lead above when one did not read them in time or could not be given them; the last one ends it. */
const GOES_UP_KINDS: ReadonlySet<string> = new Set(['lead_ci_wait', 'lead_spend_cap']);
/**
 * The report of a ferret that hangs: it wakes its lead, so it never goes as a passive notice. `chat-leads.ts` takes it for every lead,
 * follows it up the line and ends it as the owner's one notice.
 */
const HANG_KIND = 'lead_unanswered';
/** Whether a report goes from lead to lead: every one the owner may hear at the end, and the lead-only ones named above. */
const goesUp = (payload: { readonly anomalyKind: string; readonly leadOnly?: true }): boolean =>
  !leadOnly(payload) || GOES_UP_KINDS.has(payload.anomalyKind);
/** Reports about a move that did not happen: with no live lead they join the ONE list notice of ferrets that could not be moved, never a card of their own. */
const MOVE_KINDS: ReadonlySet<string> = new Set(['lead_cannot_move', 'lead_move_rejected']);
const LEAD_ONLY_RETRY_MS = 5 * 60_000;
const LEAD_ONLY_TRIES = 6;
const leadOnly = (payload: { readonly anomalyKind: string; readonly leadOnly?: true }): boolean =>
  payload.leadOnly === true || LEAD_ONLY_KINDS.has(payload.anomalyKind);

/**
 * A report that only the Warden being ON justifies: it comes from a look the Warden made (the stop check), so while it is off nothing
 * of it is delivered. The row stays in the outbox and goes when the Warden is on again.
 * It is read at planning AND again as the last step before the mailbox call, because the
 * persist and the masking before it await: a Warden switched off meanwhile leaves the row pending, untouched.
 */
const WARDEN_ON_KINDS: ReadonlySet<string> = new Set(['lead_stop_unfinished', 'lead_slow_start']);
const needsWardenOn = (payload: { readonly anomalyKind: string }): boolean => WARDEN_ON_KINDS.has(payload.anomalyKind);

/** Masked report retained for delivery recovery and handoff when its recipient finishes. */
interface LeadPayload {
  readonly sessionId: string;
  readonly message: string;
  readonly subject: string;
  readonly why: string;
  readonly sourceRef: string;
  readonly ownerItem?: string;
  /** The caller says the owner already has this told elsewhere: kept for the lead alone, never an owner fallback. */
  readonly leadOnly?: true;
  readonly anomalyKind: string;
  readonly unresolved: boolean;
  readonly from?: string;
  readonly status?: string;
  /** A "login ended" report: the login (runtime) the ferret is parked on. Signing it in again, or the ferret stopping, settles the report. */
  readonly awaitsLogin?: string;
  /** A move that landed and was not handed its turn: a ferret that STANDS STOPPED when it is to be told of it is not told (whoever stopped it knows). */
  readonly awaitsTurn?: true;
  readonly diedAt?: string;
  readonly still?: LeadStill;
  /** It is about a ferret that hangs (or that the Warden stopped for it): the owner's notice may buzz ({@link buzzesNow}). */
  readonly buzzes?: true;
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
    const payload =
      isRecord(p) &&
      ['sessionId', 'message', 'subject', 'why', 'sourceRef', 'anomalyKind'].every(
        field => typeof p[field] === 'string',
      ) &&
      typeof p.unresolved === 'boolean' &&
      (p.from === undefined || typeof p.from === 'string') &&
      (p.awaitsLogin === undefined || typeof p.awaitsLogin === 'string') &&
      (p.awaitsTurn === undefined || p.awaitsTurn === true) &&
      (p.leadOnly === undefined || p.leadOnly === true) &&
      (p.still === undefined || isStill(p.still))
        ? (p as unknown as LeadPayload)
        : undefined;
    memory[key] = {
      at: entry.at,
      to: entry.to,
      ...(typeof entry.lead === 'string' ? { lead: entry.lead } : {}),
      ...(entry.pending === true ? { pending: true } : {}),
      ...(entry.read === true ? { read: true } : {}),
      ...(typeof entry.tries === 'number' && Number.isFinite(entry.tries) ? { tries: entry.tries } : {}),
      ...(typeof entry.last === 'string' ? { last: entry.last } : {}),
      ...(typeof entry.unreadBy === 'string' ? { unreadBy: entry.unreadBy } : {}),
      ...(payload === undefined ? {} : { payload }),
    };
  }
  return memory;
}

/** Recent resolved receipts, and all pending/unresolved incidents. Invalid timestamps are dropped. */
export function pruneLeadTold(memory: LeadToldMemory, nowMs: number): LeadToldMemory {
  return Object.fromEntries(
    Object.entries(memory).filter(([, record]) => {
      const at = instantMs(record.at);
      return (
        at !== undefined &&
        (record.pending === true || record.payload?.unresolved === true || nowMs - at < LEAD_TOLD_RETENTION_MS)
      );
    }),
  );
}

/**
 * What must still be true at the moment a report is delivered: a check failing on THIS head of a base, read again then. A base that
 * moved on, is green or cannot be read drops the report.
 */
export interface LeadBaseStill {
  readonly project: string;
  readonly repo: { readonly owner: string; readonly name: string };
  readonly base: string;
  /** The base head the report was written about. */
  readonly sha: string;
  readonly check: string;
}

/** A slow-start report: the ferret must still be `starting` since this very instant when the report is delivered. */
export interface LeadFerretStill {
  readonly ferret: string;
  readonly stateAt: string;
}

export type LeadStill = LeadBaseStill | LeadFerretStill;

const isBaseStill = (value: unknown): value is LeadBaseStill =>
  isRecord(value) &&
  typeof value.project === 'string' &&
  isRecord(value.repo) &&
  typeof value.repo.owner === 'string' &&
  typeof value.repo.name === 'string' &&
  typeof value.base === 'string' &&
  typeof value.sha === 'string' &&
  typeof value.check === 'string';

const isFerretStill = (value: unknown): value is LeadFerretStill =>
  isRecord(value) && typeof value.ferret === 'string' && typeof value.stateAt === 'string';

const isStill = (value: unknown): value is LeadStill => isBaseStill(value) || isFerretStill(value);

/** Narrows a {@link LeadStill} to the ferret shape (the base shape has no `ferret` key). */
export const isFerretLeadStill = (still: LeadStill): still is LeadFerretStill => 'ferret' in still;

/** What a service asks the teller to say. */
export interface LeadRequest {
  readonly sessionId: string;
  readonly cause: LeadCause;
  /** What tells this cause from a later one on the same ferret: the death key, the proposal's from→to, the attempt. */
  readonly causeKey: string;
  /** Legacy caller hint; never suppresses fallback without a verified ownerItem. */
  readonly ownerFallback?: boolean;
  /** The owner is told elsewhere (the mover's own notice, or the Logins item): this report is for the lead alone, retried at a bounded pace. */
  readonly leadOnly?: true;
  /** Exact existing approval/notice for this incident, checked at delivery; a boolean alone is never coverage. */
  readonly ownerItem?: string;
  /** A committed answer replaces the earlier proposal, including a pending or handoff report. */
  readonly supersedesOwnerItem?: string;
  /** Checked at delivery, every attempt: not true (or not readable) then, the report is dropped and never sent. */
  readonly still?: LeadStill;
}

/** The quiet notice the owner gets when no ferret leads this one. */
export interface LeadOwnerNotice {
  readonly sessionId: string;
  readonly sourceRef: string;
  readonly subject: string;
  readonly why: string;
  /** It buzzes, unless the owner was already told of this hang with a buzz. */
  readonly ping?: true;
}

export interface WardenLeadTellerPorts {
  /** The ferrets whose hang was told already, and where the words of its latest step go. Absent: each cause by its own key alone. */
  readonly hangs?: {
    told(ferret: string): Promise<boolean>;
    mark(ferret: string): Promise<void>;
    /** Nobody got the word after all. */
    drop(ferret: string): Promise<void>;
    latest(notice: LeadOwnerNotice, message: string): Promise<void>;
  };
  /** Fresh connectivity check at the act boundary; unknown preserves the existing behavior. */
  offlineNow?(): Promise<boolean>;
  /** The fleet as it is now, to find the lead. */
  fleet(): Promise<readonly WardenSessionView[]>;
  /** Store through Mailbox’s passive live-lead route using the incident’s id. Only a confirmed inbox receipt succeeds. */
  nudge(lead: string, message: string, sendId?: string, leadOnly?: true, hang?: LeadOwnerNotice): Promise<void>;
  /** Whether the Warden is on, read fresh at delivery. Absent: on. Failing counts as off, for a report that needs it. */
  wardenOn?(): Promise<boolean>;
  /** Whether `still` holds right now. Absent, failing or false: a report that carries one is dropped. */
  stillTrue?(still: LeadStill): Promise<boolean>;
  /** Whether the login `agent` is signed in right now: `true` only when it is KNOWN to be (`undefined`: unknown, so a report about it stands). */
  loginSignedIn?(agent: string): Promise<boolean | undefined>;
  /** Whether the lead has read a notice stored under `sendId`. Absent or failing counts as unknown: nothing falls back. */
  passiveRead?(lead: string, sendId: string): Promise<'read' | 'unread' | 'absent'>;
  /** Vault masking at the notification boundary. A failure sends and stores nothing unmasked. */
  mask(text: string): Promise<string>;
  /** Whether the exact existing owner item still covers this incident. Unknown counts as absent. */
  ownerItemExists?(key: string): Promise<boolean>;
  /**
   * Puts a ferret on the ONE notice of ferrets that could not be moved, with this sentence. Absent: a move report falls back to `noteOwner`.
   * It answers whether the ferret is ON the list now: `true` it is; `false` it is stopped or gone (read); `undefined` it could not be read.
   */
  noteMove?(sessionId: string, sentence: string): Promise<boolean | undefined>;
  /** Whether Ferrets says the roster is the whole roster: only then is a ferret missing from it gone. Absent or unread: not complete. */
  rosterComplete?(): Promise<boolean>;
  /** A notice for the owner, quiet unless it says `ping`. `rejected`: it was refused. Total. */
  noteOwner(notice: LeadOwnerNotice): Promise<'created' | 'unchanged' | 'refreshed' | 'rejected' | 'offline'>;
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
    /** For leads and for nobody else, also when the lead does not take it. */
    readonly leadOnly?: true;
    /** The report of a ferret that hangs, as the owner reads it when no lead takes it. */
    readonly hang?: LeadOwnerNotice;
  },
): Promise<boolean> {
  const { sessionId, lead, anomalyKind } = told;
  const typed = await ports.nudge(lead, told.message, told.sendId, told.leadOnly, told.hang).then(
    () => true,
    (error: unknown) => {
      // Refused at the call because the internet went: nothing was sent and nothing was tried, so it is no failure to journal or fall back on.
      if (error instanceof OfflineRefusedError) throw error;
      return false;
    },
  );
  ports.journal.record(typed ? 'fleet.warden_lead_told' : 'fleet.warden_lead_unreached', {
    sessionId,
    lead,
    anomalyKind,
  });
  return typed;
}

/**
 * A move that LANDED on a login and failed after it: the ferret stands on the NEW login by definition, so reading "it is no longer on the
 * login it left" as "over" would drop this report every time. It is a plain notice, typed once and never asked whether it is over.
 */
const movedAndStandsThere = (cause: LeadCause): boolean =>
  cause.kind === 'cannot_move' && cause.why.code === 'move_refused' && cause.why.landed !== undefined;

/**
 * Whether a cause is tracked until it is resolved (reconciliation reads a ferret that is no longer dead, or a login that moved, as
 * resolved). A silent ferret is a plain notice: it is still running, so that reading would drop it before it was typed.
 */
const unresolvedCause = (cause: LeadCause): boolean =>
  cause.kind === 'died'
    ? cause.outcome.status === 'left'
    : !movedAndStandsThere(cause) &&
      cause.kind !== 'unanswered' &&
      cause.kind !== 'finished' &&
      cause.kind !== 'moved' &&
      cause.kind !== 'stop_unfinished' &&
      cause.kind !== 'slow_start' &&
      cause.kind !== 'tool_loop' &&
      cause.kind !== 'prompt_stuck' &&
      cause.kind !== 'ci_wait' &&
      cause.kind !== 'spend_cap';

/** The id one incident is stored under for one lead: a restart or a replay finds the same receipt, never a second one. */
const leadSendId = (key: string, lead: string): string =>
  'warden-lead-' +
  createHash('sha256')
    .update(JSON.stringify([key, lead]))
    .digest('hex');

/** How much of a reason the list of ferrets that could not be moved shows (the list cuts one at a word beyond this). */
const MOVE_SENTENCE_LENGTH = 240;

/**
 * What a move report that falls back to the owner says on the ONE list: the real cause as a sentence, then what the owner can do, each
 * option with its command, as many whole options as the list shows. An owner's No keeps its meaning. A report stored before the update
 * reads the same way (`readOwnerReason`).
 */
function moveSentence(why: string): string {
  const { cause, options } = readOwnerReason(why);
  const lead = why.includes('The owner said No to moving it') ? 'You said No to moving it.' : cause.trim();
  let sentence = lead;
  const ways: string[] = [];
  for (const option of options) {
    const next = [...ways, option.replace(/[.\s]+$/u, '')];
    const text = `${lead} You can: ${next.join('; or ')}.`;
    if (text.length > MOVE_SENTENCE_LENGTH) break;
    ways.push(next.at(-1) ?? '');
    sentence = text;
  }
  return sentence;
}

/** The first line of a notice saved before the update, when it is delivered after it. */
const OLD_NOTICE_LINE = 'This is an older notice. All it said is below.';

/** A report stored before the words were shortened: its title is long or holds an id. */
const hasOldWords = (subject: string): boolean =>
  subject.length > NOTICE_TITLE_LENGTH || idInWords(subject) !== undefined;

/**
 * The owner's words for a stored report, when it is DELIVERED. A new report is as stored. An old one (a long title with an id) gets a
 * title through `ownerTitleOf` (at most 50), one plain first line, and the whole of what it said as the details: nothing stored changes.
 */
function ownerWordsOf(
  payload: { readonly subject: string; readonly why: string; readonly anomalyKind: string },
  name: string | undefined,
): { readonly subject: string; readonly why: string } {
  if (!hasOldWords(payload.subject)) return { subject: payload.subject, why: payload.why };
  const kind = payload.anomalyKind.replace(/^lead_/u, '');
  const title = ownerTitleOf(kind as Parameters<typeof ownerTitleOf>[0], name);
  const subject = title.length <= NOTICE_TITLE_LENGTH ? title : clipAtWord(title, NOTICE_TITLE_LENGTH);
  // The old first line is the old prose, often longer than a line and in words that are not ours: it stays whole in the details.
  return {
    subject,
    why: [OLD_NOTICE_LINE, ...payload.why.split('\n'), `The title was: ${payload.subject}`].join('\n'),
  };
}

/**
 * A ferret that does not run and did not finish: stopped, crashed or not started (`failed`), or ended with its login. Ferrets calls all
 * of them `stopped`, so the list takes none of them, and each still needs the owner. `completed` is over.
 */
const NEEDS_A_START: ReadonlySet<string> = new Set(['stopped', 'failed', 'login_ended']);

/** The ferret's own notice, for a move report whose ferret is stopped and was not put on the list: what to do first, then why and how. */
function stoppedNotice(
  payload: { readonly why: string; readonly sourceRef: string },
  name: string | undefined,
): { readonly subject: string; readonly why: string; readonly sourceRef: string } {
  const { cause, options } = readOwnerReason(payload.why);
  const label = options[0]?.replace(/ \(no command: just wait\)\.?$/u, '');
  const first =
    label === undefined
      ? undefined
      : label.slice(0, label.includes(': `') ? label.indexOf(': `') : undefined).replace(/[.\s]+$/u, '');
  const todo = first === undefined ? 'Open it and decide what to do.' : `${first}.`;
  return {
    // Its OWN key: the clean-up closes an old move card once the ferret is stopped, but this notice is over only when it runs again.
    sourceRef: payload.sourceRef.replace(/^warden-lead-report\./u, 'warden-stopped.'),
    subject: `${ferretInTitle(name)} is stopped and needs you`,
    why: [
      clipAtWord(todo, NOTICE_LINE_LENGTH),
      `Why: ${cause.trim()}`,
      ...options.map((option, index) => `${index + 1}. ${option}`),
    ].join('\n'),
  };
}

/**
 * Whether the owner's notice buzzes: a ferret HANGS, and now only the owner is left, for nobody leads it or every lead had its time. That the
 * Warden stopped it buzzes only where nobody leads it (`alone`).
 */
const buzzesNow = (payload: LeadPayload, alone: boolean): boolean =>
  payload.buzzes === true && (alone || !refTellsOfStop(payload.sourceRef));

/** The owner's notice of a report that no lead read in its time. */
const unreadNotice = (payload: LeadPayload): LeadOwnerNotice => ({
  sessionId: payload.sessionId,
  sourceRef: payload.sourceRef,
  subject: payload.subject,
  why: unreadWhy(payload),
  ...(buzzesNow(payload, false) ? { ping: true as const } : {}),
});

const unreadWhy = ({ why, anomalyKind }: Pick<LeadPayload, 'why' | 'anomalyKind'>): string => {
  const tail = anomalyKind === HANG_KIND ? NO_HELP_TAIL : UNREAD_TAIL;
  return why.includes(NO_LEAD_TAIL) ? why.replace(NO_LEAD_TAIL, tail) : `${why}\n${tail}`;
};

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
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'unsent';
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
      // The owner reads the ferret by callsign (`A ferret` when it has none), never by its id: the lead's own report keeps the id.
      const notice = leadOwnerNotice(
        buildLeadReport(
          { id: request.sessionId, name: ferretInTitle(byId.get(request.sessionId)?.config.teammate) },
          cause,
        ),
      );
      payload = {
        sessionId: request.sessionId,
        message: await this.ports.mask(leadMessage(report)),
        subject: await this.ports.mask(notice.subject),
        why: await this.ports.mask(notice.why),
        sourceRef:
          request.cause.kind === 'unanswered'
            ? hangRef(wordOf(request.causeKey).slice(0, 40), tellsOfStop(request.cause))
            : `warden-lead-report.${request.cause.kind}.${wordOf(request.causeKey).slice(0, 40)}`,
        ...(request.ownerItem === undefined ? {} : { ownerItem: request.ownerItem }),
        ...(request.leadOnly === true ? { leadOnly: true as const } : {}),
        ...(request.still === undefined ? {} : { still: request.still }),
        ...(request.cause.kind === 'unanswered' && request.cause.loop !== true ? { buzzes: true as const } : {}),
        anomalyKind: `lead_${request.cause.kind}`,
        unresolved: unresolvedCause(request.cause),
        status: byId.get(request.sessionId)?.state.status,
        ...(request.cause.kind === 'cannot_move' &&
        request.cause.why.code === 'move_refused' &&
        request.cause.why.landed === 'unfed'
          ? { awaitsTurn: true as const }
          : {}),
        ...(request.cause.kind === 'cannot_move' && request.cause.why.code === 'parked'
          ? { awaitsLogin: await this.ports.mask(request.cause.from) }
          : {}),
        ...(request.cause.kind === 'died'
          ? { diedAt: request.cause.diedAt }
          : request.cause.kind === 'unanswered' ||
              request.cause.kind === 'finished' ||
              request.cause.kind === 'moved' ||
              request.cause.kind === 'stop_unfinished' ||
              request.cause.kind === 'slow_start' ||
              request.cause.kind === 'tool_loop' ||
              request.cause.kind === 'prompt_stuck' ||
              request.cause.kind === 'ci_wait' ||
              request.cause.kind === 'spend_cap'
            ? {}
            : movedAndStandsThere(request.cause)
              ? {}
              : { from: await this.ports.mask(request.cause.from) }),
      };
    } catch {
      return this.unsent(request, 'redaction');
    }
    // A loop is no hang: the ferret works, and its two reports stay as they are.
    const hang = request.cause.kind === 'unanswered' && request.cause.loop !== true;
    const aTry = hang && !tellsOfStop(request.cause);
    if (aTry && (await this.ports.hangs?.told(request.sessionId).catch(() => false)) === true) {
      // "The Warden did nothing to it" is never newer than what was told.
      if (request.cause.kind === 'unanswered' && request.cause.untouched !== true)
        try {
          await this.latestStep(memory, payload);
        } catch {
          return this.unsent(request, 'remember');
        }
      return 'already';
    }
    // The action path records only. Recipient I/O runs exclusively in the separate bounded drain.
    if (request.supersedesOwnerItem !== undefined) {
      for (const [oldKey, old] of Object.entries(memory)) {
        if (old.payload?.ownerItem !== request.supersedesOwnerItem) continue;
        const { pending: _pending, ...settled } = old;
        memory = { ...memory, [oldKey]: { ...settled, payload: { ...old.payload, unresolved: false } } };
      }
    }
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'unsent';
    try {
      await this.ports.memory.write({
        ...memory,
        [key]: { at: isoFromMs(nowMs), to: 'unsent', pending: true, payload },
      });
      // After the report stands: a mark without one would keep the hang from everybody.
      if (hang) await this.ports.hangs?.mark(request.sessionId).catch(() => undefined);
      return 'pending';
    } catch {
      return this.unsent(request, 'remember');
    }
  }

  /** The words of a hang's latest step, in place of those nobody has yet: the report that still waits here, and what the leads' posts hold. */
  private async latestStep(memory: LeadToldMemory, payload: LeadPayload): Promise<void> {
    const waiting = Object.entries(memory).filter(
      ([, record]) =>
        record.pending === true &&
        record.payload?.sessionId === payload.sessionId &&
        record.payload.anomalyKind === payload.anomalyKind &&
        record.payload.buzzes === true,
    );
    if (waiting.length > 0)
      await this.ports.memory.write({
        ...memory,
        ...Object.fromEntries(waiting.map(([key, record]) => [key, { ...record, payload }])),
      });
    await this.ports.hangs?.latest(unreadNotice(payload), payload.message);
  }

  /**
   * A "login ended" report is settled once that login is KNOWN to be signed in again, or the ferret has stopped or ended: the ferret
   * continued (or is gone) and the notice would be stale. A login that cannot be read, or is still ended, leaves it standing.
   */
  private async loginSettled(payload: LeadPayload, child: WardenSessionView | undefined): Promise<boolean> {
    if (payload.awaitsLogin === undefined) return false;
    if (child !== undefined && isTerminalStatus(child.state.status)) return true;
    return (await this.ports.loginSignedIn?.(payload.awaitsLogin).catch(() => undefined)) === true;
  }

  /** The owner's one notice of a ferret that hangs, once no lead took the word (`chat-leads.ts`). `true` once it stands. */
  async noteHang(notice: LeadOwnerNotice): Promise<boolean> {
    const written = await this.ports.noteOwner(notice).catch((): 'rejected' => 'rejected');
    return written !== 'rejected' && written !== 'offline';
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
          if ((await this.ports.offlineNow?.().catch(() => false)) === true) return undefined;
          let memory = pruneLeadTold(parseLeadToldMemory(await this.ports.memory.read()), this.ports.nowMs());
          const record = memory[key];
          const payload = record?.payload;
          if (record === undefined || payload === undefined) return;
          // A report of a Warden look is delivered only while the Warden is on (read now, at delivery); it keeps its place until then.
          if (
            needsWardenOn(payload) &&
            this.ports.wardenOn !== undefined &&
            !(await this.ports.wardenOn().catch(() => false))
          )
            return;
          const child = fleet.find(session => session.config.id === payload.sessionId);
          const resolved =
            (await this.loginSettled(payload, child)) ||
            (child === undefined
              ? record.pending !== true
              : payload.from === undefined
                ? !isTerminalStatus(child.state.status) ||
                  (payload.diedAt !== undefined &&
                    child.state.finishedAt !== undefined &&
                    payload.diedAt !== child.state.finishedAt)
                : child.config.agent !== payload.from ||
                  (['rate_limited', 'budget_exceeded', 'login_ended'].includes(payload.status ?? '') &&
                    child.state.status !== payload.status));
          if ((await this.ports.offlineNow?.().catch(() => false)) === true) return undefined;
          // A person stopped it after the move (or it ended): it is not told that it "was not handed its turn", and nobody is asked to set it
          // going again: whoever stopped it knows.
          const stoppedBeforeTurn =
            payload.awaitsTurn === true && child !== undefined && isTerminalStatus(child.state.status);
          if ((payload.unresolved && resolved) || stoppedBeforeTurn) {
            const { pending: _pending, ...settled } = record;
            memory = { ...memory, [key]: { ...settled, payload: { ...payload, unresolved: false } } };
            await this.ports.memory.write(memory);
            return;
          }
          // A finished matter is looked at no more, but for a lead-only report that a lead above may still have to hear.
          const told = GOES_UP_KINDS.has(payload.anomalyKind) && record.to === 'lead';
          if (!payload.unresolved && record.pending !== true && !told) return;
          // A lead-only report is tried again at a bounded pace, never every sweep.
          if (
            leadOnly(payload) &&
            record.pending === true &&
            this.ports.nowMs() - (instantMs(record.last) ?? 0) < LEAD_ONLY_RETRY_MS
          )
            return;
          // Such a report waits its time also at a lead that ended: it may have read it, and its ledger still says so.
          const handedOff =
            !told && record.to === 'lead' && record.lead !== undefined && leadGoneFrom(fleet)(record.lead);
          if (record.pending !== true && !handedOff) {
            // Told, and the lead is still there: has it READ the notice? Probed only for an incident still open.
            const waited = this.ports.nowMs() - (instantMs(record.at) ?? 0);
            return record.to === 'lead' &&
              goesUp(payload) &&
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
        if ((await this.ports.offlineNow?.().catch(() => false)) === true) break;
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
          // A lead-only report ends with the last lead of the line: nobody is left to tell.
          if (leadOnly(next.payload) && this.nextLead(next.payload.sessionId, fleet, next.probe) === undefined) {
            this.absentProbes.add(`${key}:${next.probe}`);
            continue;
          }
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

  /**
   * Whether delivery must wait because the Warden is off RIGHT NOW (a report of a Warden look only): the row is put back as it was
   * before this attempt (so the attempt costs no try and the row is neither delivered nor dropped) and the caller delivers nothing.
   * A report that needs no Warden, or a port that asks nothing, is never held.
   */
  private async warden(
    payload: LeadPayload,
    restore: LeadToldRecord,
    remember: (record: LeadToldRecord) => Promise<boolean>,
  ): Promise<boolean> {
    if (!needsWardenOn(payload) || this.ports.wardenOn === undefined) return false;
    if (await this.ports.wardenOn().catch(() => false)) return false;
    await remember(restore);
    return true;
  }

  /** The next live lead above `lead` on this ferret's line; for a lead that ended, the first one that lives. */
  private nextLead(sessionId: string, fleet: readonly WardenSessionView[], lead: string): string | undefined {
    const line = leadsAbove(sessionId, new Map(fleet.map(session => [session.config.id, session])));
    return line[line.indexOf(lead) + 1];
  }

  /** The lead read this notice: remembered, so it is never probed again. */
  private async markRead(key: string): Promise<void> {
    const write = this.chain.then(async () => {
      const current = parseLeadToldMemory(await this.ports.memory.read());
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return;
      const existing = current[key];
      if (existing !== undefined) await this.ports.memory.write({ ...current, [key]: { ...existing, read: true } });
    });
    this.chain = write.catch(() => undefined);
    await write.catch(() => undefined);
  }

  /**
   * A move report joins the ONE list. The list says whether the ferret is on it: a ferret that is not (stopped, gone, not written) is
   * delivered only when it has its own notice (it is stopped and still needs the owner) or the matter is over (gone, finished, answered).
   * A ferret that is running and was not listed is not delivered: it is tried again.
   */
  private async listMove(
    noteMove: NonNullable<WardenLeadTellerPorts['noteMove']>,
    payload: LeadPayload,
    fleet: readonly WardenSessionView[],
    name: string | undefined,
  ): Promise<'created' | 'rejected' | 'offline' | 'unchanged' | 'refreshed'> {
    let listed: boolean | undefined;
    try {
      listed = await noteMove(payload.sessionId, await this.ports.mask(moveSentence(payload.why)));
    } catch {
      return 'rejected';
    }
    // On the list: delivered. Not read: nothing is known, so it stays pending. Stopped or gone (read): the cases below.
    if (listed === true) return 'created';
    if (listed === undefined) return 'rejected';
    const found = fleet.find(session => session.config.id === payload.sessionId);
    // Missing from the fleet is "gone" only when the roster is complete; else the report stays pending and is tried again.
    if (found === undefined)
      return (await this.ports.rosterComplete?.().catch(() => false)) === true ? 'unchanged' : 'rejected';
    if (payload.unresolved === false) return 'unchanged';
    if (!NEEDS_A_START.has(found.state.status)) return isTerminalStatus(found.state.status) ? 'unchanged' : 'rejected';
    const words = stoppedNotice(payload, name);
    return await this.ports
      .noteOwner({
        sessionId: payload.sessionId,
        sourceRef: words.sourceRef,
        subject: await this.ports.mask(words.subject),
        why: await this.ports.mask(words.why),
      })
      .catch((): 'rejected' => 'rejected');
  }

  private async deliver(
    key: string,
    payload: LeadPayload,
    memory: LeadToldMemory,
    fleet: readonly WardenSessionView[],
    /** The lead that was told and never read it, or could not be: this delivery goes to the next one above it, else to the owner. */
    unreadNow?: string,
  ): Promise<LeadOutcome> {
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'unsent';
    const at = isoFromMs(this.ports.nowMs());
    const previous = memory[key];
    // This row came from the serialized plan; restoring it gives back a claim no recipient saw.
    const release = async (): Promise<void> => {
      if (previous !== undefined) await remember(previous, true);
    };
    const byId = new Map(fleet.map(session => [session.config.id, session]));
    const line = leadsAbove(payload.sessionId, byId);
    const above = unreadNow === undefined ? undefined : this.nextLead(payload.sessionId, fleet, unreadNow);
    // An attempt that was cut off is finished with the lead it was for, not begun again at the first one.
    const begun =
      previous?.pending === true && previous.to === 'lead' ? line.find(lead => lead === previous.lead) : undefined;
    // A fallback whose write was interrupted keeps saying why it is one.
    const unreadBy = above === undefined ? (unreadNow ?? previous?.unreadBy) : undefined;
    const lead =
      unreadBy !== undefined || (previous?.pending === true && previous.to === 'owner')
        ? undefined
        : (above ?? begun ?? line[0]);
    // A report that was told and goes up the line stands as settled already: no answer came in between.
    const settled = previous?.payload?.unresolved === false && previous.pending !== true;
    const remember = async (record: LeadToldRecord, silent = false): Promise<boolean> => {
      try {
        const write = this.chain.then(async () => {
          const current = parseLeadToldMemory(await this.ports.memory.read());
          // A committed No may have superseded a report while its delivery was in flight.
          const existing = current[key];
          if (!settled && existing?.payload?.unresolved === false && existing.pending !== true) return false;
          await this.ports.memory.write({ ...current, [key]: record });
          return true;
        });
        this.chain = write.catch(() => undefined);
        return await write;
      } catch {
        if (!silent)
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
    if (lead !== undefined) {
      // A report that says something about the world is true when it is sent, or it is never sent: read again, not at the sweep that wrote it.
      const holds = async (): Promise<boolean> =>
        payload.still === undefined || (await this.ports.stillTrue?.(payload.still).catch(() => false)) === true;
      const drop = async (): Promise<LeadOutcome> => {
        this.ports.journal.record('fleet.warden_lead_dropped', {
          sessionId: payload.sessionId,
          anomalyKind: payload.anomalyKind,
        });
        await remember({ at, to: 'unsent', payload: { ...payload, unresolved: false } });
        return 'unsent';
      };
      const still = await holds();
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'unsent';
      if (!still) return await drop();
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'unsent';
      if (!(await remember({ at, to: 'lead', lead, pending: true, ...attempts, payload }))) return 'unsent';
      const sendId = leadSendId(key, lead);
      const message = await this.ports.mask(payload.message);
      // The persist and the mask above awaited: what the report says must still be true NOW (a ferret that started in the meantime is not slow),
      // then the link, then "the Warden is on", in that order, with nothing awaited between the last read and the send (the nudge reads the
      // link once more, synchronously, and refuses as offline).
      const stillNow = await holds();
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) {
        await release();
        return 'unsent';
      }
      if (!stillNow) return await drop();
      if (await this.warden(payload, previous ?? { at, to: 'lead', lead, pending: true, payload }, remember))
        return 'pending';
      let sent: boolean;
      try {
        sent = await sendToLead(this.ports, {
          sessionId: payload.sessionId,
          lead,
          message,
          anomalyKind: payload.anomalyKind,
          sendId,
          ...(leadOnly(payload) ? { leadOnly: true as const } : {}),
          ...(payload.anomalyKind === HANG_KIND ? { hang: unreadNotice(payload) } : {}),
        });
      } catch (error) {
        if (!(error instanceof OfflineRefusedError)) throw error;
        // Nothing was sent: the claim goes back exactly as it was, so no attempt is counted and the owner's list never stands in for the lead.
        await release();
        return 'unsent';
      }
      if (sent) {
        await remember({ at, to: 'lead', lead, payload });
        return 'lead';
      }
      // It could not be given to this lead: the next one above hears it now.
      if (goesUp(payload) && this.nextLead(payload.sessionId, fleet, lead) !== undefined) {
        // One attempt, whoever takes it: the count stays what it was before this one.
        const before = attempt === undefined ? {} : { tries: attempt - 1 };
        const refused: LeadToldRecord = { at, to: 'lead', lead, pending: true, ...before, payload };
        return await this.deliver(key, payload, { ...memory, [key]: refused }, fleet, lead);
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
    const covered =
      payload.ownerItem === undefined
        ? false
        : await this.ports.ownerItemExists?.(payload.ownerItem).catch(() => false);
    const owned = (name: string | undefined): { readonly subject: string; readonly why: string } =>
      ownerWordsOf(
        {
          ...payload,
          why: unreadBy === undefined ? payload.why : unreadWhy(payload),
        },
        name,
      );
    const name = fleet.find(session => session.config.id === payload.sessionId)?.config.teammate;
    const notice =
      covered === true
        ? undefined
        : await (async () => {
            const words = owned(name);
            return {
              sessionId: payload.sessionId,
              sourceRef: payload.sourceRef,
              subject: await this.ports.mask(words.subject),
              why: await this.ports.mask(words.why),
              ...(buzzesNow(payload, line.length === 0 && unreadBy === undefined) ? { ping: true as const } : {}),
            };
          })();
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'unsent';
    if (!(await remember({ at, to: 'owner', pending: true, ...unread, payload }))) return 'unsent';
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) {
      await release();
      return 'unsent';
    }
    const noteMove = this.ports.noteMove;
    const written =
      notice === undefined
        ? 'unchanged'
        : MOVE_KINDS.has(payload.anomalyKind) && noteMove !== undefined
          ? await this.listMove(noteMove, payload, fleet, name)
          : await this.ports.noteOwner(notice).catch((): 'rejected' => 'rejected');
    if (written === 'offline') {
      await release();
      return 'unsent';
    }
    const to = written === 'rejected' ? 'unsent' : 'owner';
    const noted = unreadBy === undefined ? 'fleet.warden_lead_owner_noted' : 'fleet.warden_lead_unread';
    this.ports.journal.record(written === 'rejected' ? 'fleet.warden_lead_unsent' : noted, {
      sessionId: payload.sessionId,
      anomalyKind: payload.anomalyKind,
      ...(written === 'rejected' ? { why: 'owner_notice' } : {}),
    });
    // A move report whose list write or own notice was refused stays PENDING (the record written before the attempt) and is tried
    // again at the next sweep, never given up as sent; one attempt per sweep.
    if (written === 'rejected' && MOVE_KINDS.has(payload.anomalyKind)) return 'unsent';
    await remember({ at, to, ...unread, payload });
    // Nobody has the word of this hang: its next step is told.
    if (written === 'rejected' && payload.anomalyKind === HANG_KIND)
      await this.ports.hangs?.drop(payload.sessionId).catch(() => undefined);
    return to === 'owner' && unreadBy !== undefined ? 'unread' : to;
  }
}
