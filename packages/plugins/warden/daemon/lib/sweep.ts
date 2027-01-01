import { mapLimit } from '@ferretry/std';
import { recordWardenAction, wardenActionKey } from './record-action.ts';
/**
 * The warden sweep runtime — the thing that actually PRODUCES reports.
 *
 * Everything else in this directory was built and never reached: the detector,
 * the sus classifiers, the concurrency gate, the blessings, the failover
 * selector, the provenance recorder and the verdict parser all passed their tests
 * while `world.wardenReports` was a factory nothing called. This service is the
 * loop that joins them, and it is what turns four allowlisted modules into a
 * capability the product has.
 *
 * ═══ THE DOCTRINE THIS WHOLE FILE IS ORGANISED AROUND ═══
 *
 * The warden decides whether agents are healthy and can trigger failover. On
 * MISSING OR AMBIGUOUS EVIDENCE IT MUST REFUSE TO BLESS, NEVER DEFAULT TO
 * HEALTHY. Concretely, in this file:
 *
 * - A blessing is granted only from a report that was READ and classified
 *   `cleared`. A missing report, an unreadable one, or one whose verdict does not
 *   parse grants nothing — the target is re-investigated, which costs a session,
 *   rather than skipped, which costs the fleet.
 * - `lastSweepAt` is written only when a sweep actually completed. A status
 *   response with no `lastSweepAt` means "we do not know", and it must never be
 *   confusable with "we looked and everything is fine".
 * - A configuration that would not parse leaves escalation off, so the daemon
 *   cannot spend sessions on evidence it does not understand.
 * - An exhausted account list does NOT consume the spawn gap or the suppression
 *   fingerprint. Every configured account being ineligible is a reason the check
 *   did not happen, so the very next sweep after any account recovers must be
 *   able to escalate immediately.
 *
 * ═══ THE TWO SPAWN SITES SHARE ONE BUDGET ═══
 *
 * A fleet-sweep warden triages the whole anomaly set; an assigned warden
 * investigates one suspect session. Both draw down `maxAssignedWardens` through
 * `concurrency.ts`, because when each counted its own, a sweep warden plus the
 * assigned cap put several expensive sessions on the host at once — exactly what
 * the cap exists to prevent.
 *
 * ═══ WHAT IS NOT HERE, AND WHY ═══
 *
 * - PROVIDER OUTAGE detection. `provider_unavailable` is in the anomaly
 *   vocabulary and this sweep never produces one: the classifier reads the final
 *   rows of each session's pane, and no route or adapter in this daemon captures
 *   a pane snapshot (survey section H). Producing the anomaly from weaker
 *   evidence would be the failure mode the doctrine above forbids.
 * - MOVE CANDIDATES. The sweep prompt can carry a precomputed list of
 *   same-harness accounts for a quota-blocked session, and this sweep supplies
 *   none, because no candidate ranker exists in this daemon yet. The prompt
 *   forbids moving to an account outside the list, so an absent list means no
 *   move rather than a guessed one — the safe direction.
 * - ATTENTION SUPPRESSION OF AN ANOMALY. A flagged session is re-reported each
 *   sweep even while it already carries a durable escalation of the same class.
 *   That is noise rather than a wrong decision, and the alternative is worse:
 *   letting a board row remove an anomaly would make Attention an input to
 *   detection, which is precisely what this sweep must never allow. See
 *   `reconcileEscalations`, which reads boards only AFTER detection and writes
 *   only to them.
 */

import { networkStatus } from './network-status.ts';
import type { ConnectivityPorts, OutageStore } from './connectivity.ts';
import type {
  AgendaSource,
  WardenAction,
  WardenAutoMoveTrigger,
  WardenConfigView,
  WardenFailoverStatus,
  WardenGuardConfig,
  WardenInvestigateView,
  WardenInvestigation,
  WardenInvestigationOrigin,
  WardenJevCheck,
  WardenJevPathStep,
  WardenLeaveDuration,
  WardenLeaveView,
  WardenRunView,
  WardenStatusView,
  WardenTriageStatus,
  WardenAgendaView as WireAgendaView,
  WardenAnomaly as WireWardenAnomaly,
  QueuedMessage,
} from './protocol.ts';
import {
  displaySystemCallsign,
  nextWardenInvestigatorSequence,
  wardenInvestigatorName,
  wardenInvestigatorSequence,
} from './protocol.ts';
import { displayAgentName } from './foreign.ts';
import type { DecisionSpend } from './decisions.ts';
import { costToBook } from './spend-stop.ts';
import { type JevJudgement, type JevQuestionSet, judgeAskChars, type TriageGuardPort } from './jev.ts';
import { sumActionTallies, sumReviveResults } from './action-tally.ts';
import { type AgendaBoardInput, buildWardenAgendaView } from './agenda.ts';
import { type AutoMoveSubject, moveTriggers, subjectOf } from './auto-move.ts';
import { proposedFailover } from './move-proposal.ts';
import type { WardenAutoMoveService } from './auto-move-service.ts';
import { backoffHold, jevActStanding, jevSubject, reconcileBackoff, recordJevAct, recordLook } from './backoff.ts';
import {
  activeBlessing,
  clearStreak,
  growingBlessingMs,
  isAnomalyBlessed,
  mergeBlessing,
  reconcileBlessings,
  reconcileClearStreaks,
  recordClears,
} from './bless.ts';
import { decideAssignedWardens, type LiveWarden, wardenSlotsFree } from './concurrency.ts';
import {
  applyWardenConfigPatch,
  assignedCooldownMs,
  parseStoredWardenConfig,
  type ResolvedWardenLogin,
  resolveWardenLogin,
  type StoredWardenConfig,
  spawnGapMs,
  sweepIntervalMs,
  type WardenConfig,
  type WardenConfigPatch,
  wardenConfigWarnings,
  wardenDetectOptions,
} from './config.ts';
import { recordWardenAsk, recordWardenJevCheck, wardenAskActor, wardenHistory, withDailyRollup } from './daily.ts';
import type { WardenAnomaly, WardenDetectResult } from './detect.ts';
import type { WardenReadScope } from './ferret-view.ts';
import { detectAnomalies, fingerprintAnomalies, isWardenScannableStatus } from './detect.ts';
import { type DrivenLook, type DrivenSighting, drivenSightings } from './driven-sightings.ts';
import {
  planWardenEscalations,
  planWardenRemedy,
  type WardenEscalationBoard,
  type WardenEscalationRaise,
  type WardenEscalationVerdict,
} from './escalation.ts';
import {
  classifyWardenFailure,
  effectiveFailoverConfig,
  ineligibilityReason,
  isDemoted,
  normalizeWardenAccounts,
  reconcileDemotions,
  recordWardenFailure,
  recordWardenSuccess,
  selectWardenAccount,
  type WardenAccount,
  type WardenAccountHealth,
  type WardenFailoverState,
} from './failover.ts';
import { blessingViews, investigationList, retainRecords, WARDEN_STATUS_LIST_LIMIT } from './feed.ts';
import { type WardenFocusTask, wardenResumeMessage } from './focus-task.ts';
import { wardenFixedNudge, wardenFixedResumeReason, wardenFixedStopReason } from './ferret-sentences.ts';
import {
  capSkipKey,
  JEV_CHECKS_SHOWN,
  jevBeforeInvestigation,
  jevBeforeOf,
  jevCapSkipOf,
  jevCheckOf,
  pruneCapSkips,
  pruneJevBefore,
  type WardenJevCheckLog,
} from './jev-checks.ts';
import { JEV_JUDGEMENT_QUESTIONS, jevFactScalars, jevFactsOf, reachableJudgements, treeResponse } from './jev-tree.ts';
import { forgetJevBefore, jevHeldBy, noteJevBusy, optionalLast, withJevBefore, withJevHandoff } from './jev-memory.ts';
import { leftoverBrowserCandidates } from './leftovers.ts';
import { leadGoneFrom, leadNoticeMessage, leadOf } from './lead.ts';
import { ladderHasCase, saysItHangs, unflaggedHangs } from './hang-case.ts';
import { sendToLead, type TellLead } from './lead-teller.ts';
import { type LadderLook, ladderRows } from './ladder-steps.ts';
import type { InterruptWatch, LadderEvent, ReflexEvent } from './liveness-monitor.ts';
import { ladderWatches, type ReflexResult, runReflex, withLaunch } from './stuck-ladder-sweep.ts';
import type { WardenStuckLadder } from './stuck-ladder.ts';
import { type OrphanItem, orphanItem } from './orphan-item.ts';
import { asleepAt, gapOf, stillNeeded } from './stuck-awake.ts';
import type { Asleep, LeadTold } from '@ferretry/plugin-board/contract';
import {
  detectOrphanedTasks,
  leadsToldOf,
  type OrphanedTask,
  orphanListed,
  type OrphanResolution,
  type OrphanTold,
  planOrphanEscalations,
  type WardenBoardRead,
} from './orphans.ts';
import { wardenOwnerRoutes } from './owner-routes.ts';
import {
  buildAssignedWardenPrompt,
  buildWardenSweepPrompt,
  type WardenMoveCandidates,
  type WardenPromptSettings,
} from './prompt.ts';
import {
  buildWardenSpawnProvenance,
  type WardenSelectionProvenance,
  type WardenSpawnFacts,
  type WardenSpawnProvenance,
} from './provenance.ts';
import {
  jevActDetail,
  jevNudgeMessage,
  leftAloneUnproved,
  mayActAlone,
  verdictAct,
  type WardenRemedyPort,
  WARDEN_SWEEP_ORIGIN,
  type WardenVerdictAct,
  wardenActDetail,
} from './remedy.ts';
import {
  detectOverdueReports,
  type ExchangeSend,
  type OverdueTold,
  overdueCandidates,
  type ParentExchange,
  parentExchangeOf,
  planOverdueReports,
} from './report-overdue.ts';
import {
  detectStuckInput,
  mayHoldRetractedText,
  planStuckInput,
  type StuckInputPress,
  type StuckInputSend,
  type StuckInputTold,
  stuckInputCandidates,
  stuckInputNoticeLine,
  stuckSendOf,
} from './input-stuck.ts';
import type { StuckInputNotice } from './input-stuck-list.ts';
import {
  detectInboxStuck,
  type InboxSend,
  type InboxStuckCause,
  type InboxStuckFlag,
  type InboxStuckTold,
  type InboxUnstickAct,
  INBOX_STALE_QUEUE_MS,
  inboxStuckAnomaly,
  inboxStuckCandidates,
  inboxStuckEpisode,
  inboxStuckForInvestigation,
  inboxStuckNoticeLine,
  planInboxStuck,
  unstickActs,
} from './inbox-stuck.ts';
import type { StuckInboxNotice } from './inbox-stuck-list.ts';
import type { WardenInboxFix } from './inbox-fix.ts';
import type { WardenReviveService } from './revive-service.ts';
import { resolveReviveWatch } from './revive-watch.ts';
import {
  jevHandoffKey,
  parseWardenRuntimeState,
  recordSweepFingerprint,
  spawnSuppressionKey,
  strictBlessings,
  WARDEN_HISTORY_LIMIT,
  type WardenAssignmentRecord,
  type WardenQueueEntryMeta,
  type WardenRuntimeState,
  wardenMayStop,
} from './state.ts';
import { scannedAfter, sweptField } from './scanned.ts';
import { changedFields, type WardenSaveOptions } from './save-options.ts';
import { secondLook } from './second-look.ts';
import { DEFAULT_TICK_SECONDS, type HostLoad, loadFactor } from './sus.ts';
import { type IdleAloneRow, seedOverdueFromIdleAlone } from './idle-alone.ts';
import { runIdleAlone, type WardenIdleAlonePort } from './idle-alone-run.ts';
import { instantMs } from './time.ts';
import { OfflineRefusedError } from './offline-guard.ts';
import {
  capPaced,
  collapseUnwatchedFleet,
  investigationsOffMessage,
  jevCapped,
  LEAVE_MS,
  leftAloneFor,
  leftAloneNote,
  leftAloneSentence,
  capBackLabel,
  pacedUntilLabel,
} from './sweep-words.ts';
import {
  effectiveLayers,
  estimateAskUsd,
  forgetPassedOn,
  guardBackingOff,
  guardHealthAfter,
  HOURLY_CAP_SHARE,
  jevActsFor,
  jevJudges,
  jevWithinBudget,
  newFlagCount,
  passedOnKey,
  prunePassedOn,
  recordGuardDecision,
  recordJevAction,
  redactTriageSnapshot,
  retractJevAction,
  triageDayFor,
  triageSnapshotOf,
  type WardenGuardOutcome,
  type WardenInvestigationRecord,
  type WardenLayersInEffect,
  type WardenTextRedactor,
  type WardenTriageEvidence,
  wardenSavings,
  withoutCost,
  wardenSpend,
} from './triage.ts';
import { isTerminalStatus, WARDEN_LABEL, type WardenSessionView } from './types.ts';
import { classifyVerdict, parseWardenReports, structuredVerdict } from './verdicts.ts';

/** One session as the sweep reads it: the detector's view, plus where its
 *  evidence lives so a warden can be told to go and read it. */
export interface WardenFleetSession extends WardenSessionView {
  /** The session's own private directory inside the state home. */
  readonly directory: string;
  /** Where the agent is working. */
  readonly cwd?: string;
  readonly turn?: number;
}

/** Everything the daemon knows, live and terminal. Terminal history matters:
 *  a peer wait whose peer is a finished session is unanswerable, and telling
 *  that apart from a typo needs the whole index. */
interface WardenFleetReader {
  fleet(): Promise<readonly WardenFleetSession[]>;
  /**
   * Whether the liveness monitor has stopped seeing altogether (`WardenLivenessMonitor.stalled`). Absent:
   * never. While it is, every unwatched ferret is ONE daemon fault ({@link collapseUnwatchedFleet}).
   */
  monitorStalled?(): boolean;
  /** Where the reflex stands with one ferret (`WardenLivenessMonitor.ladderStep`), for the status route. Absent: no step is said. */
  ladderStep?(sessionId: string): LadderLook | undefined;
  /** The host's load now, for the load-aware sus thresholds. Absent: the host is not loaded. */
  hostLoad?(): HostLoad | undefined;
}

export interface WardenSpawnRequest {
  readonly agent: string;
  readonly model?: string;
  readonly name: string;
  readonly prompt: string;
  readonly cwd: string;
  /** The investigation effort the owner chose. */
  readonly effort?: string;
  /**
   * Unguessable per-assignment secret exported into this warden's own terminal.
   *
   * Absent for the fleet-sweep warden, which guards no single target. Present for
   * an assigned warden, and it is the ONLY thing that authorizes it to stop the
   * one session it was sent to look at.
   */
  readonly stopCapability?: string;
  /**
   * The investigator's own callsign, `warden-00002a`. Always set by the sweep: a system session that
   * asked for no name would be handed a first name from the pool, and those are for real ferrets.
   */
  readonly teammate?: string;
}

/** Every one of the 16,777,215 investigator names is held — a fleet no machine will hold, refused rather than looped. */
const NO_INVESTIGATOR_NAME = new Error('every warden-xxxxxx name is in use');

/** What a sweep says when an act's own chokepoint refused it because the internet is down. */
const OFFLINE_MESSAGE = 'the internet is down; nothing is started';

/** The spawner's answer when the callsign it was asked to claim is already held. */
export class WardenCallsignTakenError extends Error {
  constructor(readonly callsign: string) {
    super(`callsign ${callsign} is already claimed`);
    this.name = 'WardenCallsignTakenError';
  }
}

/** Putting a warden on the host. Its real implementation is the ordinary session
 *  start, so a warden is an ordinary managed session that happens to carry the
 *  warden label — which is what lets the detector's lineage shield see it. */
export interface WardenSpawner {
  spawn(request: WardenSpawnRequest): Promise<WardenSpawnFacts>;
}

/** Report artefacts on disk: the provenance sidecar this daemon owns, and the
 *  report a finished warden left behind. */
export interface WardenArtifacts {
  writeProvenance(reportPath: string, provenance: WardenSpawnProvenance): Promise<void>;
  readReport(reportPath: string): Promise<string | undefined>;
  /**
   * The newest report, for the status surface: its identity and its first lines. The owner's: a ferret is never shown
   * report text, so this takes no scope.
   */
  latest(): Promise<{ readonly reportId: string; readonly head: string } | undefined>;
  /** Absolute path for a report written at `at`, optionally about `targetId`. */
  reportPath(at: string, targetId?: string): string;
}

export interface WardenStateStore {
  read(): Promise<unknown>;
  write(state: WardenRuntimeState): Promise<void>;
}

export interface WardenConfigStore {
  read(): Promise<unknown>;
  /** The sentence to show while the settings file cannot be read and the Warden runs with everything off; `undefined` otherwise. */
  unread?(): string | undefined;
  /**
   * Persist `config` — the settings in effect with the owner's `patch` applied. The patch travels too, so only
   * the changed keys are written. While the file holds an edit the owner has not confirmed yet, the store REFUSES
   * (throws) and writes nothing, rather than hold this save behind it or overwrite it with what is in effect.
   *
   * Answers the sentences of THIS edit when it was held for the owner (empty when it is in effect): the answer belongs
   * to this write, never to whichever write finished last.
   */
  write(config: WardenConfig, patch: WardenConfigPatch, options?: WardenSaveOptions): Promise<readonly string[]>;
}

/** Accounts actually installed on this host, by the NAME an operator types (`claude-default`), never by the
 *  fleet manifest's opaque id. An empty answer means the inventory is unreadable — evidence about the host,
 *  never about an account. */
export interface WardenAgentInventory {
  installed(): Promise<readonly string[]>;
  /** The name a stored login reference means today (a name it had before, or its id), or `undefined` when none answers to it. */
  currentName(reference: string): Promise<string | undefined>;
  /** The machine's default runtime, read fresh: the investigation login when the owner chose none. */
  defaultRuntime(): Promise<string | undefined>;
  /** The sign-in (credential) a runtime runs on, or `undefined` when it is not known: two runtimes on one sign-in share its limit. */
  loginOf?(runtime: string): Promise<string | undefined>;
}

interface WardenUsageReader {
  accounts(): Promise<readonly WardenAccountHealth[]>;
}

/** Where a supervision decision is recorded for a human to read later. Fleet-wide
 *  rather than per session: most of these are about the warden, not about any one
 *  agent. */
interface WardenJournal {
  record(type: string, data: Readonly<Record<string, unknown>>): void;
}

/**
 * The warden's own finished reports, parsed into verdicts.
 *
 * TOTAL BY CONTRACT: `undefined` means the reports could not be read, which is
 * NOT the same as "no warden asked for a human". A short list read from a
 * partially unreadable directory would silently resolve live escalations, so the
 * sweep is told it is blind and reconciles nothing that pass.
 */
interface WardenVerdictReader {
  /** A scope reads only the reports attributable to its lineage (filtered before anything is read). */
  recent(scope?: WardenReadScope): Promise<readonly WardenEscalationVerdict[] | undefined>;
}

/** How the daemon's raise or refresh landed. */
export type WardenAgendaWrite = 'created' | 'refreshed' | 'unchanged' | 'rejected';

/**
 * The ONE agenda store, reached through the same service every other caller
 * uses — never a second board of the warden's own.
 *
 * Every method is total: a board that cannot be read is `undefined`, a write
 * that the state machine refuses is `rejected`. A throw here would abort a sweep
 * that has already completed its real work.
 */
export interface WardenAgendaPort {
  board(sessionId: string): Promise<WardenEscalationBoard | undefined>;
  /** Where a notification about this ferret sits: its agenda home. Absent, or its own, when it is not a sub-ferret. */
  homeOf?(sessionId: string): Promise<string>;
  raise(sessionId: string, request: WardenEscalationRaise): Promise<WardenAgendaWrite>;
  resolveSource(sessionId: string, source: AgendaSource, sourceRef: string, note: string): Promise<boolean>;
}

/** What the daemon can read about a flagged ferret for Jev. Total: an unreadable ferret is no evidence. */
interface WardenTriageEvidenceReader {
  evidence(sessionId: string): Promise<WardenTriageEvidence>;
}

/** A finished warden's own cost, priced from its transcript. `undefined` until analytics can price it. */
interface WardenInvestigationCostReader {
  costUsd(wardenSessionId: string): Promise<number | undefined>;
}

/**
 * The project boards, as the Warden reads them (`board-design.md` §3.4): the tasks it reports orphaned, and
 * the task a ferret it starts again is told to carry on with. Every method is total.
 */
/** The send ledgers, read-only: what a sub-ferret and its parent last sent each other (`report-overdue.ts`). */
export interface WardenExchangeReader {
  /** Every send a session was sent, the latest line of each. */
  sends(sessionId: string): Promise<readonly ExchangeSend[]>;
}

/**
 * A ferret idle with a message of ours unsubmitted in its box (`input-stuck.ts`): its ledger to read, the send
 * path's one verified Enter, the health it is marked with, and the machine notice that names it.
 */
export interface WardenStuckInputPort {
  /** Every send the session was sent, the latest line of each. */
  sends(sessionId: string): Promise<readonly StuckInputSend[]>;
  /** One verified Enter on that send's own text, through the send path; what it did. */
  resubmit(sessionId: string, sendId: string): Promise<StuckInputPress>;
  /**
   * &B153: the delivered pointer the harness took back into this session's box, when an idle, undialogued pane
   * shows exactly it (the send path reads the pane and presses nothing). Absent where no send path is wired.
   */
  retracted?(sessionId: string): Promise<string | undefined>;
  /** Marks the session `stalled`, so nothing reads it as healthy while its message sits there. */
  markStalled(sessionId: string, reason: string): Promise<void>;
  /** Takes that mark off a session that recovered, when it still carries it. */
  clearStalled(sessionId: string): Promise<void>;
  /** The one machine item that lists every ferret in this state. Each throws when it cannot be written. */
  add(notice: StuckInputNotice): Promise<void>;
  remove(sessionId: string): Promise<void>;
}

/**
 * A ferret whose messages wait in Ferretry's queue far past due (`inbox-stuck.ts`): its queue and ledger to read,
 * the daemon's own safe acts toward it, and the machine notice that names it.
 */
export interface WardenStuckInboxPort {
  /** When the session's queue was last written (ms), or `undefined` when it has none. Throws when it cannot be read. */
  queueWrittenAt(sessionId: string): Promise<number | undefined>;
  /** Every message the session's queue holds, oldest first. */
  queue(sessionId: string): Promise<readonly QueuedMessage[]>;
  /** Every send the session was sent, the latest line of each. */
  sends(sessionId: string): Promise<readonly InboxSend[]>;
  /** The send tracker's own look (`SendTracker.check`): re-proves each open send, retypes only one proven absent. */
  trackerLook(sessionId: string): Promise<void>;
  /** The send path's verified finish of the box's text, when it is exactly a send of ours (`finishOwnDraft`). */
  finishOwnDraft(sessionId: string): Promise<'clear' | 'foreign' | 'stuck'>;
  /** One look by the queue's deliverer, under its normal rules (`QueueDeliverer.look`). */
  deliveryLook(sessionId: string): Promise<void>;
  /** The one machine item that lists every stuck inbox. Each throws when it cannot be written. */
  add(notice: StuckInboxNotice): Promise<void>;
  remove(sessionId: string): Promise<void>;
}

/** One sweep's read of the queues: the flags, the ferrets past the horizon, and those that could not be read. */
interface InboxRead {
  readonly flags: readonly InboxStuckFlag[];
  readonly expired: ReadonlySet<string>;
  readonly unread: ReadonlySet<string>;
}

/**
 * Remembers that an investigation just started for a stuck inbox was its episode's one. `spawned` names the
 * investigators; their assignments name the ferrets.
 */
function markInboxInvestigated(state: WardenRuntimeState, spawned: readonly string[], at: string): WardenRuntimeState {
  const memory = state.stuckInbox;
  if (memory === undefined || spawned.length === 0) return state;
  const started = new Set(spawned);
  let next: Record<string, InboxStuckTold> | undefined;
  for (const [sessionId, assignment] of Object.entries(state.assignments ?? {})) {
    const told = memory[sessionId];
    // Only an investigation of THIS episode counts: one of an older episode, queued across a change, does not.
    if (
      told === undefined ||
      !started.has(assignment.wardenId) ||
      !assignment.kinds.includes('inbox_stuck') ||
      assignment.subject !== inboxStuckEpisode(sessionId, told.messageId)
    )
      continue;
    next = { ...(next ?? memory), [sessionId]: { ...told, investigatedAt: at } };
  }
  return next === undefined ? state : { ...state, stuckInbox: next };
}

export interface WardenBoardPort {
  /** Every task as the board derives it, judged with the leads the Warden `told`; `undefined` when the board could not be read. */
  read(told: readonly LeadTold[]): Promise<WardenBoardRead | undefined>;
  /** A session's focus task, in full; `undefined` when it has none or it could not be read. */
  focusCard(sessionId: string): Promise<WardenFocusTask | undefined>;
}

/** One session's agenda board, in the view's shape, for reading the Warden's own notifications back. */
interface WardenFeedReader {
  board(sessionId: string): Promise<AgendaBoardInput | undefined>;
}

/** Where the owner is told about orphaned tasks nobody can be messaged about. Each call throws when the Agenda refuses it. */
interface WardenOrphanList {
  /**
   * The ONE machine item listing every such task, kept current: the same item as the list changes, nothing written
   * when it is the same, closed when `undefined` (no task is left). `announce`: a task joined the list since the
   * item last landed, so an item the owner closed is raised again; without it an item that is not open stays closed.
   */
  sync(item: OrphanItem | undefined, announce: boolean): Promise<void>;
  /** Close a per-card ask an earlier Warden left on a ferret's board. */
  remove(resolution: OrphanResolution): Promise<void>;
}

export interface WardenSweepPorts {
  /**
   * SEE AND TELL for the ferrets the owner drives (`driven-sightings.ts`): what this sweep saw of them, handed over every sweep
   * (an empty list too, which is how a notice of a sighting that is gone closes). It presses nothing, starts nothing, stops nothing.
   */
  readonly driven?: { readonly tell: (sightings: readonly DrivenSighting[]) => Promise<void> };
  /** Host pressure pauses optional triage and starts; durable queues remain intact. */
  readonly investigationsHeld?: () => boolean;
  /** Jev's one small question is held only for the daemon's own lateness or memory; unset = it follows `investigationsHeld`. */
  readonly jevHeld?: () => boolean;
  readonly orphans: WardenOrphanList;
  /** The Jev guard, built for the guard settings in effect. It holds no key: see `speedups/jev.ts`. */
  readonly guard: (settings: WardenGuardConfig) => TriageGuardPort;
  /** The one stop for every Jev ask (`spend-stop.ts`): the big check claims its room in one step and books its cost there. Unset (a test): the stored day only. */
  readonly spend?: DecisionSpend;
  readonly evidence: WardenTriageEvidenceReader;
  /** The vault redactor every Jev snapshot passes through before anything leaves the machine. */
  readonly redactor: WardenTextRedactor;
  /** Carrying out a verdict the owner let the Warden act on alone. */
  readonly remedies: WardenRemedyPort;
  readonly costs: WardenInvestigationCostReader;
  readonly feed: WardenFeedReader;
  readonly fleet: WardenFleetReader;
  readonly spawner: WardenSpawner;
  readonly artifacts: WardenArtifacts;
  readonly state: WardenStateStore;
  readonly config: WardenConfigStore;
  readonly agents: WardenAgentInventory;
  readonly usage: WardenUsageReader;
  /** The zone a device really reported (Usage's `reportedTimeZone`, memory only) for the times a message names; none: UTC, named. */
  readonly reportedZone: () => string | undefined;
  /** Read AFTER detection, for the escalation reconciliation only. */
  readonly verdicts: WardenVerdictReader;
  /** Written AFTER detection, for the escalation reconciliation only. */
  readonly attention: WardenAgendaPort;
  readonly journal: WardenJournal;
  /** Auto-revive of sessions that died abnormally (`revive-service.ts`). Absent: nothing is revived. */
  readonly revive?: WardenReviveService;
  /** Moving a ferret whose login hit a limit to another login (`auto-move-service.ts`). Absent: nothing is moved. */
  readonly autoMove?: WardenAutoMoveService;
  /**
   * The project boards, looked up each time they are read: Board is an optional plugin, so it can be off or not loaded.
   * Absent, or answering `undefined`: no task is reported orphaned, and a resumed ferret is told no task.
   * Present: every orphaned task (all pages), its lane by name, and a resumed ferret's focus task.
   */
  readonly board?: () => WardenBoardPort | undefined;
  /** The send ledgers. Absent: no sub-ferret is reported overdue. */
  readonly exchanges?: WardenExchangeReader;
  /** Ferrets stuck on an unsent message of ours. Absent: none is looked for. */
  readonly stuckInput?: WardenStuckInputPort;
  /** A ferret that works alone and stopped without saying done (`idle-alone.ts`). Absent: none is looked for. */
  readonly idleAlone?: WardenIdleAlonePort;
  /** The existing fix for the screen behind a stuck queue, tried once per episode (`inbox-fix.ts`). Absent: none. */
  readonly inboxFix?: WardenInboxFix;
  /** Ferrets whose messages wait in Ferretry's queue far past due. Absent: none is looked for. */
  readonly stuckInbox?: WardenStuckInboxPort;
  /** Steps 3 and 4 of the stuck ladder (`stuck-ladder.ts`). Absent: a frozen ferret is only reported, as before. */
  readonly ladder?: WardenStuckLadder;
  /** Tells a ferret's lead once (`lead-teller.ts`): a frozen ferret the ladder does not have goes there first. Absent: the owner is told. */
  readonly lead?: TellLead;
  /** The hangs somebody was told of (`hangs-told.ts`): for a while after a restart only they know that a ferret is frozen. */
  readonly hangs?: {
    /** The sweep's own item says it. */
    seen(ferret: string): Promise<void>;
    told(ferret: string): Promise<boolean>;
    stands(ferret: string): Promise<boolean>;
  };
  /** Whether the internet is DEFINITELY down right now (`connectivity.ts`): each acting step asks it first and, if so, does nothing and changes nothing. Absent or unknown: it acts. */
  readonly offline?: (fresh?: true) => Promise<boolean>;
  /** The same verdict read WITHOUT a test, synchronously: the recheck made as the very last step before an act. Absent: nothing more is known. */
  readonly offlineKnown?: () => boolean;
  /** Read-only outage history for status; never used to gate an act. */
  readonly outages?: Pick<OutageStore, 'read'>;
  /** Kernel timer for the optional status-history deadline. */
  readonly after: ConnectivityPorts['after'];
  /** Jev's checks, one record each, kept beside the reports (`jev-checks.ts`). */
  readonly jevChecks: WardenJevCheckLog;
  /** Wall-clock milliseconds. */
  readonly nowMs: () => number;
  /** Unguessable per-assignment capabilities. */
  readonly capabilities: () => string;
}

export interface WardenSweepSettings extends WardenPromptSettings {
  /** Where a warden session itself runs — the state home, not any agent's
   *  workspace, so a warden can never be mistaken for work on a repository. */
  readonly wardenCwd: string;
  /**
   * Whether this daemon runs per-session monitors at all.
   *
   * NOT a detail: the detector's `dead_monitor` class asks "does this running
   * session have a live monitor handle", and in a daemon with no monitor
   * subsystem the answer is no for every session — so a raw sweep reports the
   * entire live fleet as broken, once per session, every five minutes. See
   * `collapseUnwatchedFleet` for what is done about it and why the answer is
   * not to suppress the evidence.
   */
  readonly supervisesMonitors: boolean;
  /** This machine's name, read when a notification is written, so one among every machine's says which. */
  readonly machineName?: () => string | undefined;
}

/** Why an owner's request for an investigation was refused. */
export type WardenRequestFailure =
  /** The Warden is off. */
  | 'off'
  /** No such ferret. */
  | 'not_found'
  /** The ferret has finished; there is nothing left to investigate. */
  | 'finished'
  /** Today's investigation cap is reached. */
  | 'cap'
  /** No investigation login exists on this machine. */
  | 'no_login'
  /** Nothing about the ferret is flagged or cleared, so there is nothing to leave alone. */
  | 'not_flagged';

export class WardenRequestError extends Error {
  constructor(
    readonly failure: WardenRequestFailure,
    message: string,
  ) {
    super(message);
    this.name = 'WardenRequestError';
  }
}

/** The layers in effect right now, with the budget that decided them. */
interface TriageBudget {
  readonly status: WardenTriageStatus;
  readonly layers: WardenLayersInEffect;
  readonly spend: ReturnType<typeof wardenSpend>;
}

/** The times in which no sweep looked, up to this one: as long as a lead that was told of a task nobody works on needs them. */
const unlooked = (state: WardenRuntimeState, config: WardenConfig, at: string): readonly Asleep[] =>
  stillNeeded(
    asleepAt(state.asleep ?? [], state.lastSweepAt, at, gapOf(sweepIntervalMs(config))),
    Object.values(state.orphans ?? {}).map(told => told.at),
  );

/** How many logins one spawn tries before it waits for the next sweep. */
const MAX_SPAWN_ATTEMPTS = 3;

/**
 * How long after a look's end its price may be taken. The price is final once taken, and Usage may still hold a row from a pass made
 * WHILE the look ran (a long look would be booked for ever at half its price): until this has passed the estimate stands.
 */
const PRICE_SETTLE_MS = 10 * 60_000;

/** The account and model the last look ran on, read from the records the Warden keeps anyway (no new fact is stored). */
export function lastLookOf(state: WardenRuntimeState): {
  readonly last?: { readonly agent: string; readonly model?: string };
} {
  const latest = (state.investigations ?? [])
    .filter(record => record.agent !== undefined)
    .reduce<WardenInvestigationRecord | undefined>(
      (best, record) => (best === undefined || record.startedAt > best.startedAt ? record : best),
      undefined,
    );
  return latest?.agent === undefined
    ? {}
    : { last: { agent: latest.agent, ...(latest.model === undefined ? {} : { model: latest.model }) } };
}

/** The one field the run view carries that is not an anomaly list. */
interface EscalationOutcome {
  readonly spawned?: string;
  readonly message?: string;
}

const failureMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * An anomaly as the wire declares it.
 *
 * The domain's own arrays are `readonly`, because a detector result must not be
 * editable by whoever reads it; the protocol's are not. Copying at the boundary
 * is the whole conversion — one place, so nothing downstream is tempted to widen
 * the domain type to match a serialization detail.
 */
function wireAnomaly(anomaly: WardenAnomaly): WireWardenAnomaly {
  const { affectedSessionIds, ledger, ...rest } = anomaly;
  return {
    ...rest,
    ...(affectedSessionIds === undefined ? {} : { affectedSessionIds: [...affectedSessionIds] }),
    ...(ledger === undefined ? {} : { ledger: { ...ledger } }),
  };
}

/**
 * The sweep, the status read and the configuration surface.
 *
 * SERIALIZED BY THE CALLER'S CHAIN, not by a lock in here: every mutation of the
 * durable state happens inside one `run`, and two overlapping runs would each
 * read the state before the other wrote it, so the second would resurrect the
 * first's already-spent spawn gap. The mount owns that chain because it also owns
 * the timer that fires the periodic run.
 */
/**
 * A scoped read narrows ROWS, before every cut: a FERRET reads only its own lineage's (Ferrets' `mayTouch`,
 * {@link WardenReadScope}), so an unrelated record can never evict one it may read. WHICH FIELDS a ferret is told, and
 * the lineage filter once more, belong to `ferretWardenView` (`ferret-view.ts`) at the route spine; a scoped answer
 * is still the owner-shaped view and is never served as it is.
 */
/** The status the owner and a person read: the whole fleet, spend and savings included. */
export type WardenOwnerStatusView = WardenStatusView & Required<Pick<WardenStatusView, 'spend' | 'savings'>>;

/**
 * What the blessings written through one state file have changed: ONE tracker is shared by every sweep service built over that file
 * (the plain one the routes read and the stepping one the loop runs), so a sweep's write moves the number the disk guard compares.
 */
export class BlessingTracker {
  changes = 0;
  written: string | undefined;
}

/** How many agenda boards one sweep reads at once. */
const BOARD_READ_LIMIT = 8;

export class WardenSweepService {
  private readonly ports: WardenSweepPorts;
  /** Why the machine item was last refused, until it lands again: said once, not on every sweep that repeats it. */
  private orphanItemRefusal: string | undefined;
  /** When this daemon began to look: a turn that ended before it is the resting fleet's, never an episode (`idle-alone.ts`). */
  private readonly watchSinceMs: number;
  private idleRows: readonly IdleAloneRow[] = [];
  private idleHeldForLoad = false;
  private idleHeldForHour = false;
  /** Whether this daemon start came after a computer restart, decided at the first idle-alone look. */
  private readonly idleRestart: { decided: boolean; atMs?: number | undefined } = { decided: false };

  /** The ferrets stuck NOW with no lead to tell, as rows of the one "Stuck work" item (empty until a sweep has looked). */
  idleAloneRows(): readonly IdleAloneRow[] {
    return this.idleRows;
  }

  constructor(
    ports: WardenSweepPorts,
    private readonly settings: WardenSweepSettings,
    private readonly blessings: BlessingTracker = new BlessingTracker(),
  ) {
    // Every state write carries the daily rollup, so no call site has to remember to fold it.
    this.ports = { ...ports, state: this.countingBlessings(withDailyRollup(ports.state, ports.nowMs)) };
    this.watchSinceMs = ports.nowMs();
  }

  /**
   * A number that moves whenever a different set of blessings is written, before and after the write: what a synchronous
   * last look compares to know its strict read is still the newest.
   */
  blessingRevision(): number {
    return this.blessings.changes;
  }

  private countingBlessings(store: WardenStateStore): WardenStateStore {
    return {
      read: async () => await store.read(),
      write: async state => {
        const written = JSON.stringify(state.blessings ?? {});
        if (written === this.blessings.written) return await store.write(state);
        this.blessings.changes++;
        try {
          await store.write(state);
          this.blessings.written = written;
        } finally {
          this.blessings.changes++;
        }
      },
    };
  }

  /** The configuration as an operator reads it, with everything they should know
   *  about it. */
  async view(): Promise<WardenConfigView> {
    const stored = await this.storedConfig();
    const resolved = await this.resolveLogin(stored.config);
    const unread = this.ports.config.unread?.();
    return {
      config: stored.config,
      accounts: [...resolved.accounts],
      warnings: [
        ...(unread === undefined ? [] : [unread]),
        ...stored.warnings,
        ...wardenConfigWarnings(stored.config, resolved),
      ],
      login: resolved.login,
      ...(unread === undefined ? {} : { unreadable: true as const }),
    };
  }

  /**
   * Apply an operator patch and persist it.
   *
   * The patch merges onto what is STORED rather than onto the defaults, so two successive single-field patches compose.
   * A stored document that did not parse merges onto the defaults instead — the same fallback the loader makes, so a
   * PATCH can repair a broken document rather than being blocked by it.
   */
  async updateConfig(patch: WardenConfigPatch, options?: WardenSaveOptions): Promise<WardenConfigView> {
    const stored = await this.storedConfig();
    const next = applyWardenConfigPatch(stored.config, patch);
    const held = await this.ports.config.write(next, patch, options);
    // A write the kernel held is NOT in effect: answer the settings that are, say what waits, and journal no change.
    if (held.length > 0) return { ...(await this.view()), held: [...held] };
    this.ports.journal.record('fleet.warden_config_changed', { fields: changedFields(patch, options) });
    // Answered from a re-read of the settings in effect, never from `next`, so the answer cannot disagree with them.
    return await this.view();
  }

  /**
   * The sessions with a blessing in force, read strictly for destructive work: a damaged blessings section (or state) throws,
   * so a cleanup that a blessing should stop does nothing that tick instead of reading "none".
   */
  async blessedOwners(): Promise<ReadonlySet<string>> {
    const store = strictBlessings(await this.ports.state.read());
    return new Set(blessingViews(store, this.ports.nowMs()).map(blessing => blessing.sessionId));
  }

  /**
   * What the LAST sweep found, never a fresh probe.
   *
   * A status route that goes and measures is a status route that hangs when the
   * thing it measures does, and this one is read by the surface an operator turns
   * to when the fleet is already struggling. `lastSweepAt` is absent until a
   * sweep has completed, which is what lets a caller tell "nothing has run" from
   * "a sweep ran and found nothing".
   */
  async status(nextSweepAt?: string): Promise<WardenOwnerStatusView>;
  async status(nextSweepAt: string | undefined, scope: WardenReadScope | undefined): Promise<WardenStatusView>;
  async status(nextSweepAt?: string, scope?: WardenReadScope): Promise<WardenStatusView> {
    const stored = await this.storedConfig();
    const state = parseWardenRuntimeState(await this.ports.state.read());
    const fleet = await this.ports.fleet.fleet();
    const nowMs = this.ports.nowMs();
    const live = this.liveWardens(fleet, state);
    const liveWarden = live[0]?.wardenId;
    const liveIds = new Set([
      ...live.map(warden => warden.wardenId),
      ...Object.values(state.assignments ?? {}).map(assignment => assignment.wardenId),
    ]);
    const resolved = await this.resolveLogin(stored.config);
    const budget = this.budget(stored.config, state, nowMs, resolved.usable);
    const history = wardenHistory(state, nowMs);
    const ladder = ladderRows(
      state,
      fleet.map(session => session.config.id),
      id => this.ports.fleet.ladderStep?.(id),
      id => scope === undefined || scope.mayRead(id),
    );
    // A scoped reader's checks are narrowed to its lineage BEFORE the newest-N cut (see `WardenJevCheckLog.recent`).
    const jevChecks = await this.ports.jevChecks
      .recent(JEV_CHECKS_SHOWN, scope === undefined ? undefined : check => scope.mayRead(check.sessionId))
      .catch(() => undefined);
    const investigators = new Map(
      (state.investigations ?? []).flatMap(record =>
        record.wardenName === undefined ? [] : [[record.id, record.wardenName] as const],
      ),
    );
    return {
      config: stored.config,
      ...sweptField(state, scope),
      ...(await networkStatus(this.ports.outages, this.ports.after)),
      ...(nextSweepAt === undefined ? {} : { nextSweepAt }),
      anomalies: (state.lastAnomalies ?? []).map(wireAnomaly),
      fingerprint: state.lastFingerprint ?? '',
      ...(liveWarden === undefined ? {} : { liveWarden }),
      ...(state.lastSpawnAt === undefined ? {} : { lastSpawnAt: state.lastSpawnAt }),
      // A report's head is the owner's: a ferret is never shown report text, so it is not even read for one.
      ...(scope === undefined ? await this.latestReportField() : {}),
      // A strike or a demotion is the record of some investigation's failure, whichever lineage it was: a scoped reader
      // judges a login by its settings and the usage feed alone, so another lineage's failure cannot flip `eligible`.
      failover: await this.failoverStatus(
        stored.config,
        resolved.accounts,
        scope === undefined ? (state.failover ?? {}) : {},
      ),
      login: resolved.login,
      triage: budget.status,
      spend: budget.spend,
      savings: wardenSavings(triageDayFor(state.triageDay, nowMs), state.investigations ?? [], state.costAverage),
      investigations: [
        ...investigationList({
          queue: state.assignedQueue ?? [],
          meta: state.queueMeta ?? {},
          records: state.investigations ?? [],
          live: wardenId => liveIds.has(wardenId),
          // A scoped reader's list is its lineage's targets only: a targetless (pack) investigation belongs to no
          // lineage. Narrowed before the cut.
          ...(scope === undefined
            ? {}
            : {
                keep: (entry: WardenInvestigation) =>
                  entry.targetSession !== undefined && scope.mayRead(entry.targetSession),
              }),
          // A queued flag says what Jev has done about it so far, as its investigation will once it starts.
          jevFor: anomaly =>
            jevBeforeInvestigation({
              kind: anomaly.kind,
              ...optionalLast(state.jevBefore?.[jevHandoffKey(anomaly.sessionId, anomaly.kind)]),
              jevOn: stored.config.layers.jev,
              force: false,
            }),
        }).map(entry => {
          const wardenName = entry.wardenSession === undefined ? undefined : investigators.get(entry.wardenSession);
          return wardenName === undefined ? entry : { ...entry, wardenName };
        }),
      ],
      actions: (state.actions ?? [])
        .filter(action => scope === undefined || scope.mayRead(action.sessionId))
        .slice(0, WARDEN_STATUS_LIST_LIMIT)
        .map(action => ({ ...action })),
      blessings: [...blessingViews(state.blessings ?? {}, nowMs)],
      history: [...history],
      actionTotals: [...sumActionTallies(history)],
      reviveTotals: sumReviveResults(history),
      ...(ladder.length === 0 ? {} : { ladder }),
      // A record that cannot be read is left out — unknown, as from an older daemon — never shown as none.
      ...(jevChecks === undefined ? {} : { jevChecks: [...jevChecks] }),
    };
  }

  /**
   * What the Warden needs the owner for: its own open notifications, read back from the boards
   * (`attention.ts`). A thin read, never a second list — they are raised and cleared by the sweep
   * (`reconcileEscalations`) and answered in the unified Agenda inbox. What could not be read is said
   * out loud as a degraded view rather than read as "nothing waits".
   */
  async agenda(scope?: WardenReadScope): Promise<WireAgendaView> {
    const stored = await this.storedConfig();
    const state = parseWardenRuntimeState(await this.ports.state.read());
    const fleet = await this.ports.fleet.fleet();
    // A scoped reader's boards are its lineage's only, so a stranger's unreadable board is not its banner either.
    const live = fleet.filter(
      session =>
        !isTerminalStatus(session.state.status) &&
        session.config.label !== WARDEN_LABEL &&
        (scope === undefined || scope.mayRead(session.config.id)),
    );
    const read = await Promise.all(
      live.map(async session => await this.ports.feed.board(session.config.id).catch(() => undefined)),
    );
    const boards = read.filter((board): board is AgendaBoardInput => board !== undefined);
    // A scoped reader's "could not be read" is about ITS reports only: another lineage's report, readable or not, is
    // not a reason for its banner.
    const reports = await this.ports.verdicts.recent(scope).catch(() => undefined);
    return buildWardenAgendaView({
      now: this.ports.nowMs(),
      sessions: fleet,
      boards,
      unreadBoards: read.length - boards.length,
      reportsUnreadable: reports === undefined,
      // A scoped reader's "last swept" is the latest sweep that scanned its own lineage, so a sweep that looked at
      // nobody of its own can neither show nor change its outcome (no-sweep, clean-sweep, overdue).
      ...sweptField(state, scope),
      ...(state.failover?.exhaustedSince === undefined ? {} : { exhaustedSince: state.failover.exhaustedSince }),
      sweepIntervalMinutes: stored.config.intervalMinutes,
      ...(scope === undefined ? {} : { mayRead: (sessionId: string) => scope.mayRead(sessionId) }),
    });
  }

  /**
   * The owner asks for an investigation of one ferret.
   *
   * It skips Jev and any blessing — the owner has already decided it deserves a look — and joins the
   * queue AHEAD of the sweep's own flags, behind earlier requests of the owner's. It still waits for a
   * free slot and still counts against today's cap: asking is not a way round the budget. Refused
   * while the Warden is off, for a ferret that has finished, and once the cap is reached.
   *
   * Only queues. The caller runs a sweep right after, which spawns it if a slot is free.
   */
  async requestInvestigation(sessionId: string, note?: string): Promise<WardenInvestigateView> {
    const stored = await this.storedConfig();
    if (!stored.config.enabled)
      throw new WardenRequestError(
        'off',
        'The Warden is off. Turn it on in Settings › Warden to ask for an investigation.',
      );
    const target = (await this.ports.fleet.fleet()).find(session => session.config.id === sessionId);
    if (target === undefined) throw new WardenRequestError('not_found', `no ferret ${sessionId}`);
    if (isTerminalStatus(target.state.status))
      throw new WardenRequestError('finished', `${sessionId} has finished, so there is nothing left to investigate`);
    const nowMs = this.ports.nowMs();
    const state = parseWardenRuntimeState(await this.ports.state.read());
    const existing = state.assignments?.[sessionId];
    if (existing !== undefined)
      return {
        sessionId,
        state: 'running',
        wardenSession: existing.wardenId,
        message: 'A warden is already investigating this ferret.',
      };
    const resolved = await this.resolveLogin(stored.config);
    if (!resolved.usable)
      throw new WardenRequestError(
        'no_login',
        resolved.login.source === 'not_set'
          ? 'No investigation login is set and this machine has no default runtime. Choose one in Settings › Warden.'
          : `Unknown login '${resolved.accounts[0]?.agent}' — choose one in Settings › Warden.`,
      );
    const budget = this.budget(stored.config, state, nowMs, resolved.usable);
    if (budget.spend.capsHit.includes('investigation'))
      throw new WardenRequestError(
        'cap',
        capPaced(budget.spend, 'investigation')
          ? `This hour’s share of the investigation cap ($${(stored.config.caps.investigationUsdPerDay * HOURLY_CAP_SHARE).toFixed(2)} of $${stored.config.caps.investigationUsdPerDay.toFixed(2)} a day) is spent. Try again at ${pacedUntilLabel(budget.spend.pacedUntil, this.ports.reportedZone())}.`
          : `Today’s investigation cap ($${stored.config.caps.investigationUsdPerDay.toFixed(2)}) is reached. Raise it in Settings › Warden, or wait until ${capBackLabel(nowMs, this.ports.reportedZone())}.`,
      );
    const at = new Date(nowMs).toISOString();
    const queue = (state.assignedQueue ?? []).filter(anomaly => anomaly.sessionId !== sessionId);
    const meta = state.queueMeta ?? {};
    const owners = queue.filter(anomaly => meta[anomaly.sessionId]?.origin === 'owner').length;
    const request: WardenAnomaly = {
      kind: 'owner_request',
      sessionId,
      status: target.state.status,
      detail: note ?? 'You asked the Warden to investigate this ferret.',
      since: at,
      ...(target.config.teammate === undefined ? {} : { teammate: target.config.teammate }),
      ...(target.config.label === undefined ? {} : { label: target.config.label }),
    };
    const nextQueue = [...queue.slice(0, owners), request, ...queue.slice(owners)];
    await this.ports.state.write({
      ...state,
      assignedQueue: nextQueue,
      queueMeta: {
        ...meta,
        [sessionId]: { queuedAt: at, origin: 'owner', ...(note === undefined ? {} : { note }) },
      },
    });
    this.ports.journal.record('fleet.warden_investigation_requested', { sessionId, position: owners + 1 });
    return {
      sessionId,
      state: 'queued',
      position: owners + 1,
      message:
        stored.config.maxAssignedWardens === 1
          ? 'Queued. One investigation runs at a time.'
          : `Queued. ${stored.config.maxAssignedWardens} investigations run at a time.`,
    };
  }

  /** Where an owner's request stands after the sweep that followed it. */
  async investigationStatus(sessionId: string): Promise<WardenInvestigateView> {
    const state = parseWardenRuntimeState(await this.ports.state.read());
    const running = state.assignments?.[sessionId];
    if (running !== undefined)
      return {
        sessionId,
        state: 'running',
        wardenSession: running.wardenId,
        message: 'A warden is investigating it now.',
      };
    const index = (state.assignedQueue ?? []).findIndex(anomaly => anomaly.sessionId === sessionId);
    return {
      sessionId,
      state: 'queued',
      ...(index < 0 ? {} : { position: index + 1 }),
      message: 'Queued: it starts when a slot is free.',
    };
  }

  /**
   * The owner leaves a flagged or cleared ferret alone for longer than the Warden would.
   *
   * NARROW, like every blessing: it covers the kinds flagged or cleared on that ferret right now, in the
   * status it holds now, so a new kind of trouble still raises a flag and any change of status ends it.
   * It never SHORTENS a blessing already in force — the later expiry wins — and it takes the ferret out
   * of the investigation queue, because the owner's latest word about it is "leave it". It counts into
   * no streak: the streak measures the Warden's own clears. Refused for a ferret that has finished, and
   * for one with nothing flagged or cleared, where there is nothing to leave alone.
   */
  async leaveAlone(sessionId: string, duration: WardenLeaveDuration): Promise<WardenLeaveView> {
    const target = (await this.ports.fleet.fleet()).find(session => session.config.id === sessionId);
    if (target === undefined) throw new WardenRequestError('not_found', `no ferret ${sessionId}`);
    if (isTerminalStatus(target.state.status))
      throw new WardenRequestError('finished', `${sessionId} has finished, so there is nothing left to watch`);
    const nowMs = this.ports.nowMs();
    const state = parseWardenRuntimeState(await this.ports.state.read());
    const status = target.state.status;
    const store = state.blessings ?? {};
    const current = activeBlessing(store, sessionId, nowMs);
    const kinds = [
      ...new Set([
        ...(state.lastAnomalies ?? [])
          .filter(anomaly => anomaly.sessionId === sessionId && anomaly.status === status)
          .map(anomaly => anomaly.kind)
          // A stuck message is not a judgement a person clears.
          .filter(kind => kind !== 'owner_request' && kind !== 'input_stuck' && kind !== 'inbox_stuck'),
        ...(current?.status === status ? current.kinds : []),
      ]),
    ];
    if (kinds.length === 0)
      throw new WardenRequestError(
        'not_flagged',
        'Nothing about this ferret is flagged or cleared right now, so there is nothing to leave alone.',
      );
    const blessings = mergeBlessing(
      store,
      { sessionId, kinds, status, by: 'owner', ...(duration === 'until_change' ? { untilChange: true } : {}) },
      nowMs,
      LEAVE_MS[duration],
    );
    const blessing = blessings[sessionId] as NonNullable<(typeof blessings)[string]>;
    const how =
      duration === 'until_change'
        ? 'until its status changes'
        : `for ${leftAloneFor((instantMs(blessing.expiresAt) ?? nowMs) - nowMs)}`;
    const at = new Date(nowMs).toISOString();
    const meta = { ...(state.queueMeta ?? {}) };
    delete meta[sessionId];
    await this.ports.state.write(
      this.recordAction(
        {
          ...state,
          blessings,
          assignedQueue: (state.assignedQueue ?? []).filter(anomaly => anomaly.sessionId !== sessionId),
          queueMeta: meta,
        },
        {
          at,
          sessionId,
          action: 'bless',
          outcome: 'done',
          by: 'owner',
          actor: 'owner',
          ...(kinds[0] === undefined ? {} : { anomalyKind: kinds[0] }),
          detail: `You asked the Warden to leave it alone ${how}.`,
        },
      ),
    );
    this.ports.journal.record('fleet.warden_left_alone', { sessionId, duration, kinds, expiresAt: blessing.expiresAt });
    return {
      blessing: blessingViews({ [sessionId]: blessing }, nowMs)[0] as WardenLeaveView['blessing'],
      message: `Left alone ${how}. A new kind of trouble, or a change of status, still raises a flag.`,
    };
  }

  /** The layers in effect and today's spend, from the durable state. */
  private budget(config: WardenConfig, state: WardenRuntimeState, nowMs: number, hasLogin: boolean): TriageBudget {
    const spend = wardenSpend({
      caps: config.caps,
      today: triageDayFor(state.triageDay, nowMs),
      records: state.investigations ?? [],
      ...(state.costAverage === undefined ? {} : { average: state.costAverage }),
      nowMs,
    });
    const layers = effectiveLayers(config.layers, config.enabled, spend, hasLogin);
    const guard = config.layers.jev ? state.guard : undefined;
    return {
      spend,
      layers,
      status: {
        ...layers,
        ...(guard?.lastFailure === undefined ? {} : { guardFailure: guard.lastFailure }),
        ...(guard !== undefined && guardBackingOff(guard, nowMs) && guard.backoffUntil !== undefined
          ? { guardBackoffUntil: guard.backoffUntil }
          : {}),
      },
    };
  }

  /**
   * The ferrets the owner drives, seen and told and nothing more (`driven-sightings.ts`). A failure to tell is said in the log and
   * never stops the sweep.
   */
  private async tellDriven(
    scannable: readonly WardenFleetSession[],
    nowMs: number,
    config: WardenConfig,
    fleet: readonly WardenFleetSession[],
    look: DrivenLook,
  ): Promise<void> {
    if (this.ports.driven === undefined) return;
    try {
      await this.ports.driven.tell(
        drivenSightings(
          scannable,
          nowMs,
          { ...wardenDetectOptions(config), loadFactor: loadFactor(this.ports.fleet.hostLoad?.()) },
          fleet,
          look,
        ),
      );
    } catch (error) {
      this.ports.journal.record('fleet.warden_driven_unread', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * One sweep.
   *
   * `force` is a manual `warden run --spawn`: it bypasses the enabled flag, the
   * spawn gap and the fingerprint suppression, because an operator asking for a
   * check now has already made the decision those gates exist to make for them.
   * It does NOT bypass the concurrency cap or account eligibility — those protect
   * the host and the accounts, not the operator's patience.
   */
  async run(options: { readonly force: boolean }): Promise<WardenRunView> {
    const stored = await this.storedConfig();
    const config = stored.config;
    const login = await this.resolveLogin(config);
    const fleet = await this.ports.fleet.fleet();
    const nowMs = this.ports.nowMs();
    const at = new Date(nowMs).toISOString();

    const scannable = fleet.filter(session => isWardenScannableStatus(session.state.status));
    const raw = detectAnomalies(
      scannable,
      nowMs,
      { ...wardenDetectOptions(config), loadFactor: loadFactor(this.ports.fleet.hostLoad?.()) },
      fleet,
    );
    const unwatched = !this.settings.supervisesMonitors
      ? 'unsupervised'
      : this.ports.fleet.monitorStalled?.() === true
        ? 'stalled'
        : undefined;
    const collapsed = collapseUnwatchedFleet(raw.anomalies, unwatched);
    const detected: WardenDetectResult = { anomalies: collapsed, fingerprint: fingerprintAnomalies(collapsed) };
    // ORPHANED TASKS are flagged beside the ferrets' anomalies and shown with them, but they are about a task,
    // not a ferret: they never reach Jev, an investigation or the spawn fingerprint, which stay the ferrets'
    // own. A task left for a week must not hold the recovery edge of every unrelated anomaly closed.
    const board = await this.readBoard(fleet, config, at);
    const orphans = board === undefined ? [] : detectOrphanedTasks(board, fleet, nowMs);
    // OVERDUE REPORTS, likewise beside them and never to Jev or an investigation: the rule is facts and its
    // remedy a message (`report-overdue.ts`).
    const overdue = await this.detectOverdue(fleet, nowMs);
    // INPUT STUCK, likewise: facts, and a remedy that is the send path's own Enter (`input-stuck.ts`).
    const stuck = await this.detectStuck(fleet, nowMs);
    const stuckFlags = stuck.map(({ sendId: _sendId, ...anomaly }): WardenAnomaly => anomaly);
    // INBOX STUCK, likewise beside them and out of the fingerprint: facts about the daemon's own queue, and a
    // remedy that is the daemon's own safe re-check (`inbox-stuck.ts`). Only once that did not move it is the
    // flag handed to an investigation, whose verdict can do nothing but re-check again.
    const inbox = await this.detectInbox(fleet, nowMs);
    const flagged = [
      ...detected.anomalies,
      ...orphans,
      ...overdue.anomalies,
      ...stuckFlags,
      ...inbox.flags.map(inboxStuckAnomaly),
    ];

    let state = parseWardenRuntimeState(await this.ports.state.read());
    const today = triageDayFor(state.triageDay, nowMs);
    state = this.pruneClears(state, fleet, detected.anomalies, nowMs);
    state = recordSweepFingerprint(state, detected.fingerprint);
    const { asleep: _before, ...kept } = state;
    const asleep = unlooked(state, config, at);
    state = {
      ...kept,
      ...(asleep.length === 0 ? {} : { asleep }),
      lastSweepAt: at,
      scanned: scannedAfter(state.scanned, fleet, scannable, at),
      lastAnomalies: flagged,
      triageDay: { ...today, flags: today.flags + newFlagCount(state.lastAnomalies ?? [], flagged) },
    };
    await this.ports.state.write(state);
    state = await this.closeLeftovers(state, fleet, config, nowMs);
    state = resolveReviveWatch(state, fleet, nowMs);
    const reviveRun = await this.reviveDead(state, fleet, config, nowMs);
    state = reviveRun.state;
    const moveRun = await this.moveLimited(state, fleet, config, nowMs);
    state = moveRun.state;
    // After the revive and the move, and after the machine's one unwatched line is known: what they started or moved is no longer
    // what was seen, and a stalled monitor is no ferret's fault.
    if (options.force || config.enabled)
      await this.tellDriven(scannable, nowMs, config, fleet, {
        unwatched: unwatched !== undefined,
        handled: new Set([...reviveRun.revived, ...moveRun.moved]),
      });
    const anomalies = detected.anomalies.filter(
      anomaly =>
        !reviveRun.revived.has(anomaly.sessionId) &&
        !moveRun.moved.has(anomaly.sessionId) &&
        // Resumed by rule at its reset: the one flag that says it is still waiting there is already answered.
        !(anomaly.kind === 'quota_reset_passed' && moveRun.resumed.has(anomaly.sessionId)),
    );
    // A task whose ferret was just started again has a ferret on it.
    const orphaned = orphans.filter(anomaly => !reviveRun.revived.has(anomaly.sessionId));

    state = await this.handleInbox({ inbox, state, fleet, config, at, force: options.force });
    // A stuck inbox is investigated only where nothing else about the ferret will be: its own anomaly (a frozen
    // process, say) has the remedies a stuck queue's investigation does not, and must never be displaced by it —
    // not even while Jev holds it for a first look. An own anomaly left alone (blessed) or waiting its backoff rung
    // will not be investigated, so it does not hold the inbox's investigation back.
    const byIdNow = new Map(fleet.map(session => [session.config.id, session]));
    const ownInvestigations = new Set(
      anomalies
        .filter(anomaly => {
          if (anomaly.assignedWarden !== true) return false;
          const target = byIdNow.get(anomaly.sessionId);
          if (target !== undefined && isAnomalyBlessed(state.blessings ?? {}, anomaly, target.state.status, nowMs))
            return false;
          return backoffHold(state.backoff ?? {}, anomaly, nowMs, assignedCooldownMs(config)) === undefined;
        })
        .map(anomaly => anomaly.sessionId),
    );
    const inboxInvestigations = inboxStuckForInvestigation(inbox.flags, state.stuckInbox ?? {}).filter(
      anomaly =>
        !reviveRun.revived.has(anomaly.sessionId) &&
        !moveRun.moved.has(anomaly.sessionId) &&
        !ownInvestigations.has(anomaly.sessionId),
    );

    const assigned = await this.runAssigned({
      anomalies: [...anomalies.filter(anomaly => anomaly.assignedWarden === true), ...inboxInvestigations],
      fleet,
      config,
      login,
      state,
      at,
      force: options.force,
    });
    state = markInboxInvestigated(assigned.state, assigned.spawned, at);

    const escalated = await this.escalate({
      anomalies: anomalies.filter(anomaly => anomaly.assignedWarden !== true),
      fleet,
      config,
      login,
      state,
      at,
      force: options.force,
    });
    const priced = await this.priceInvestigations(escalated.state, fleet, at);
    const told =
      board === undefined
        ? priced
        : await this.escalateOrphans({
            orphans: orphaned,
            board,
            fleet,
            state: priced,
            config,
            at,
            force: options.force,
          });
    // A ferret that works alone and stopped without saying done: ONE push, then the way up (`idle-alone.ts`). It goes first, so the
    // overdue nudge of the same silence is not typed a second time.
    const idled = await runIdleAlone({
      idleAlone: this.ports.idleAlone,
      sends: this.ports.exchanges?.sends,
      nudge: async (ferret, message) => await this.ports.remedies.nudge(ferret, message),
      journal: (type, data) => this.ports.journal.record(type, data),
      fleet,
      state: told,
      enabled: options.force || config.enabled,
      mayNudge: config.mayActAlone.nudge,
      overdue: new Set(overdue.anomalies.map(anomaly => anomaly.sessionId)),
      watchSinceMs: this.watchSinceMs,
      cli: this.settings.clientName,
      at,
      down: this.down,
      stretch: loadFactor(this.ports.fleet.hostLoad?.()),
      heldForLoad: this.idleHeldForLoad,
      heldForHour: this.idleHeldForHour,
      lastRows: this.idleRows,
      restartLatch: this.idleRestart,
    });
    this.idleRows = idled.rows;
    this.idleHeldForLoad = idled.heldForLoad;
    this.idleHeldForHour = idled.heldForHour;
    const overdueTold = await this.escalateOverdue({
      ...overdue,
      fleet,
      state: seedOverdueFromIdleAlone(idled.state, overdue.exchanges),
      config,
      at,
      force: options.force,
    });
    const final = await this.handleStuck({ stuck, state: overdueTold, fleet, config, at, force: options.force });
    await this.ports.state.write(final);

    // LAST, and deliberately so. Everything above — detection, the report
    // prompts, the spawn gates — has already been decided and persisted before
    // a single agenda board is opened, which is what makes "ordinary
    // Attention cannot affect the scan" a property of the ORDER rather than a
    // promise. Moving this call earlier would break it.
    await this.reconcileEscalations(anomalies, fleet, {
      config,
      login,
      state: final,
      at,
      spawned: [...assigned.spawned, ...(escalated.outcome.spawned === undefined ? [] : [escalated.outcome.spawned])],
    });

    return {
      sweptAt: at,
      anomalies: [
        ...anomalies,
        ...orphaned,
        ...overdue.anomalies,
        ...stuckFlags,
        ...inbox.flags.map(inboxStuckAnomaly),
      ].map(wireAnomaly),
      ...escalated.outcome,
      ...(assigned.spawned.length === 0 ? {} : { assignedWardens: [...assigned.spawned] }),
    };
  }

  /**
   * Act on what one liveness tick found (`stuck-ladder-sweep.ts`): a quiet ferret is nudged only while the Warden is on and
   * the owner lets it nudge alone, a frozen one is only journalled. Answers whether anything froze and each nudge it typed.
   */
  async reflex(events: readonly (ReflexEvent | LadderEvent)[]): Promise<ReflexResult> {
    return await runReflex(this.ports, (state, action) => this.recordAction(state, action), events);
  }

  /** The ladder's episodes (id → where each stands): the monitor's next tick watches the ones that wait for an answer. */
  async interrupted(): Promise<ReadonlyMap<string, InterruptWatch>> {
    return ladderWatches(parseWardenRuntimeState(await this.ports.state.read()));
  }

  /** One more launch of a ferret, as this Warden heard it: an episode that began before it is for a ferret that is gone. */
  async noteLaunch(sessionId: string): Promise<void> {
    const state = parseWardenRuntimeState(await this.ports.state.read());
    await this.ports.state.write(withLaunch(state, sessionId));
  }

  /**
   * Lists one act that happened outside the sweep (a command prompt answered, `command-prompt.ts`) under Recent actions
   * and in the tally. Written like `reflex`'s: the sweep folds in what another writer added while it ran
   * (`withForeignActions`), so this never drops one and is never dropped.
   */
  async noteAct(action: WardenAction): Promise<void> {
    const state = parseWardenRuntimeState(await this.ports.state.read());
    await this.ports.state.write(this.recordAction(state, action));
  }

  /** The settings in effect, and nothing else — cheap enough to read on every session event. */
  async currentConfig(): Promise<WardenConfig> {
    return parseStoredWardenConfig(await this.ports.config.read()).config;
  }

  /** How often the timer that drives this should fire. */
  async intervalMs(): Promise<number> {
    return sweepIntervalMs(parseStoredWardenConfig(await this.ports.config.read()).config);
  }

  /** The last completed sweep, for the daemon's own health report. */
  async lastSweepAt(): Promise<string | undefined> {
    return parseWardenRuntimeState(await this.ports.state.read()).lastSweepAt;
  }

  /**
   * True when this capability is the secret minted for `targetId`'s live
   * assignment — the only case a warden-held credential may stop a session.
   *
   * Read from the durable state on every call rather than from a cache, so an
   * assignment reconciled away by the last sweep stops authorizing immediately
   * and a daemon restart does not amnesty one.
   */
  async mayStop(capability: string, targetId: string): Promise<boolean> {
    return wardenMayStop(parseWardenRuntimeState(await this.ports.state.read()), capability, targetId);
  }

  // ─── sweep internals ────────────────────────────────────────────────────────

  /**
   * Drop blessings that lapsed, whose session changed status, or whose session
   * vanished — BEFORE anything can be skipped on the strength of one — and with
   * them the clear streaks and Jev's answers that no longer describe a standing
   * flag.
   *
   * The early revocation is journalled: a session that STOPS being skipped must
   * be explicable rather than mysterious.
   */
  private pruneClears(
    state: WardenRuntimeState,
    fleet: readonly WardenFleetSession[],
    anomalies: readonly WardenAnomaly[],
    nowMs: number,
  ): WardenRuntimeState {
    const statuses = new Map(fleet.map(session => [session.config.id, session.state.status]));
    const pruned = reconcileBlessings(state.blessings ?? {}, statuses, nowMs);
    for (const sessionId of pruned.revoked) this.ports.journal.record('fleet.warden_bless_revoked', { sessionId });
    const live = new Set(fleet.filter(session => !isTerminalStatus(session.state.status)).map(s => s.config.id));
    return {
      ...state,
      blessings: pruned.store,
      clearStreaks: reconcileClearStreaks(state.clearStreaks ?? {}, statuses, anomalies, pruned.store, nowMs),
      passedOn: prunePassedOn(state.passedOn ?? [], anomalies),
      jevCapSkips: pruneCapSkips(state.jevCapSkips ?? [], anomalies, nowMs),
      jevBefore: pruneJevBefore(state.jevBefore ?? {}, anomalies),
      backoff: reconcileBackoff(state.backoff ?? {}, live, nowMs),
    };
  }

  /**
   * Clear flags: bless them for a lifetime that doubles with each clear in a row, merged into any
   * blessing the ferret already holds in the same status, and count the clear into the streak.
   */
  private clearFlags(
    state: WardenRuntimeState,
    request: {
      readonly sessionId: string;
      readonly kinds: readonly WardenAnomaly['kind'][];
      readonly status: WardenFleetSession['state']['status'];
      readonly by: 'jev' | 'warden';
      readonly wardenId?: string;
    },
    config: WardenConfig,
    nowMs: number,
  ): { readonly state: WardenRuntimeState; readonly ttlMs: number; readonly streak: number } {
    const streaks = state.clearStreaks ?? {};
    const streak = clearStreak(streaks, request.sessionId, request.kinds, request.status);
    const ttlMs = growingBlessingMs(config.blessMinutes, streak);
    return {
      ttlMs,
      streak,
      state: {
        ...state,
        blessings: mergeBlessing(state.blessings ?? {}, { ...request, streak }, nowMs, ttlMs),
        clearStreaks: recordClears(streaks, request.sessionId, request.kinds, request.status),
      },
    };
  }

  /** Every live warden fleet-wide, assigned and sweep alike — the one budget both
   *  spawn sites draw down. */
  private liveWardens(fleet: readonly WardenFleetSession[], state: WardenRuntimeState): readonly LiveWarden[] {
    const targetByWarden = new Map<string, string>();
    for (const [targetId, record] of Object.entries(state.assignments ?? {}))
      targetByWarden.set(record.wardenId, targetId);
    return fleet
      .filter(session => session.config.label === WARDEN_LABEL && !isTerminalStatus(session.state.status))
      .map(session => {
        const targetId = targetByWarden.get(session.config.id);
        return { wardenId: session.config.id, ...(targetId === undefined ? {} : { targetId }) };
      });
  }

  /**
   * Reconcile finished assignments, then triage and spawn what the gate allows.
   *
   * The reconciliation runs even when there is nothing to spawn and even when
   * the Warden is off: a finished warden left in the assignment record holds
   * its target's slot forever and reads as "still under investigation" on every
   * surface that joins the two — and its verdict, once read, is acted on.
   *
   * WHAT REACHES THE GATE. The owner's own requests always do (they were refused
   * at the door if the Warden is off or the cap is hit). The sweep's flags reach
   * it only while the LLM layer is on. Before that, with the Jev layer on, each
   * NEW flag is put to Jev, which settles what it is sure enough about — leaves
   * it, or acts on it alone (`triage.ts`); a flag Jev hands on with
   * investigations off is the owner's to read, never a spawn. A flag already
   * queued, investigated or cooling down is never put to Jev again — that would
   * pay for the same answer every sweep — and neither is a subject Jev already
   * acted on.
   */
  private async runAssigned(input: {
    readonly anomalies: readonly WardenAnomaly[];
    readonly fleet: readonly WardenFleetSession[];
    readonly config: WardenConfig;
    readonly login: ResolvedWardenLogin;
    readonly state: WardenRuntimeState;
    readonly at: string;
    readonly force: boolean;
  }): Promise<{ readonly state: WardenRuntimeState; readonly spawned: readonly string[] }> {
    const byId = new Map(input.fleet.map(session => [session.config.id, session]));
    const queuedBefore = input.state.assignedQueue ?? [];
    const held = Object.keys(input.state.assignments ?? {}).length > 0;
    if (input.anomalies.length === 0 && queuedBefore.length === 0 && !held) return { state: input.state, spawned: [] };

    // Offline, nothing here acts or changes: no verdict is carried out, no investigator launched, no Jev remedy run or spent.
    if (await this.down()) return { state: input.state, spawned: [] };
    const reconciled = await this.reconcileAssignments(input.state, byId, input.config, input.at);
    let state = reconciled.state;
    // Off: the reconciliation above still had to happen, and its result is
    // persisted, but nothing new is triaged or spawned.
    if (!input.force && !input.config.enabled) {
      await this.ports.state.write(state);
      return { state, spawned: [] };
    }

    const nowMs = this.ports.nowMs();
    const budget = this.budget(input.config, state, nowMs, input.login.usable);
    const investigating = input.force || budget.layers.llm.active;
    const guarding = !input.force && budget.layers.jev.active;
    const meta: Record<string, WardenQueueEntryMeta> = { ...(state.queueMeta ?? {}) };
    // A flag queued while investigations were on is no longer the Warden's to
    // investigate once the owner turns them off. One queued while a cap or a
    // missing login holds them off waits in its place; the owner's own requests
    // always keep theirs.
    // A situation already looked at waits its rung of the backoff, and one already cleared waits for
    // its subject to change (`backoff.ts`) — queued or fresh alike. The owner's requests never wait.
    const backoffBase = assignedCooldownMs(input.config);
    const heldOff = (anomaly: WardenAnomaly): boolean =>
      !input.force &&
      anomaly.kind !== 'owner_request' &&
      backoffHold(state.backoff ?? {}, anomaly, nowMs, backoffBase) !== undefined;
    const queued = queuedBefore.filter(
      anomaly =>
        (investigating || input.config.layers.llm || meta[anomaly.sessionId]?.origin === 'owner') &&
        (meta[anomaly.sessionId]?.origin === 'owner' || !heldOff(anomaly)),
    );
    const isOwnerRequest = (targetId: string): boolean =>
      queued.some(anomaly => anomaly.sessionId === targetId && anomaly.kind === 'owner_request');

    const blessings = state.blessings ?? {};
    const cooldown = assignedCooldownMs(input.config);
    const assignments = state.assignments ?? {};
    const cooldowns = state.assignedCooldowns ?? {};
    const isStillSuspect = (targetId: string): boolean => {
      const target = byId.get(targetId);
      if (target === undefined || isTerminalStatus(target.state.status)) return false;
      if (assignments[targetId] !== undefined) return false;
      // The owner asked: no cooldown applies, and no anomaly needs to persist.
      if (isOwnerRequest(targetId)) return true;
      const cooledAt = Date.parse(cooldowns[targetId] ?? '');
      return input.force || !Number.isFinite(cooledAt) || nowMs - cooledAt >= cooldown;
    };

    // A blessed anomaly must not even become a candidate, so it can never occupy
    // the single warden slot. Narrow: the exact kinds a warden cleared, only
    // while the session still holds the status it was cleared in.
    const unblessed = input.anomalies.filter(anomaly => {
      const target = byId.get(anomaly.sessionId);
      if (heldOff(anomaly)) return false;
      return target === undefined || !isAnomalyBlessed(blessings, anomaly, target.state.status, nowMs);
    });

    const queuedIds = new Set(queued.map(anomaly => anomaly.sessionId));
    const askable = (anomaly: WardenAnomaly): boolean =>
      guarding && !queuedIds.has(anomaly.sessionId) && isStillSuspect(anomaly.sessionId);
    const jev = await this.passThroughJev(unblessed.filter(askable), input.config, state, byId, investigating);
    state = jev.state;
    // Jev switched off by its cap is still a check the owner should see was skipped, once per flag.
    if (!input.force && jevCapped(budget.layers.jev)) {
      const unasked = unblessed.filter(
        anomaly => !queuedIds.has(anomaly.sessionId) && isStillSuspect(anomaly.sessionId),
      );
      state = await this.noteCapSkips(state, unasked, input.config, investigating, nowMs);
    }
    const passed = new Set(jev.passed);
    const viaJev = new Set(jev.passed.map(anomaly => anomaly.sessionId));
    const candidates = investigating ? unblessed.filter(anomaly => !askable(anomaly) || passed.has(anomaly)) : [];
    const originOf = (targetId: string): WardenInvestigationOrigin =>
      meta[targetId]?.origin ?? (viaJev.has(targetId) ? 'jev' : 'sweep');

    // A fresh anomaly supersedes a queued copy of the same target: it describes
    // the situation as it is now rather than as it was one sweep ago. The one
    // exception is the owner's request, which no flag may overwrite.
    const anomalyById = new Map<string, WardenAnomaly>();
    // Nor may a stuck inbox overwrite anything: the ferret's own anomaly carries the remedies it needs.
    for (const anomaly of [...queued, ...candidates]) {
      const held = anomalyById.get(anomaly.sessionId);
      // A fresh stuck inbox still supersedes a queued copy of itself, which describes an older look.
      if (
        held?.kind === 'owner_request' ||
        (anomaly.kind === 'inbox_stuck' && held !== undefined && held.kind !== 'inbox_stuck')
      )
        continue;
      anomalyById.set(anomaly.sessionId, anomaly);
    }

    // With investigations off — a cap reached, no login — only the owner's own
    // requests may start; the sweep's queued flags wait for them to come back,
    // in their place.
    const waiting = investigating ? [] : queued.filter(anomaly => anomaly.kind !== 'owner_request');
    const decision = decideAssignedWardens({
      startsHeld: this.ports.investigationsHeld?.() === true,
      maxConcurrent: input.config.maxAssignedWardens,
      live: this.liveWardens(input.fleet, state),
      candidates: candidates.map(anomaly => anomaly.sessionId),
      queued: queued.filter(anomaly => !waiting.includes(anomaly)).map(anomaly => anomaly.sessionId),
      isStillSuspect,
    });

    // The hourly limit and the investigation cap are budgets, not slots: what
    // they hold back is queued, never dropped, and starts once they allow it.
    const spend = budget.spend;
    const allowed = input.force
      ? decision.spawn.length
      : spend.capsHit.includes('investigation')
        ? 0
        : Math.max(0, input.config.caps.maxInvestigationsPerHour - spend.investigationsLastHour);
    const spawnNow = decision.spawn.slice(0, allowed);
    const heldBack = decision.spawn.slice(allowed);

    const spawned: string[] = [];
    /** Targets skipped because every account was ineligible. Queued, never
     *  cooled down, so the next sweep after any account recovers retries them. */
    const deferred: string[] = [];
    let nextAssignments = { ...assignments };
    let nextCooldowns = { ...cooldowns };
    let records = state.investigations ?? [];
    for (const targetId of spawnNow) {
      if (this.ports.investigationsHeld?.() === true) {
        deferred.push(targetId);
        continue;
      }
      const anomaly = anomalyById.get(targetId);
      let target = byId.get(targetId);
      if (anomaly === undefined || target === undefined) continue;
      const reportPath = this.ports.artifacts.reportPath(input.at, targetId);
      const targetLaunch = await this.capturedLaunch(targetId);
      // Capture the launch BEFORE reading the facts handed to this investigator.
      if (targetLaunch !== undefined) {
        target = (await this.ports.fleet.fleet()).find(session => session.config.id === targetId);
        if (target === undefined || isTerminalStatus(target.state.status)) continue;
      }
      const capability = this.ports.capabilities();
      // Rotate accounts per spawn; a refused start falls back within this sweep.
      const result = await this.spawnOnAnyAccount(
        input.login.accounts,
        input.config,
        state,
        {
          name: `Investigate ${target.config.teammate === undefined ? targetId.slice(0, 8) : displayAgentName(target.config.teammate)}`,
          prompt: buildAssignedWardenPrompt(anomaly, target, this.settings),
          cwd: this.settings.wardenCwd,
          effort: input.config.investigation.effort,
          stopCapability: capability,
        },
        { targetId },
        // A second look on a ferret: never on its own login, never on the account or model of the last look.
        {
          ownLogins: await this.runtimesOnLoginOf(target.config.agent, input.login.accounts),
        },
      );
      state = result.state;
      if (result.started === undefined) {
        // The internet is down (the start chokepoint refused): the target is queued, never charged or cooled.
        if (result.exhausted || result.held === true || result.offline === true) {
          deferred.push(targetId);
          continue;
        }
        // The target cooldown damps a genuinely target-scoped failure and stops a
        // same-sweep hot loop; the STRIKES are what route the next spawn to
        // another account, which is the fault that actually needs routing.
        nextCooldowns = { ...nextCooldowns, [targetId]: input.at };
        delete meta[targetId];
        continue;
      }
      const { facts, selection } = result.started;
      const investigator = result.started.investigator;
      await this.writeProvenance(reportPath, facts, selection, targetId, investigator);
      // Only the kind shown to this investigator may borrow its verdict.
      nextAssignments = {
        ...nextAssignments,
        [targetId]: {
          wardenId: facts.sessionId,
          spawnedAt: input.at,
          capability,
          kinds: [anomaly.kind],
          reportPath,
          ...(targetLaunch === undefined ? {} : { targetLaunch }),
          ...(anomaly.subject === undefined ? {} : { subject: anomaly.subject }),
        },
      };
      records = [
        {
          id: facts.sessionId,
          scope: 'session',
          origin: anomaly.kind === 'owner_request' ? 'owner' : originOf(targetId),
          targetId,
          anomalyKind: anomaly.kind,
          startedAt: input.at,
          reportPath,
          agent: facts.agent,
          ...(facts.model === undefined ? {} : { model: facts.model }),
          ...(investigator === undefined ? {} : { wardenName: investigator }),
          jev: jevBeforeInvestigation({
            kind: anomaly.kind,
            ...optionalLast(state.jevBefore?.[jevHandoffKey(targetId, anomaly.kind)]),
            jevOn: input.config.layers.jev,
            force: input.force,
          }),
        },
        ...records,
      ];
      // The investigation looks for itself: once it is done, a flag that still stands is put to Jev afresh —
      // and what Jev said before is this investigation's, not the next one's.
      state = {
        ...state,
        passedOn: forgetPassedOn(state.passedOn ?? [], targetId),
        jevBefore: forgetJevBefore(state.jevBefore ?? {}, targetId, anomaly.kind),
      };
      delete meta[targetId];
      spawned.push(facts.sessionId);
      this.ports.journal.record('fleet.warden_assigned', {
        wardenId: facts.sessionId,
        ...(investigator === undefined ? {} : { investigator: displaySystemCallsign(investigator) }),
        targetId,
        kind: anomaly.kind,
        reportPath,
      });
    }

    if (decision.dropped.length > 0)
      this.ports.journal.record('fleet.warden_dequeued', { targets: decision.dropped, reason: 'recovered' });
    for (const targetId of decision.dropped) delete meta[targetId];

    const carried = [
      ...[...deferred, ...heldBack, ...decision.queue]
        .map(targetId => anomalyById.get(targetId))
        .filter((anomaly): anomaly is WardenAnomaly => anomaly !== undefined),
      ...waiting,
    ];
    for (const anomaly of carried)
      meta[anomaly.sessionId] ??= {
        queuedAt: input.at,
        origin: anomaly.kind === 'owner_request' ? 'owner' : originOf(anomaly.sessionId),
      };
    for (const targetId of Object.keys(meta))
      if (!carried.some(anomaly => anomaly.sessionId === targetId)) delete meta[targetId];
    state = {
      ...state,
      assignments: nextAssignments,
      assignedCooldowns: nextCooldowns,
      assignedQueue: carried,
      queueMeta: meta,
      investigations: retainRecords(records, input.at.slice(0, 10), WARDEN_HISTORY_LIMIT),
    };
    await this.ports.state.write(state);
    return { state, spawned };
  }

  /**
   * Put flags to Jev, once each, and return the ones it handed on — to an investigation when one can
   * follow, to the owner otherwise.
   *
   * A flag Jev already handed on while it stands is handed on again without a call. Once today's Jev
   * cap is reached part-way, the rest are handed on unasked: the cap turns off Jev, not the layers
   * after it. Only a REAL answer is remembered — a failure, a back-off or an unredactable snapshot is
   * asked again next sweep, so a blip never becomes a permanent "Jev could not settle it".
   *
   * ONE TRY: a subject Jev already acted on is not asked about again. While the act still has time to
   * land the flag is neither asked about nor handed on; after that it is handed on unasked.
   */
  private async passThroughJev(
    anomalies: readonly WardenAnomaly[],
    config: WardenConfig,
    state: WardenRuntimeState,
    byId: ReadonlyMap<string, WardenFleetSession>,
    investigating: boolean,
  ): Promise<{
    readonly state: WardenRuntimeState;
    readonly passed: readonly WardenAnomaly[];
    /** Jev was refused at its chokepoint (the internet is down): what it was to judge is neither settled nor handed on. */
    readonly offline: boolean;
  }> {
    if (jevHeldBy(this.ports))
      return { state: noteJevBusy(state, anomalies, this.ports.journal), passed: [], offline: false };
    let next = state;
    const passed: WardenAnomaly[] = [];
    let capped = false;
    let offline = false;
    const nowMs = this.ports.nowMs();
    for (const anomaly of anomalies) {
      if (jevHeldBy(this.ports)) break;
      const key = passedOnKey(anomaly);
      const tried = jevActStanding(next.backoff ?? {}, anomaly, nowMs);
      if (tried?.standing === 'landing') continue;
      if (tried?.standing === 'escalate') {
        passed.push(anomaly);
        if (!(next.passedOn ?? []).includes(key)) next = this.handOnAfterAct(next, anomaly, key, nowMs);
        continue;
      }
      if ((next.passedOn ?? []).includes(key)) {
        passed.push(anomaly);
        continue;
      }
      // A flag Jev cannot judge — or whose ferret the daemon cannot read the tree's facts from — is handed
      // on unasked, and remembered so it is noted once, not per sweep.
      const target = byId.get(anomaly.sessionId);
      if (!jevJudges(anomaly) || target === undefined) {
        passed.push(anomaly);
        this.ports.journal.record('fleet.warden_jev_handed_on', {
          sessionId: anomaly.sessionId,
          kind: anomaly.kind,
          why: 'not_judgeable',
        });
        next = withJevBefore(
          withJevHandoff(
            { ...next, passedOn: [...(next.passedOn ?? []), key] },
            anomaly,
            { why: 'not_judgeable', confidence: 0 },
            nowMs,
          ),
          anomaly,
          { verdict: 'not_asked', why: 'not_judgeable' },
        );
        continue;
      }
      if (capped) {
        passed.push(anomaly);
        next = await this.noteCapSkip(next, anomaly, config, investigating, nowMs);
        continue;
      }
      const guarded = await this.askGuard(anomaly, target, config, next, investigating);
      next = guarded.state;
      if (guarded.offline === true) {
        offline = true;
        continue;
      }
      if (guarded.outcome === undefined) {
        capped = true;
        passed.push(anomaly);
        next = await this.noteCapSkip(next, anomaly, config, investigating, nowMs);
        continue;
      }
      if (guarded.settled) continue;
      passed.push(anomaly);
      if (guarded.decided) next = { ...next, passedOn: [...(next.passedOn ?? []), key] };
      // Why it was handed on, for the owner's notification when no investigation can follow (`owner-routes.ts`).
      if (guarded.outcome.kind === 'escalate')
        next = withJevHandoff(
          next,
          anomaly,
          {
            ...guarded.outcome,
            ...(guarded.path === undefined ? {} : { path: guarded.path }),
            ...(guarded.node === undefined ? {} : { node: guarded.node }),
          },
          nowMs,
        );
    }
    return { state: next, passed, offline };
  }

  /**
   * Hand on, once, a flag Jev already acted on: journal it, and — when the act was on this very subject
   * — take the act back out of today's savings, since the flag it did not settle is now someone else's.
   */
  private handOnAfterAct(
    state: WardenRuntimeState,
    anomaly: WardenAnomaly,
    key: string,
    nowMs: number,
  ): WardenRuntimeState {
    const acted = state.backoff?.[`${anomaly.sessionId}|${anomaly.kind}`]?.jevActed;
    const same = acted?.subject === jevSubject(anomaly);
    this.ports.journal.record('fleet.warden_jev_handed_on', {
      sessionId: anomaly.sessionId,
      kind: anomaly.kind,
      why: 'already_acted',
      ...(acted === undefined ? {} : { action: acted.action, actedAt: acted.at, sameSubject: same }),
    });
    const today = triageDayFor(state.triageDay, nowMs);
    const handedOn = withJevHandoff(state, anomaly, { why: 'already_acted', confidence: 0 }, nowMs);
    const before = state.jevBefore?.[jevHandoffKey(anomaly.sessionId, anomaly.kind)];
    return {
      ...(before === undefined
        ? withJevBefore(handedOn, anomaly, { verdict: 'not_asked', why: 'already_acted' })
        : handedOn),
      passedOn: [...(state.passedOn ?? []), key],
      triageDay: same ? retractJevAction(today, instantMs(acted?.at)) : today,
    };
  }

  /**
   * Put one flag to Jev under its cap/backoff; never send a snapshot the redactor cannot scrub.
   * Capture the launch before fresh facts. LEAVE grows the clear; ACT uses shared remedies and dedupe.
   * Decided means a real answer; settled means LEAVE or a completed act. Hand everything else on,
   * or hold it for the owner when no investigation can follow.
   */
  private async askGuard(
    anomaly: WardenAnomaly,
    target: WardenFleetSession,
    config: WardenConfig,
    state: WardenRuntimeState,
    investigating: boolean,
  ): Promise<{
    readonly state: WardenRuntimeState;
    readonly outcome?: WardenGuardOutcome;
    /** The internet is down: Jev was not called and nothing was recorded. */
    readonly offline?: true;
    readonly decided?: boolean;
    readonly settled?: boolean;
    readonly path?: readonly WardenJevPathStep[];
    readonly node?: string;
  }> {
    const nowMs = this.ports.nowMs();
    const targetLaunch = await this.capturedLaunch(anomaly.sessionId);
    if (targetLaunch !== undefined) {
      const current = (await this.ports.fleet.fleet()).find(session => session.config.id === anomaly.sessionId);
      if (current === undefined || isTerminalStatus(current.state.status)) return { state };
      target = current;
    }
    const at = new Date(nowMs).toISOString();
    const today = triageDayFor(state.triageDay, nowMs);
    if (!jevWithinBudget(today, config.caps, nowMs)) return { state };
    const health = state.guard ?? {};
    if (guardBackingOff(health, nowMs))
      return {
        state: withJevBefore(state, anomaly, { verdict: 'not_asked', why: 'backoff' }),
        outcome: { kind: 'escalate', why: 'failed', confidence: 0 },
      };

    // The tree's facts are the daemon's own: answered here, never asked of Jev (`jev-tree.ts`).
    const facts = jevFactsOf({
      anomaly,
      view: target,
      actions: state.actions ?? [],
      windowMs: wardenDetectOptions(config).susThinkingSeconds * 1_000,
      nowMs,
    });
    const offered = jevActsFor(anomaly);
    const plan = reachableJudgements(facts);
    const evidence = await this.ports.evidence.evidence(anomaly.sessionId).catch(() => ({ recentTurns: [] }));
    let snapshot: Awaited<ReturnType<typeof redactTriageSnapshot>>;
    try {
      const shown = triageSnapshotOf(anomaly, evidence);
      snapshot = await redactTriageSnapshot(
        { ...shown, facts: { ...shown.facts, ...jevFactScalars(facts, target, nowMs) }, acts: [] },
        this.ports.redactor,
      );
    } catch {
      this.ports.journal.record('fleet.warden_guard_unredacted', { sessionId: anomaly.sessionId, kind: anomaly.kind });
      return {
        state: withJevBefore({ ...state, guard: { ...health, lastFailure: { code: 'unredacted', at } } }, anomaly, {
          verdict: 'not_asked',
          why: 'unredacted',
        }),
        outcome: { kind: 'escalate', why: 'failed', confidence: 0, failure: 'unredacted' },
      };
    }
    // ONE call per flag: every judgement still open after the facts, each its own yes/no question.
    const request = {
      snapshot,
      questions: plan.judgements.map(id => ({ id, ...JEV_JUDGEMENT_QUESTIONS[id] })),
      ...(plan.nudgeMessages === undefined || !offered.includes('nudge') ? {} : { nudgeMessages: plan.nudgeMessages }),
    };
    // This ask's own estimate must fit the day and the hour with what is spent (the first ask is no exception to the stop): one that
    // does not is not sent, and is said once on the page like any flag Jev's cap kept from being asked.
    const askChars = judgeAskChars(request, config.guard.model);
    // With the one stop bound the room is claimed in ONE step (what every lane has stored or on its way counts); a day that cannot be read is closed.
    const ticket =
      this.ports.spend === undefined ? undefined : await this.ports.spend.claim(askChars).catch(() => undefined);
    if (
      this.ports.spend === undefined
        ? !jevWithinBudget(today, config.caps, nowMs, estimateAskUsd(askChars, config.guard.usdPerMillionInputTokens))
        : ticket === undefined
    )
      return { state: await this.noteCapSkip(state, anomaly, config, investigating, nowMs) };
    const asked = await this.judge(config, request);
    ticket?.settle(asked === undefined ? 0 : costToBook(asked));
    // The provider was never called: nothing is recorded (no failure, no backoff, no spend) and the flag is asked again later.
    if (asked === undefined) return { state, offline: true };
    const judgement: JevJudgement = asked;
    const tree = treeResponse(facts, judgement, {
      leaveThreshold: config.guard.threshold,
      offered,
      acts: config.jevActs,
      mayActAlone: config.mayActAlone,
    });
    const { decision, outcome } = tree;
    const traced = {
      ...(tree.path === undefined ? {} : { path: tree.path }),
      ...(tree.node === undefined ? {} : { node: tree.node }),
    };
    let next: WardenRuntimeState = {
      ...state,
      triageDay: recordGuardDecision(
        today,
        this.ports.spend === undefined ? decision : withoutCost(decision),
        outcome,
        nowMs,
      ),
      guard: guardHealthAfter(health, decision, nowMs),
    };
    this.ports.journal.record('fleet.warden_guarded', {
      sessionId: anomaly.sessionId,
      kind: anomaly.kind,
      verdict: decision.verdict,
      outcome: outcome.kind,
      confidence: outcome.confidence,
      ...(outcome.kind === 'escalate' ? { why: outcome.why, route: investigating ? 'investigation' : 'owner' } : {}),
      ...(decision.failure === undefined ? {} : { failure: decision.failure.code }),
      ...(tree.leaf === undefined ? {} : { leaf: tree.leaf }),
      ...traced,
    });
    const decided = decision.failure === undefined;
    const check = (took?: boolean) =>
      jevCheckOf({
        anomaly,
        decision,
        outcome,
        route: investigating ? 'investigation' : 'owner',
        nowMs,
        ...(took === undefined ? {} : { took }),
        ...traced,
      });
    const base = {
      at,
      sessionId: anomaly.sessionId,
      by: 'jev' as const,
      actor: 'jev' as const,
      anomalyKind: anomaly.kind,
      confidence: outcome.confidence,
      ...(decision.reason === undefined ? {} : { reason: decision.reason }),
    };
    if (outcome.kind === 'leave') {
      const cleared = this.clearFlags(
        next,
        { sessionId: anomaly.sessionId, kinds: [anomaly.kind], status: target.state.status, by: 'jev' },
        config,
        nowMs,
      );
      // Jev's confident leave holds this subject like an investigation's LEAVE: until it changes.
      next = { ...cleared.state, backoff: recordLook(cleared.state.backoff ?? {}, anomaly, nowMs, true) };
      next = this.recordAction(next, {
        ...base,
        action: 'bless',
        outcome: 'done',
        detail: `Jev was ${Math.round(outcome.confidence * 100)}% sure it is healthy, so this flag is left alone ${leftAloneNote(anomaly.subject, cleared.ttlMs, cleared.streak)}.`,
      });
      return { state: await this.noteJevCheck(next, check()), outcome, decided, settled: true, ...traced };
    }
    if (outcome.kind === 'act') {
      const act: WardenVerdictAct = { action: outcome.act, reason: outcome.reason };
      const sure = `Jev, ${Math.round(outcome.confidence * 100)}% sure`;
      const done = await this.carryOut(
        next,
        anomaly.sessionId,
        act,
        { ...base, action: act.action },
        {
          detail: (result, error) => jevActDetail(act.action, act.reason, outcome.confidence, result, error),
          nudge: jevNudgeMessage(outcome.message ?? ''),
          stopReason: `${sure}: ${act.reason}`,
          // Jev judges ONE flag from that ferret's own facts, so its words are about the ferret it is told to.
          resumeReason: act.reason,
          targetLaunch,
        },
      );
      next = await this.noteJevCheck(done.state, check(done.done));
      if (!done.done) return { state: next, outcome, decided, settled: false, ...traced };
      next = {
        ...next,
        triageDay: recordJevAction(next.triageDay ?? today),
        backoff: recordJevAct(next.backoff ?? {}, anomaly, nowMs, outcome.act, assignedCooldownMs(config)),
      };
      return { state: next, outcome, decided, settled: true, ...traced };
    }
    if (outcome.kind === 'escalate' && outcome.recommends !== undefined && !investigating) {
      this.ports.journal.record('fleet.warden_action_held', {
        targetId: anomaly.sessionId,
        action: outcome.recommends,
        by: 'jev',
        confidence: outcome.confidence,
        ...(decision.reason === undefined ? {} : { reason: decision.reason }),
      });
      next = this.recordAction(next, {
        ...base,
        action: outcome.recommends,
        outcome: 'held',
        detail: jevActDetail(outcome.recommends, decision.reason ?? outcome.recommends, outcome.confidence, 'held'),
      });
    }
    return { state: await this.noteJevCheck(next, check()), outcome, decided, settled: false, ...traced };
  }

  /**
   * Write one of Jev's checks beside the reports and count it into its day. A record that cannot be
   * written costs that record — said in the journal — and never the sweep: the flag is already decided.
   */
  private async noteJevCheck(state: WardenRuntimeState, check: WardenJevCheck): Promise<WardenRuntimeState> {
    await this.ports.jevChecks.append(check).catch((error: unknown) => {
      this.ports.journal.record('fleet.warden_jev_check_unwritten', {
        sessionId: check.sessionId,
        kind: check.anomalyKind,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    const counted = recordWardenJevCheck(state, check);
    // A healthy check settled its flag: there is nothing for an investigation to say Jev did first.
    return check.verdict === 'healthy'
      ? counted
      : withJevBefore(
          counted,
          { sessionId: check.sessionId, kind: check.anomalyKind },
          jevBeforeOf({ ...check, verdict: check.verdict }),
        );
  }

  /**
   * Note every flag the sweep hands on without asking Jev because its cap is spent: those Jev would have
   * been asked about — not one it already answered while it stands, nor one it never judges.
   */
  private async noteCapSkips(
    state: WardenRuntimeState,
    anomalies: readonly WardenAnomaly[],
    config: WardenConfig,
    investigating: boolean,
    nowMs: number,
  ): Promise<WardenRuntimeState> {
    let next = state;
    for (const anomaly of anomalies) {
      if ((next.passedOn ?? []).includes(passedOnKey(anomaly)) || !jevJudges(anomaly)) continue;
      next = await this.noteCapSkip(next, anomaly, config, investigating, nowMs);
    }
    return next;
  }

  /**
   * Note, once while it stands, a flag handed on without asking Jev because its cap — the day's, or this
   * hour's share of it — is spent. Handed on again every sweep, it is written down only the first time.
   */
  private async noteCapSkip(
    state: WardenRuntimeState,
    anomaly: WardenAnomaly,
    config: WardenConfig,
    investigating: boolean,
    nowMs: number,
  ): Promise<WardenRuntimeState> {
    const today = triageDayFor(state.triageDay, nowMs);
    const key = capSkipKey(anomaly, today.day);
    if ((state.jevCapSkips ?? []).includes(key)) return state;
    const why = today.jevUsd >= config.caps.jevUsdPerDay ? 'jev_cap' : 'jev_paced';
    const skip = jevCapSkipOf(anomaly, why, investigating ? 'investigation' : 'owner', nowMs);
    return this.noteJevCheck({ ...state, jevCapSkips: [...(state.jevCapSkips ?? []), key] }, skip);
  }

  /**
   * Close what finished ferrets left running, by rule (`leftovers.ts`): no Jev, no investigation, no
   * spend. Only while the Warden is on, and only alone when the owner lets it close leftovers alone —
   * otherwise the recommendation is put in front of them, once per leftover. Every close, hold and
   * failure is listed under Recent actions and journalled.
   */
  private async closeLeftovers(
    state: WardenRuntimeState,
    fleet: readonly WardenFleetSession[],
    config: WardenConfig,
    nowMs: number,
  ): Promise<WardenRuntimeState> {
    if (!config.enabled) return state;
    const at = new Date(nowMs).toISOString();
    let next = state;
    for (const candidate of leftoverBrowserCandidates(fleet, nowMs, { tickSeconds: DEFAULT_TICK_SECONDS })) {
      const base = {
        at,
        sessionId: candidate.sessionId,
        action: 'close_leftover' as const,
        by: 'warden' as const,
        actor: 'auto' as const,
      };
      // Said once per leftover: a hold or a failure repeated every sweep would bury the list.
      const said = (next.actions ?? []).some(
        action =>
          action.sessionId === candidate.sessionId &&
          action.action === 'close_leftover' &&
          action.outcome !== 'done' &&
          (instantMs(action.at) ?? 0) >= (instantMs(candidate.since) ?? 0),
      );
      if (said) continue;
      if (!config.mayActAlone.closeLeftovers) {
        next = this.recordAction(next, {
          ...base,
          outcome: 'held',
          detail:
            'A browser this ferret launched is still running after its turn ended. The Warden would close it (never the ferret), but closing leftovers alone is off — turn on Close leftover browsers in Settings › Warden, or close it from the ferret’s terminal.',
        });
        continue;
      }
      try {
        const { closed, leftAlone } = await this.ports.remedies.closeLeftoverBrowsers(candidate.sessionId);
        const left = leftAloneSentence(leftAlone);
        const refused = leftAlone.filter(browser => browser.why === 'signal-refused').length;
        if (closed > 0) {
          next = this.recordAction(next, {
            ...base,
            outcome: 'done',
            detail: `Closed ${closed === 1 ? 'a leftover browser' : `${closed} leftover browsers`}: its turn had ended and nothing else of its own was running. The ferret itself was not touched.${left}`,
          });
          this.ports.journal.record('fleet.warden_leftover_closed', {
            sessionId: candidate.sessionId,
            browsers: closed,
            since: candidate.since,
            leftAlone,
          });
        } else if (refused > 0) {
          // Every browser it could prove refused the signal: the close did not take.
          next = this.recordAction(next, {
            ...base,
            outcome: 'failed',
            detail: `Closing its leftover browser did not take: the signal was refused.${left}`,
          });
        } else if (leftAlone.length > 0) {
          // Nothing it could prove was there to close. A pid it could not prove ownership of is shown to the owner
          // (held); `gone` / `tool-running` alone are a race, not an ownership question, so they are journal-only.
          if (leftAloneUnproved(leftAlone))
            next = this.recordAction(next, {
              ...base,
              outcome: 'held',
              detail: `A browser this ferret launched is still running after its turn ended, but the Warden could not prove it is the ferret’s own, so it closed nothing.${left}`,
            });
          this.ports.journal.record('fleet.warden_leftover_left_alone', {
            sessionId: candidate.sessionId,
            since: candidate.since,
            leftAlone,
          });
        }
      } catch (error) {
        // The link went between the check and the close: nothing was closed. Not a failure, nothing recorded: it is tried again online.
        if (error instanceof OfflineRefusedError) continue;
        next = this.recordAction(next, {
          ...base,
          outcome: 'failed',
          detail: `Closing its leftover browser did not take: ${failureMessage(error)}.`,
        });
      }
    }
    return next;
  }

  /**
   * The outward-act gate. `fresh` forgets the cached verdict and asks again (after a launch failed, whose cause the cache cannot know).
   * Everything that acts calls it as the LAST step before the act, with no await between this answer and the act: the shared verdict is
   * read once more, synchronously, so a verdict that turned while this answer was on its way is still seen.
   */
  private readonly down = async (fresh?: true): Promise<boolean> =>
    (await this.ports.offline?.(fresh).catch(() => false)) === true || this.ports.offlineKnown?.() === true;

  /**
   * Revive what died abnormally, by rule (`revive.ts`): no Jev, no investigation, no spend. Each wave is
   * written as it completes, so a daemon that dies mid-cascade has already spent those cooldowns. A session
   * revived here is not flagged as dead on this same pass: the caller drops it from the anomalies.
   */
  private async reviveDead(
    state: WardenRuntimeState,
    fleet: readonly WardenFleetSession[],
    config: WardenConfig,
    nowMs: number,
  ): Promise<{ readonly state: WardenRuntimeState; readonly revived: ReadonlySet<string> }> {
    const service = this.ports.revive;
    if (service === undefined) return { state, revived: new Set() };
    // Offline the pass does not run: the service may only WRITE its one row for each ferret that waits (never start, ask or tell).
    const offline = await this.down();
    let next = state;
    const persist = async (revive: WardenRuntimeState['revive'], actions: readonly WardenAction[]): Promise<void> => {
      let written: WardenRuntimeState = { ...next, revive };
      for (const action of actions) written = this.recordAction(written, action);
      next = written;
      await this.ports.state.write(next);
    };
    try {
      if (offline) {
        await service.holdOffline({ fleet, config, revive: state.revive, nowMs }, persist);
        return { state: next, revived: new Set() };
      }
      const result = await service.run({ fleet, config, revive: state.revive, nowMs }, persist);
      return { state: next, revived: result.revived };
    } catch (error) {
      this.ports.journal.record('fleet.warden_revive_failed', { message: failureMessage(error) });
      return { state: next, revived: new Set() };
    }
  }

  /**
   * Move the ferrets whose login hit a limit, by rule (`auto-move-service.ts`): no Jev, no investigation, no
   * spend, and only as far as the owner's `autoMove` setting allows. A ferret moved here is not flagged on this
   * same pass: the caller drops it from the anomalies.
   */
  private async moveLimited(
    state: WardenRuntimeState,
    fleet: readonly WardenFleetSession[],
    config: WardenConfig,
    nowMs: number,
  ): Promise<{
    readonly state: WardenRuntimeState;
    readonly moved: ReadonlySet<string>;
    readonly resumed: ReadonlySet<string>;
  }> {
    const service = this.ports.autoMove;
    if (service === undefined || (await this.down())) return { state, moved: new Set(), resumed: new Set() };
    try {
      // The move ledger is the mover's own, kept under its lock: only what it did is written down here.
      const result = await service.run({ fleet, config, nowMs });
      if (result.actions.length === 0) return { state, moved: result.moved, resumed: result.resumed };
      // A budget stop may have moved a ferret, and written its action, while this sweep ran: fold in every action the
      // store holds from since the sweep began that this sweep has not seen, so this write never drops one.
      const stored = parseWardenRuntimeState(await this.ports.state.read());
      const durable = new Set((stored.actions ?? []).map(wardenActionKey));
      let next = this.withForeignActions(state, stored, nowMs);
      // Keep the durable identity set for the whole batch, even when replay evicts a row from bounded history.
      for (const action of result.actions)
        if (!durable.has(wardenActionKey(action))) next = this.recordAction(next, action);
      await this.ports.state.write(next);
      return { state: next, moved: result.moved, resumed: result.resumed };
    } catch (error) {
      this.ports.journal.record('fleet.warden_auto_move_failed', { message: failureMessage(error) });
      const latest = parseWardenRuntimeState(await this.ports.state.read());
      return { state: this.withForeignActions(state, latest, nowMs), moved: new Set(), resumed: new Set() };
    }
  }

  /**
   * `state` with the actions `stored` holds that it lacks, recorded oldest first — what another writer (a budget
   * stop's move) added after this sweep read the document at `sinceMs`. Recording them again counts them in this
   * state's day too, which the stored copy already did and this one never saw.
   */
  private withForeignActions(
    state: WardenRuntimeState,
    stored: WardenRuntimeState,
    sinceMs: number,
  ): WardenRuntimeState {
    const key = (action: WardenAction): string =>
      `${action.at}|${action.sessionId}|${action.action}|${action.outcome}|${action.detail}`;
    const known = new Set((state.actions ?? []).map(key));
    const foreign = (stored.actions ?? [])
      .filter(action => (instantMs(action.at) ?? 0) >= sinceMs && !known.has(key(action)))
      .toReversed();
    let next = state;
    for (const action of foreign) next = this.recordAction(next, action);
    return next;
  }

  /**
   * Move one ferret now, for a trigger outside the sweep: its login passed its hard budget and it is about to be
   * stopped. Answers whether it is off that login now — moved here, or already by a sweep — so the stop that was
   * coming has nothing left to stop. Total.
   */
  async relocate(sessionId: string, trigger: WardenAutoMoveTrigger): Promise<boolean> {
    const service = this.ports.autoMove;
    if (service === undefined || (await this.down())) return false;
    try {
      const config = parseStoredWardenConfig(await this.ports.config.read()).config;
      if (!moveTriggers(config).has(trigger)) return false;
      const view = (await this.ports.fleet.fleet()).find(session => session.config.id === sessionId);
      const subject = view === undefined ? undefined : subjectOf(view, trigger);
      if (view === undefined || subject === undefined || isTerminalStatus(view.state.status)) return false;
      if (view.config.label?.trim() === WARDEN_LABEL || view.config.wardenLineage === true) return false;
      const result = await service.relocate(subject, config, this.ports.nowMs());
      if (result.action !== undefined) {
        // Read now, not before the move: a sweep may have written while it ran, and its record must survive.
        const latest = parseWardenRuntimeState(await this.ports.state.read());
        await this.ports.state.write(this.recordAction(latest, result.action));
      }
      return result.away;
    } catch (error) {
      this.ports.journal.record('fleet.warden_auto_move_failed', { sessionId, message: failureMessage(error) });
      return false;
    }
  }

  /** A new round of moves of working ferrets begins (`auto-move-working.ts`). */
  async beginWorkingRound(): Promise<void> {
    await this.ports.autoMove?.beginWorkingRound(this.ports.nowMs());
  }

  /** One WORKING ferret near its login's limit, at a break between two steps. `wait`: its next break is tried. Total. */
  async moveWorking(subject: AutoMoveSubject, config: WardenConfig): Promise<'moved' | 'stays' | 'wait'> {
    const service = this.ports.autoMove;
    if (service === undefined || (await this.down())) return 'stays';
    try {
      const result = await service.moveWorking(subject, config, this.ports.nowMs());
      if (result?.action !== undefined) {
        const latest = parseWardenRuntimeState(await this.ports.state.read());
        await this.ports.state.write(this.recordAction(latest, result.action));
      }
      return result?.moved === true ? 'moved' : result?.breakPassed === true ? 'wait' : 'stays';
    } catch (error) {
      this.ports.journal.record('fleet.warden_auto_move_failed', {
        sessionId: subject.id,
        message: failureMessage(error),
      });
      return 'stays';
    }
  }

  /**
   * Newest first, bounded: the list the owner reads as "Recent actions" — and the ONE place an action
   * is counted toward the day's stats, stamped with who acted and, for an investigation's verdict, which
   * investigator it was.
   */
  private recordAction(state: WardenRuntimeState, action: WardenAction): WardenRuntimeState {
    return recordWardenAction(state, action);
  }

  /**
   * Retire assignments whose warden is gone: bless the target when — and only
   * when — the report it left says the session was CLEARED, and carry out what
   * an explicit verdict asks for, as far as the owner allowed.
   *
   * This is the doctrine's sharpest edge. A missing report, an unreadable one, or
   * one whose verdict is anything but `cleared` grants no blessing at all: the
   * target is investigated again next sweep. Blessing on absent evidence would
   * make a session that later breaks invisible for the whole blessing lifetime.
   */
  private async reconcileAssignments(
    state: WardenRuntimeState,
    byId: ReadonlyMap<string, WardenFleetSession>,
    config: WardenConfig,
    at: string,
  ): Promise<{ readonly state: WardenRuntimeState }> {
    const assignments = { ...(state.assignments ?? {}) };
    const cooldowns = { ...(state.assignedCooldowns ?? {}) };
    let next: WardenRuntimeState = state;
    const nowMs = this.ports.nowMs();

    for (const [targetId, record] of Object.entries(assignments)) {
      const warden = byId.get(record.wardenId);
      if (warden !== undefined && !isTerminalStatus(warden.state.status)) continue;
      const before = next;
      const report = await this.ports.artifacts.readReport(record.reportPath).catch(() => undefined);
      const readable = report !== undefined && report.trim() !== '';
      const verdict = readable ? classifyVerdict(report) : undefined;
      next = {
        ...next,
        investigations: (next.investigations ?? []).map(entry =>
          entry.id === record.wardenId
            ? { ...entry, finishedAt: entry.finishedAt ?? at, ...(verdict === undefined ? {} : { verdict }) }
            : entry,
        ),
      };
      next = this.blessIfCleared(next, targetId, record, byId, verdict, config, nowMs, at);
      // Paid for: the next look at the same subject waits a rung longer, and a cleared one waits for it
      // to change. An unreadable report is no answer, so it counts as a look but never as a clearance.
      let backoff = next.backoff ?? {};
      for (const kind of record.kinds)
        backoff = recordLook(
          backoff,
          { sessionId: targetId, kind, subject: record.subject },
          nowMs,
          verdict === 'cleared',
        );
      next = { ...next, backoff };
      if (readable) {
        const acted = await this.actOnVerdict(next, targetId, record, report, byId, config, at);
        // An act the internet refused leaves the investigation OPEN as it was: not finished, not paid for, no cooldown, its
        // assignment kept, so the next online sweep reads the same report and carries the same verdict out.
        if (acted.offline === true) {
          next = before;
          continue;
        }
        next = acted.state;
      }
      delete assignments[targetId];
      cooldowns[targetId] = at;
    }
    return { state: { ...next, assignments, assignedCooldowns: cooldowns } };
  }

  /** Clear the kinds a finished warden was shown — when, and only when, its report says CLEARED. */
  private blessIfCleared(
    state: WardenRuntimeState,
    targetId: string,
    record: WardenAssignmentRecord,
    byId: ReadonlyMap<string, WardenFleetSession>,
    verdict: ReturnType<typeof classifyVerdict> | undefined,
    config: WardenConfig,
    nowMs: number,
    at: string,
  ): WardenRuntimeState {
    const target = byId.get(targetId);
    if (target === undefined || record.kinds.length === 0 || verdict !== 'cleared') return state;
    // A stuck inbox is a fact about the daemon's queue, not a judgement of the ferret: nothing is left alone on it,
    // and its episode is investigated once (`investigatedAt`, `inbox-stuck.ts`).
    if (record.kinds.includes('inbox_stuck')) return state;
    const cleared = this.clearFlags(
      state,
      {
        sessionId: targetId,
        kinds: record.kinds,
        status: target.state.status,
        wardenId: record.wardenId,
        by: 'warden',
      },
      config,
      nowMs,
    );
    this.ports.journal.record('fleet.warden_blessed', {
      targetId,
      wardenId: record.wardenId,
      kinds: record.kinds,
      expiresAt: cleared.state.blessings?.[targetId]?.expiresAt,
      streak: cleared.streak,
    });
    return this.recordAction(cleared.state, {
      at,
      sessionId: targetId,
      action: 'bless',
      outcome: 'done',
      by: 'warden',
      actor: 'llm',
      ...(record.kinds[0] === undefined ? {} : { anomalyKind: record.kinds[0] }),
      reportPath: record.reportPath,
      detail: `The investigation found it healthy, so this flag is left alone ${leftAloneNote(record.subject, cleared.ttlMs, cleared.streak)}.`,
    });
  }

  /**
   * Carry out an explicit verdict, as far as the owner allowed — the ONLY path by which the Warden acts.
   *
   * The marker alone authorizes: a report that drifted off the template is indexed for reading and
   * never executed. A ferret that has finished since is left alone — the verdict judged a situation
   * that no longer exists. An act the owner did not allow is HELD, which puts it in front of them.
   */
  private async actOnVerdict(
    state: WardenRuntimeState,
    targetId: string,
    record: WardenAssignmentRecord,
    report: string,
    byId: ReadonlyMap<string, WardenFleetSession>,
    config: WardenConfig,
    at: string,
  ): Promise<{ readonly state: WardenRuntimeState; readonly offline?: true }> {
    const target = byId.get(targetId);
    if (target === undefined || isTerminalStatus(target.state.status)) return { state };
    const parsed = parseWardenReports([{ path: record.reportPath, content: report, mtimeMs: this.ports.nowMs() }]);
    if (record.kinds.includes('inbox_stuck')) {
      // An investigation of a stuck inbox may only re-run the safe re-check: whatever act its verdict names, the
      // ferret is never messaged, resumed, restarted or stopped for it, and nothing is resent or deleted.
      const asked = verdictAct(
        structuredVerdict(report),
        (parsed.find(entry => entry.targetSession === targetId) ?? parsed[0])?.recommendation,
      );
      if (asked !== undefined) await this.recheckInbox(state, targetId, 'investigation');
      return { state };
    }
    const recommendation = (parsed.find(entry => entry.targetSession === targetId) ?? parsed[0])?.recommendation;
    const act = verdictAct(structuredVerdict(report), recommendation);
    if (act === undefined) return { state };
    const base = {
      at,
      sessionId: targetId,
      action: act.action,
      by: 'warden' as const,
      actor: 'llm' as const,
      ...(record.kinds[0] === undefined ? {} : { anomalyKind: record.kinds[0] }),
      reportPath: record.reportPath,
      ...(act.action === 'failover' ? { agent: act.agent } : {}),
    };
    if (!mayActAlone(act, config.mayActAlone)) {
      this.ports.journal.record('fleet.warden_action_held', { targetId, action: act.action, by: 'warden' });
      return { state: this.recordAction(state, { ...base, outcome: 'held', detail: wardenActDetail(act, 'held') }) };
    }
    const done = await this.carryOut(state, targetId, act, base, {
      detail: (outcome, error) => wardenActDetail(act, outcome, error),
      // Everything TYPED INTO the ferret's own session is a fixed sentence for the flag's class: the investigator's
      // reason is a model's prose about a report that may name other ferrets, and what a ferret is shown is not its.
      nudge: wardenFixedNudge(record.kinds[0]),
      stopReason: wardenFixedStopReason(record.kinds[0]),
      resumeReason: wardenFixedResumeReason(record.kinds[0]),
      targetLaunch: record.targetLaunch,
    });
    return done.offline === true ? { state: done.state, offline: true } : { state: done.state };
  }

  /** Shared verdict route: retain attribution and guard restart by the saved launch and rolling budget. */
  private async carryOut(
    state: WardenRuntimeState,
    targetId: string,
    act: WardenVerdictAct,
    base: Omit<WardenAction, 'outcome' | 'detail'>,
    words: {
      readonly detail: (outcome: 'done' | 'failed', error?: string) => string;
      readonly nudge: string;
      readonly stopReason: string;
      readonly resumeReason: string;
      readonly targetLaunch?: string;
    },
  ): Promise<{ readonly state: WardenRuntimeState; readonly done: boolean; readonly offline?: true }> {
    // Read the fleet afresh: a gone or finished ferret receives no recovery.
    const target = (await this.ports.fleet.fleet()).find(session => session.config.id === targetId);
    if (target === undefined || isTerminalStatus(target.state.status)) return { state, done: false };
    // Everything that waits is done BEFORE the gate: the task the ferret is told of is read here.
    const task =
      (act.action === 'resume' || act.action === 'restart') && target.config.mode === 'auto'
        ? await this.focusCard(targetId)
        : undefined;
    // THE chokepoint of every verdict act (nudge, resume, restart, stop, failover): nothing is done while the internet is down. This is
    // the LAST step before the act, with no await between its answer and the act (a refused act changes nothing and says so: the caller
    // keeps the investigation open).
    if (await this.down()) return { state, done: false, offline: true };
    let routed: { readonly agent: string; readonly note?: string } | undefined;
    try {
      if (act.action === 'failover') routed = await this.routeFailover(target, act.agent);
      else if (act.action === 'nudge') await this.ports.remedies.nudge(targetId, words.nudge);
      else if (act.action === 'resume' || act.action === 'restart') {
        // Only an auto ferret receives a task turn; interactive resumes keep their own turn.
        const message = task === undefined ? undefined : wardenResumeMessage(act.action, words.resumeReason, task);
        if (act.action === 'resume') await this.ports.remedies.resume(targetId, message, WARDEN_SWEEP_ORIGIN);
        else {
          const pass = await this.ports.ladder?.restartReviewed(
            targetId,
            words.targetLaunch,
            message,
            state,
            async next => await this.ports.state.write(next),
          );
          state = pass?.state ?? state;
          // The ladder found the internet down BEFORE its stop: nothing was stopped or started, and the investigation stays open.
          if (pass?.offline === true) return { state, done: false, offline: true };
          if (pass?.act?.outcome !== 'done')
            return {
              state: this.recordAction(state, {
                ...base,
                outcome: pass?.act?.outcome ?? 'held',
                detail:
                  pass?.act?.detail ??
                  'Refused restart: the guarded restart was unavailable, stale or outside its budget.',
              }),
              done: false,
            };
        }
      } else await this.ports.remedies.stop(targetId, words.stopReason);
    } catch (error) {
      // Refused at the call itself: nothing was done, nothing failed. The investigation stays open for the next online sweep.
      if (error instanceof OfflineRefusedError) return { state, done: false, offline: true };
      const message = failureMessage(error);
      this.ports.journal.record('fleet.warden_action_failed', {
        targetId,
        action: act.action,
        by: base.by,
        message,
        ...(base.confidence === undefined ? {} : { confidence: base.confidence }),
        ...(base.reason === undefined ? {} : { reason: base.reason }),
      });
      return {
        state: this.recordAction(state, { ...base, outcome: 'failed', detail: words.detail('failed', message) }),
        done: false,
      };
    }
    this.ports.journal.record('fleet.warden_acted', {
      targetId,
      action: act.action,
      by: base.by,
      ...(base.confidence === undefined ? {} : { confidence: base.confidence }),
      ...(base.reason === undefined ? {} : { reason: base.reason }),
    });
    const moved = act.action === 'failover' && routed !== undefined ? { ...act, agent: routed.agent } : undefined;
    // A failover is only ever proposed (the owner approves it), so it is held: nothing was moved.
    const detail =
      moved === undefined
        ? words.detail('done')
        : `${proposedFailover(moved.agent)}${routed?.note === undefined ? '' : ` ${routed.note}`}`;
    return {
      state: this.recordAction(state, {
        ...base,
        ...(moved === undefined ? {} : { agent: moved.agent }),
        outcome: moved === undefined ? 'done' : 'held',
        detail,
      }),
      done: moved === undefined,
    };
  }

  /**
   * The login an investigation's `MOVE (agent)` really goes to: the one it named when it is ready, else the best
   * ready one, else an error naming every login tried (`auto-move.ts`). Without the mover there is no one to say
   * a login is ready, and the move is refused rather than made blind. The move is only PROPOSED, inside the
   * mover's guard (its lock, the fail-closed owner-hold read, the hourly cap); the owner's approval makes it.
   */
  private async routeFailover(
    target: WardenFleetSession,
    named: string,
  ): Promise<{ readonly agent: string; readonly note?: string }> {
    const service = this.ports.autoMove;
    if (service === undefined) throw new Error(`nothing can check that ${named} is ready, so it was not moved`);
    const { agent, harness } = target.config;
    if (agent === undefined || harness === undefined) throw new Error('it records no login to move from');
    const config = parseStoredWardenConfig(await this.ports.config.read()).config;
    return await service.failover(
      { sessionId: target.config.id, source: { agent, harness }, named },
      config,
      this.ports.nowMs(),
    );
  }

  /** The logins each flagged ferret could be moved to, for the investigation's prompt; none without the mover. */
  private async moveCandidates(
    anomalies: readonly WardenAnomaly[],
    fleet: readonly WardenFleetSession[],
    config: WardenConfig,
  ): Promise<readonly WardenMoveCandidates[] | undefined> {
    if (this.ports.autoMove === undefined) return undefined;
    const flagged = new Set(anomalies.flatMap(item => item.affectedSessionIds ?? [item.sessionId]));
    return await this.ports.autoMove.moveCandidates(
      fleet.filter(session => flagged.has(session.config.id)),
      config,
    );
  }

  /** A ferret's focus task, or `undefined` when there is no board, no task, or it cannot be read. */
  private async focusCard(sessionId: string): Promise<WardenFocusTask | undefined> {
    const port = this.ports.board?.();
    return await port?.focusCard(sessionId).catch(() => undefined);
  }

  /** The board, once per sweep; `undefined` without one, or when it cannot be read — which is said out loud. */
  private async readBoard(
    fleet: readonly WardenFleetSession[],
    config: WardenConfig,
    at: string,
  ): Promise<WardenBoardRead | undefined> {
    const port = this.ports.board?.();
    if (port === undefined) return undefined;
    const state = parseWardenRuntimeState(await this.ports.state.read());
    const told = leadsToldOf(state.orphans ?? {}, fleet, Date.parse(at), unlooked(state, config, at));
    const board = await port.read(told).catch(() => undefined);
    if (board === undefined)
      this.ports.journal.record('fleet.warden_board_blind', {
        reason: 'the board could not be read, so no task was reported orphaned or cleared this sweep',
      });
    return board;
  }

  /**
   * Tell somebody about each orphaned task, once per episode: a live owner ferret gets a message, every other task is
   * a row of the ONE machine item, which a task leaves when a ferret is on it again (`orphans.ts`, `orphan-item.ts`).
   * A message that could not be queued puts the task on the list. Per-card asks an earlier Warden left on ferret
   * boards are closed here, once. Clearing runs with the Warden off, as escalations' does.
   */
  private async escalateOrphans(input: {
    readonly orphans: readonly WardenAnomaly[];
    readonly board: WardenBoardRead;
    readonly fleet: readonly WardenFleetSession[];
    readonly state: WardenRuntimeState;
    readonly config: WardenConfig;
    readonly at: string;
    readonly force: boolean;
  }): Promise<WardenRuntimeState> {
    // The internet is down: nothing is told, listed or remembered, so the next online sweep still finds every orphan new.
    if (await this.down()) return input.state;
    const plan = planOrphanEscalations({
      orphans: input.orphans,
      board: input.board,
      fleet: input.fleet,
      memory: input.state.orphans ?? {},
      enabled: input.force || input.config.enabled,
      clientName: this.settings.clientName,
      nowMs: Date.parse(input.at),
      asleep: input.state.asleep ?? [],
    });
    for (const resolution of plan.resolve) {
      const cleared = await this.ports.orphans.remove(resolution).then(
        () => true,
        () => false,
      );
      if (cleared)
        this.ports.journal.record('fleet.warden_orphan_cleared', {
          taskId: resolution.taskId,
          sessionId: resolution.sessionId,
        });
    }
    const memory: Record<string, OrphanTold> = { ...plan.memory };
    const listed: OrphanedTask[] = [...plan.list];
    let state = input.state;
    for (const tell of plan.tell) {
      let refused = false;
      const typed = await this.ports.remedies.nudge(tell.sessionId, tell.message, 'lead-only').then(
        () => true,
        (error: unknown) => {
          refused = error instanceof OfflineRefusedError;
          return false;
        },
      );
      // Refused at the call because the link went: nothing was told, so neither the owner's list nor the memory hears of it.
      if (refused) {
        delete memory[tell.taskId];
        continue;
      }
      if (typed) {
        memory[tell.taskId] = { assignee: tell.assignee, via: 'owner', to: tell.sessionId, at: input.at };
        this.ports.journal.record('fleet.warden_orphan_told', {
          taskId: tell.taskId,
          via: 'owner',
          sessionId: tell.sessionId,
        });
        // Told to the card's lead, never the owner's phone: Activity says so, once per episode.
        state = this.recordAction(state, {
          at: input.at,
          sessionId: tell.assignee,
          action: 'nudge',
          outcome: 'done',
          by: 'warden',
          anomalyKind: 'orphaned_card',
          detail: `Told its lead ${tell.sessionId}, not the owner: task ${tell.taskId} has nobody working on it.`,
        });
        continue;
      }
      // A message that could not be typed is a row of the list instead.
      listed.push(tell.fallback);
    }
    // The tasks that JOIN the list now: news for the owner, so a closed item is raised again for them. A task the
    // list already held is not, so an item the owner dismissed ("Got it") stays dismissed until one joins.
    const joined = listed.filter(task => memory[task.id] === undefined);
    const landed = await this.syncOrphanItem(listed, joined.length > 0);
    if (landed)
      for (const task of joined) {
        memory[task.id] = orphanListed(task.assignee, input.at);
        this.ports.journal.record('fleet.warden_orphan_told', { taskId: task.id, via: 'list' });
      }
    const { orphans: _previous, ...rest } = state;
    return Object.keys(memory).length === 0 ? rest : { ...rest, orphans: memory };
  }

  /**
   * Keep the ONE machine item current with the tasks listed (closed when there are none), and raise it again for a
   * task that joined. A refusal (the machine's board is full, Asks is off) is tried again next sweep, which is one
   * attempt of one item, never one per task, and the tasks stay news until it lands; it is journalled when the reason
   * changes, not on every repeat of the same one. Says whether it landed.
   */
  private async syncOrphanItem(tasks: readonly OrphanedTask[], announce: boolean): Promise<boolean> {
    const reason = await this.ports.orphans.sync(orphanItem(tasks), announce).then(
      () => undefined,
      (error: unknown) => (error instanceof Error && error.message !== '' ? error.message : 'the Agenda refused it'),
    );
    if (reason !== this.orphanItemRefusal) {
      this.orphanItemRefusal = reason;
      if (reason !== undefined)
        this.ports.journal.record('fleet.warden_orphan_failed', { cards: tasks.length, reason });
    }
    return reason === undefined;
  }

  /**
   * The sub-ferrets whose parent spoke last and whose turn has long ended (`report-overdue.ts`). Only the
   * candidates' ledgers are read; one that cannot be read proves nothing this sweep.
   */
  private async detectOverdue(
    fleet: readonly WardenFleetSession[],
    nowMs: number,
  ): Promise<{
    readonly anomalies: readonly WardenAnomaly[];
    readonly exchanges: ReadonlyMap<string, ParentExchange>;
  }> {
    const reader = this.ports.exchanges;
    if (reader === undefined) return { anomalies: [], exchanges: new Map() };
    const candidates = overdueCandidates(fleet, nowMs);
    const exchanges = new Map<string, ParentExchange>();
    for (const { child, parent } of candidates) {
      const [childSends, parentSends] = await Promise.all([
        reader.sends(child.config.id).catch(() => undefined),
        reader.sends(parent.config.id).catch(() => undefined),
      ]);
      if (childSends === undefined || parentSends === undefined) continue;
      exchanges.set(child.config.id, parentExchangeOf(childSends, parentSends, child.config.id, parent.config.id));
    }
    return { anomalies: detectOverdueReports(candidates, exchanges, nowMs), exchanges };
  }

  /**
   * The ferrets idle with a send of ours stuck in their box (`input-stuck.ts`). Only the candidates' ledgers are
   * read; one that cannot be read proves nothing this sweep.
   */
  private async detectStuck(
    fleet: readonly WardenFleetSession[],
    nowMs: number,
  ): Promise<readonly (WardenAnomaly & { readonly sendId: string })[]> {
    const port = this.ports.stuckInput;
    if (port === undefined) return [];
    const candidates = stuckInputCandidates(fleet, nowMs);
    const ledgers = new Map<string, readonly StuckInputSend[]>();
    const retracted = new Map<string, string>();
    for (const candidate of candidates) {
      const sends = await port.sends(candidate.config.id).catch(() => undefined);
      if (sends === undefined) continue;
      ledgers.set(candidate.config.id, sends);
      // &B153: delivered text the harness took back is invisible to the ledger; only its box shows it.
      if (
        port.retracted === undefined ||
        stuckSendOf(sends, nowMs) !== undefined ||
        !mayHoldRetractedText(sends, nowMs)
      )
        continue;
      const sendId = await port.retracted(candidate.config.id).catch(() => undefined);
      if (sendId !== undefined) retracted.set(candidate.config.id, sendId);
    }
    return detectStuckInput(candidates, ledgers, nowMs, undefined, retracted);
  }

  /**
   * Press Enter once for each new stuck send; when that did not submit it, mark the ferret stalled and name it
   * on the machine notice; take a ferret that recovered off it (`input-stuck.ts`). A notice that could not be
   * written is journalled and not remembered, so the next sweep tries again.
   */
  private async handleStuck(input: {
    readonly stuck: readonly (WardenAnomaly & { readonly sendId: string })[];
    readonly state: WardenRuntimeState;
    readonly fleet: readonly WardenFleetSession[];
    readonly config: WardenConfig;
    readonly at: string;
    readonly force: boolean;
  }): Promise<WardenRuntimeState> {
    const port = this.ports.stuckInput;
    if (port === undefined || (await this.down())) return input.state;
    const plan = planStuckInput({
      stuck: input.stuck,
      memory: input.state.stuckInput ?? {},
      enabled: input.force || input.config.enabled,
      leadGone: leadGoneFrom(input.fleet),
    });
    const memory: Record<string, StuckInputTold> = { ...input.state.stuckInput };
    let state = input.state;
    for (const sessionId of plan.recovered) {
      const cleared = await port.remove(sessionId).then(
        () => true,
        () => false,
      );
      if (!cleared) continue;
      if (memory[sessionId]?.noticedAt !== undefined) await port.clearStalled(sessionId).catch(() => undefined);
      delete memory[sessionId];
      this.ports.journal.record('fleet.warden_input_recovered', { sessionId });
    }
    const byId = new Map(input.stuck.map(anomaly => [anomaly.sessionId, anomaly]));
    const notice = async (
      sessionId: string,
      sendId: string,
      press: Exclude<StuckInputPress, 'absent'> | undefined,
    ): Promise<void> => {
      const anomaly = byId.get(sessionId);
      if (anomaly === undefined) return;
      const line = stuckInputNoticeLine(anomaly, sendId, press);
      await port
        .markStalled(sessionId, `a message (send ${sendId}) sits unsent in its input box`)
        .catch(() => undefined);
      // The lead hears, and Activity says so; the owner's list holds it only when there is no lead to tell.
      const heard = await this.tellLead({
        state,
        fleet: input.fleet,
        sessionId,
        anomalyKind: 'input_stuck',
        at: input.at,
        message: leadNoticeMessage(anomaly.teammate ?? sessionId, sessionId, line),
        detail: 'A message typed into its box was never sent; Enter did not submit it.',
      });
      state = heard.state;
      // Refused at the call because the link went: no notice, no memory; the next online sweep tells the lead.
      if (heard.refused === true) return;
      const posted =
        heard.told ||
        (await port
          .add({ sessionId, title: anomaly.teammate ?? sessionId, line, since: anomaly.since ?? input.at })
          .then(
            () => true,
            () => false,
          ));
      if (!posted) {
        this.ports.journal.record('fleet.warden_input_notice_failed', { sessionId, sendId });
        return;
      }
      const { lead: _before, ...kept } = memory[sessionId] ?? { sendId };
      memory[sessionId] = {
        ...kept,
        sendId,
        noticedAt: input.at,
        ...(heard.lead === undefined ? {} : { lead: heard.lead }),
      };
      this.ports.journal.record('fleet.warden_input_noticed', {
        sessionId,
        sendId,
        ...(press === undefined ? {} : { press }),
      });
    };
    for (const step of plan.steps) {
      if (step.kind === 'notice') {
        await notice(step.sessionId, step.sendId, step.press);
        continue;
      }
      const press = await port.resubmit(step.sessionId, step.sendId).catch((): StuckInputPress => 'refused');
      memory[step.sessionId] = { sendId: step.sendId, pressedAt: input.at, press };
      this.ports.journal.record('fleet.warden_input_resubmitted', {
        sessionId: step.sessionId,
        sendId: step.sendId,
        outcome: press,
      });
      // Submitted: the ferret takes its turn, and the next sweep finds it moving. An empty box proves only that
      // nothing is held now — the message may have been read — so it is neither marked nor noticed. Anything
      // else is escalated now.
      if (press !== 'submitted' && press !== 'absent') await notice(step.sessionId, step.sendId, press);
    }
    const { stuckInput: _previous, ...rest } = state;
    return Object.keys(memory).length === 0 ? rest : { ...rest, stuckInput: memory };
  }

  /**
   * The ferrets whose messages wait in Ferretry's queue far past due (`inbox-stuck.ts`). A queue or ledger that
   * cannot be read proves nothing this sweep.
   */
  private async detectInbox(fleet: readonly WardenFleetSession[], nowMs: number): Promise<InboxRead> {
    const port = this.ports.stuckInbox;
    if (port === undefined) return { flags: [], expired: new Set(), unread: new Set() };
    const candidates = inboxStuckCandidates(fleet);
    const queues = new Map<string, readonly QueuedMessage[]>();
    const ledgers = new Map<string, readonly InboxSend[]>();
    const unread = new Set<string>();
    for (const candidate of candidates) {
      const id = candidate.config.id;
      // A queue untouched for longer than the horizon holds nothing that could be flagged: not read at all.
      const written = await port.queueWrittenAt(id).then(
        at => ({ at }),
        () => undefined,
      );
      if (written === undefined) {
        unread.add(id);
        continue;
      }
      if (written.at === undefined || nowMs - written.at > INBOX_STALE_QUEUE_MS) continue;
      const messages = await port.queue(id).catch(() => undefined);
      if (messages === undefined) {
        unread.add(id);
        continue;
      }
      // A queue with nothing waiting needs no ledger read.
      if (!messages.some(message => message.state === 'queued' || message.state === 'typing')) continue;
      const sends = await port.sends(id).catch(() => undefined);
      if (sends === undefined) {
        unread.add(id);
        continue;
      }
      queues.set(id, messages);
      ledgers.set(id, sends);
    }
    const found = detectInboxStuck(candidates, queues, ledgers, nowMs);
    return { flags: found.flags, expired: new Set(found.expired), unread };
  }

  /**
   * The safe re-check of one stuck inbox, as its cause calls for (`unstickActs`): each act is the daemon's own and
   * verified where it acts, and one that throws does not stop the next. Answers what each did.
   */
  private async runUnstick(
    sessionId: string,
    cause: InboxStuckCause,
  ): Promise<Partial<Record<InboxUnstickAct, string>>> {
    const port = this.ports.stuckInbox;
    if (port === undefined) return {};
    const outcomes: Partial<Record<InboxUnstickAct, string>> = {};
    for (const act of unstickActs(cause)) {
      try {
        if (act === 'tracker_look') await port.trackerLook(sessionId);
        else if (act === 'finish_own_draft') outcomes[act] = await port.finishOwnDraft(sessionId);
        else await port.deliveryLook(sessionId);
        outcomes[act] ??= 'done';
      } catch {
        outcomes[act] = 'failed';
      }
    }
    return outcomes;
  }

  /** An investigation's verdict on a stuck inbox: the same safe re-check once more, for the episode on record. */
  private async recheckInbox(state: WardenRuntimeState, sessionId: string, by: 'investigation'): Promise<void> {
    const told = state.stuckInbox?.[sessionId];
    if (told === undefined) return;
    const outcomes = await this.runUnstick(sessionId, told.cause);
    this.ports.journal.record('fleet.warden_inbox_rechecked', {
      sessionId,
      messageId: told.messageId,
      cause: told.cause,
      by,
      outcomes,
    });
  }

  /**
   * Re-check each new stuck inbox once, safely; name a ferret on the machine notice when that did not move it (a
   * sweep later, the same episode still flagged); take a ferret whose queue moved off it (`inbox-stuck.ts`). A
   * notice that could not be written is journalled and not remembered, so the next sweep tries again.
   */
  private async handleInbox(input: {
    readonly inbox: InboxRead;
    readonly state: WardenRuntimeState;
    readonly fleet: readonly WardenFleetSession[];
    readonly config: WardenConfig;
    readonly at: string;
    readonly force: boolean;
  }): Promise<WardenRuntimeState> {
    const port = this.ports.stuckInbox;
    if (port === undefined || (await this.down())) return input.state;
    const plan = planInboxStuck({
      stuck: input.inbox.flags,
      memory: input.state.stuckInbox ?? {},
      enabled: input.force || input.config.enabled,
      unread: input.inbox.unread,
      leadGone: leadGoneFrom(input.fleet),
    });
    const memory: Record<string, InboxStuckTold> = { ...input.state.stuckInbox };
    let state = input.state;
    for (const sessionId of plan.recovered) {
      const cleared = await port.remove(sessionId).then(
        () => true,
        () => false,
      );
      if (!cleared) continue;
      delete memory[sessionId];
      // Past the horizon is not drained: it is no longer tracked, and says so.
      this.ports.journal.record(
        input.inbox.expired.has(sessionId) ? 'fleet.warden_inbox_expired' : 'fleet.warden_inbox_recovered',
        { sessionId },
      );
    }
    const byId = new Map(input.inbox.flags.map(flag => [flag.sessionId, flag]));
    for (const step of plan.steps) {
      const flag = byId.get(step.sessionId);
      if (flag === undefined) continue;
      if (step.kind === 'unstick') {
        // A usage-limit menu is fixed first, by the existing move; delivery stays the queue's. A forced run with the
        // Warden off re-checks but moves nothing, like the dialog look.
        const view = input.fleet.find(session => session.config.id === step.sessionId);
        const fixed =
          view === undefined || !input.config.enabled
            ? undefined
            : await this.ports.inboxFix?.fix(flag, view, input.config, this.ports.nowMs());
        if (fixed !== undefined) state = this.recordAction(state, fixed);
        const outcomes = await this.runUnstick(step.sessionId, step.cause);
        memory[step.sessionId] = { messageId: step.messageId, cause: step.cause, unstuckAt: input.at };
        this.ports.journal.record('fleet.warden_inbox_rechecked', {
          sessionId: step.sessionId,
          messageId: step.messageId,
          cause: step.cause,
          by: 'sweep',
          outcomes,
        });
        continue;
      }
      // The lead hears, and Activity says so; the owner's list holds it only when there is no lead to tell.
      const line = inboxStuckNoticeLine(flag);
      const heard = await this.tellLead({
        state,
        fleet: input.fleet,
        sessionId: step.sessionId,
        anomalyKind: 'inbox_stuck',
        at: input.at,
        message: leadNoticeMessage(flag.teammate ?? step.sessionId, step.sessionId, line),
        detail: 'Its messages wait in the queue long past due; the safe re-check did not move them.',
      });
      state = heard.state;
      if (heard.refused === true) continue;
      const posted =
        heard.told ||
        (await port
          .add({
            sessionId: step.sessionId,
            title: flag.teammate ?? step.sessionId,
            line,
            since: flag.since ?? input.at,
          })
          .then(
            () => true,
            () => false,
          ));
      if (!posted) {
        this.ports.journal.record('fleet.warden_inbox_notice_failed', {
          sessionId: step.sessionId,
          messageId: step.messageId,
        });
        continue;
      }
      const told = memory[step.sessionId];
      if (told !== undefined) {
        const { lead: _before, ...kept } = told;
        memory[step.sessionId] = {
          ...kept,
          noticedAt: input.at,
          ...(heard.lead === undefined ? {} : { lead: heard.lead }),
        };
      }
      this.ports.journal.record('fleet.warden_inbox_noticed', {
        sessionId: step.sessionId,
        messageId: step.messageId,
        cause: flag.cause,
        waiting: flag.waiting,
      });
    }
    const { stuckInbox: _previous, ...rest } = state;
    return Object.keys(memory).length === 0 ? rest : { ...rest, stuckInbox: memory };
  }

  /**
   * Tell the ferret's lead instead of the owner (`lead.ts`): one message through the ordinary send path, and one
   * entry in Activity naming who was told. `told` is false when there is no lead to tell (the owner is the lead, so
   * the caller lists it quietly) or the message could not be typed (the same fallback; journalled, never retried here).
   */
  private async tellLead(input: {
    readonly state: WardenRuntimeState;
    readonly fleet: readonly WardenFleetSession[];
    readonly sessionId: string;
    readonly anomalyKind: 'input_stuck' | 'inbox_stuck';
    readonly at: string;
    readonly message: string;
    readonly detail: string;
  }): Promise<{
    readonly state: WardenRuntimeState;
    readonly told: boolean;
    readonly lead?: string;
    /** The send was refused at the call because the internet went: nothing happened, so the owner's list must not stand in for the lead. */
    readonly refused?: true;
  }> {
    const lead = leadOf(input.sessionId, new Map(input.fleet.map(session => [session.config.id, session])));
    if (lead === undefined) return { state: input.state, told: false };
    // The one send path (`lead-teller.ts`): the same one the revive and the mover tell a lead through.
    let typed: boolean;
    try {
      typed = await sendToLead(
        {
          nudge: async (to, message) => {
            await this.ports.remedies.nudge(to, message, 'live-lead');
          },
          journal: this.ports.journal,
        },
        { sessionId: input.sessionId, lead, message: input.message, anomalyKind: input.anomalyKind },
      );
    } catch {
      // Only a refusal at the call escapes sendToLead (it answers every other failure with false): nothing was sent.
      return { state: input.state, told: false, refused: true };
    }
    if (!typed) return { state: input.state, told: false };
    return {
      state: this.recordAction(input.state, {
        at: input.at,
        sessionId: input.sessionId,
        action: 'nudge',
        outcome: 'done',
        by: 'warden',
        anomalyKind: input.anomalyKind,
        detail: `Told its lead ${lead}, not the owner. ${input.detail}`,
      }),
      told: true,
      lead,
    };
  }

  /**
   * Nudge each overdue sub-ferret once, then tell its parent (`report-overdue.ts`). A message that could not
   * be typed is journalled and remembered as tried, so it is not tried again this episode: where typing is refused
   * every time, a retry per sweep would fail the same way for every overdue sub-ferret, forever.
   */
  private async escalateOverdue(input: {
    readonly anomalies: readonly WardenAnomaly[];
    readonly exchanges: ReadonlyMap<string, ParentExchange>;
    readonly fleet: readonly WardenFleetSession[];
    readonly state: WardenRuntimeState;
    readonly config: WardenConfig;
    readonly at: string;
    readonly force: boolean;
  }): Promise<WardenRuntimeState> {
    if (await this.down()) return input.state;
    const plan = planOverdueReports({
      overdue: input.anomalies,
      exchanges: input.exchanges,
      fleet: input.fleet,
      memory: input.state.overdue ?? {},
      enabled: input.force || input.config.enabled,
      mayNudge: input.config.mayActAlone.nudge,
      clientName: this.settings.clientName,
      nowMs: Date.parse(input.at),
    });
    const memory: Record<string, OverdueTold> = { ...plan.memory };
    for (const tell of plan.tell) {
      let refused = false;
      const typed = await this.ports.remedies.nudge(tell.sessionId, tell.message).then(
        () => true,
        (error: unknown) => {
          refused = error instanceof OfflineRefusedError;
          return false;
        },
      );
      const child = tell.kind === 'nudge' ? tell.sessionId : tell.child;
      const previous = memory[child]?.asked === tell.asked ? memory[child] : undefined;
      // Refused at the call because the link went: nothing was tried, so nothing is remembered as tried.
      if (refused) {
        if (input.state.overdue?.[child] === undefined) delete memory[child];
        else memory[child] = input.state.overdue[child];
        continue;
      }
      if (!typed) {
        memory[child] =
          tell.kind === 'nudge'
            ? { ...previous, asked: tell.asked, nudgeFailedAt: input.at }
            : { ...previous, asked: tell.asked, parentFailedAt: input.at };
        this.ports.journal.record('fleet.warden_overdue_failed', {
          sessionId: child,
          via: tell.kind,
          to: tell.sessionId,
        });
        continue;
      }
      memory[child] =
        tell.kind === 'nudge'
          ? { ...previous, asked: tell.asked, nudgedAt: input.at }
          : { ...previous, asked: tell.asked, toldParentAt: input.at };
      this.ports.journal.record('fleet.warden_overdue_told', { sessionId: child, via: tell.kind, to: tell.sessionId });
    }
    const { overdue: _previous, ...rest } = input.state;
    return Object.keys(memory).length === 0 ? rest : { ...rest, overdue: memory };
  }

  /**
   * Mark investigations whose warden is gone as finished, and price the finished ones analytics can now
   * read. Pricing is retried each sweep for a day — analytics reads a transcript some time after it
   * ends — and every price that lands updates the running average the savings line and the cap's
   * estimate of an unpriced investigation are drawn from.
   */
  private async priceInvestigations(
    state: WardenRuntimeState,
    fleet: readonly WardenFleetSession[],
    at: string,
  ): Promise<WardenRuntimeState> {
    const records = state.investigations ?? [];
    if (records.length === 0) return state;
    // Live: running in the fleet, holding an assignment, or started by THIS sweep — the fleet was read
    // before it spawned, so a warden it just started is not in that read and must not read as finished.
    const live = new Set([
      ...this.liveWardens(fleet, state).map(warden => warden.wardenId),
      ...Object.values(state.assignments ?? {}).map(assignment => assignment.wardenId),
    ]);
    const nowMs = this.ports.nowMs();
    let average = state.costAverage ?? { count: 0, totalUsd: 0 };
    const priced: WardenInvestigationRecord[] = [];
    for (const record of records) {
      const finished = record.finishedAt ?? (live.has(record.id) || record.startedAt === at ? undefined : at);
      const finishedMs = finished === undefined ? undefined : Date.parse(finished);
      const sinceEnd = finishedMs === undefined ? undefined : nowMs - finishedMs;
      const worthAsking =
        record.costUsd === undefined && sinceEnd !== undefined && sinceEnd >= PRICE_SETTLE_MS && sinceEnd < 86_400_000;
      // A finished investigator's report is the summary of its last `signal done`; only a read through the artifacts
      // adapter files it (masked, never over a report already filed). Done for every finished record, not only an
      // assignment's, and for a day — the summary may land after the session stops, so an absent one is retried.
      if (finishedMs !== undefined && nowMs - finishedMs < 86_400_000)
        await this.ports.artifacts.readReport(record.reportPath).catch(() => undefined);
      const costUsd = worthAsking ? await this.ports.costs.costUsd(record.id).catch(() => undefined) : undefined;
      if (costUsd !== undefined && Number.isFinite(costUsd) && costUsd >= 0)
        average = {
          count: average.count + 1,
          totalUsd: average.totalUsd + costUsd,
          maxUsd: Math.max(average.maxUsd ?? 0, costUsd),
        };
      priced.push({
        ...record,
        ...(finished === undefined ? {} : { finishedAt: finished }),
        ...(costUsd !== undefined && Number.isFinite(costUsd) && costUsd >= 0 ? { costUsd } : {}),
      });
    }
    return { ...state, investigations: priced, ...(average.count === 0 ? {} : { costAverage: average }) };
  }

  /**
   * The shared fleet-triage escalation.
   *
   * The flags go through the layers in order: blessed ones are not part of the
   * set, Jev (when its layer is on) settles what it is sure enough about, and only
   * then is an investigation considered — and only while the LLM layer is on.
   * With it off, the flags Jev did not clear are the owner's to read.
   *
   * The spawn gates are ordered cheapest-first, and account selection comes LAST
   * on purpose: exhaustion must not consume the spawn gap or the suppression
   * fingerprint, so the very next sweep after an account recovers escalates
   * immediately. The suppression key is taken over the flags that reached the
   * investigation, so the same set is not investigated again next sweep.
   */
  private async escalate(input: {
    readonly anomalies: readonly WardenAnomaly[];
    readonly fleet: readonly WardenFleetSession[];
    readonly config: WardenConfig;
    readonly login: ResolvedWardenLogin;
    readonly state: WardenRuntimeState;
    readonly at: string;
    readonly force: boolean;
  }): Promise<{ readonly state: WardenRuntimeState; readonly outcome: EscalationOutcome }> {
    const { config, force } = input;
    // A held start stops here, unless Jev's one small question is still allowed: it is asked first, and the investigator stays held.
    if (this.ports.investigationsHeld?.() === true && (force || !config.layers.jev || jevHeldBy(this.ports)))
      return { state: input.state, outcome: { message: 'machine pressure holds investigations' } };
    let state = input.state;
    if (!force && !config.enabled) return { state, outcome: { message: 'the Warden is off (enabled=false)' } };
    const nowMs = this.ports.nowMs();
    const byId = new Map(input.fleet.map(session => [session.config.id, session]));
    const blessings = state.blessings ?? {};
    const unblessed = input.anomalies.filter(anomaly => {
      const target = byId.get(anomaly.sessionId);
      return target === undefined || !isAnomalyBlessed(blessings, anomaly, target.state.status, nowMs);
    });
    if (unblessed.length === 0) return { state, outcome: { message: 'no anomalies to escalate' } };

    const budget = this.budget(config, state, nowMs, input.login.usable);
    const investigating = force || budget.layers.llm.active;
    // Jev answers first: as the first responder it acts whatever the investigation gates say. A ferret an
    // assigned warden is investigating or waiting for is not Jev's to touch — those flags go on unasked.
    const guarded = !force && budget.layers.jev.active;
    let anomalies: readonly WardenAnomaly[] = unblessed;
    if (guarded) {
      const investigated = new Set([
        ...Object.keys(state.assignments ?? {}),
        ...(state.assignedQueue ?? []).map(anomaly => anomaly.sessionId),
      ]);
      const askable = unblessed.filter(anomaly => !investigated.has(anomaly.sessionId));
      const jev = await this.passThroughJev(askable, config, state, byId, investigating);
      state = jev.state;
      if (this.ports.investigationsHeld?.() === true)
        return { state, outcome: { message: 'machine pressure holds investigations' } };
      if (jev.offline) return { state, outcome: { message: OFFLINE_MESSAGE } };
      anomalies = [...unblessed.filter(anomaly => investigated.has(anomaly.sessionId)), ...jev.passed];
      if (anomalies.length === 0)
        return { state, outcome: { message: 'Jev settled every flag; nothing to investigate' } };
    } else if (!force && jevCapped(budget.layers.jev)) {
      const investigated = new Set(Object.keys(state.assignments ?? {}));
      const skipped = unblessed.filter(anomaly => !investigated.has(anomaly.sessionId));
      state = await this.noteCapSkips(state, skipped, config, investigating, nowMs);
    }
    // Only then the free gates on the investigation itself: a flag they hold back is not paid for.
    const held = investigating ? this.spawnHeldBack(config, state, input.fleet, budget, nowMs, force) : undefined;
    if (held !== undefined) return { state, outcome: { message: held } };
    if (!investigating)
      return {
        state,
        outcome: {
          message: investigationsOffMessage(
            budget.layers,
            anomalies.length,
            budget.spend,
            this.ports.reportedZone(),
            nowMs,
          ),
        },
      };

    const key = spawnSuppressionKey(state, fingerprintAnomalies(anomalies));
    if (!force && key === state.lastSpawnFingerprint)
      return { state, outcome: { message: 'anomaly set unchanged since the last escalation' } };

    const reportPath = this.ports.artifacts.reportPath(input.at);
    const result = await this.spawnOnAnyAccount(
      input.login.accounts,
      config,
      state,
      {
        name: 'Fleet triage',
        prompt: buildWardenSweepPrompt({
          anomalies,
          sessions: input.fleet,
          at: input.at,
          moveCandidates: await this.moveCandidates(anomalies, input.fleet, config),
          settings: this.settings,
        }),
        cwd: this.settings.wardenCwd,
        effort: config.investigation.effort,
      },
      {},
    );
    state = result.state;
    if (result.started === undefined) {
      // The start chokepoint refused (the internet is down): nothing was started, charged or recorded.
      if (result.offline === true) return { state, outcome: { message: OFFLINE_MESSAGE } };
      if (result.held === true) return { state, outcome: { message: 'machine pressure holds investigations' } };
      if (result.exhausted)
        return { state, outcome: { message: 'every configured warden account is currently ineligible (exhausted)' } };
      // A FAILED launch still consumes the spawn gap, so a persistently broken
      // account cannot be retried every sweep — but NOT the suppression key, so a
      // changed anomaly set can still escalate once the gap elapses.
      return {
        state: { ...state, lastSpawnAt: input.at },
        outcome: { message: `warden spawn failed: ${failureMessage(result.error)}` },
      };
    }

    const { facts, selection } = result.started;
    const investigator = result.started.investigator;
    await this.writeProvenance(reportPath, facts, selection, undefined, investigator);
    // What Jev did first is one answer only when every flag the triage covers got the same one.
    const jevPerFlag = anomalies.map(anomaly =>
      jevBeforeInvestigation({
        kind: anomaly.kind,
        ...optionalLast(state.jevBefore?.[jevHandoffKey(anomaly.sessionId, anomaly.kind)]),
        jevOn: config.layers.jev,
        force,
      }),
    );
    const jev = jevPerFlag.every(entry => JSON.stringify(entry) === JSON.stringify(jevPerFlag[0]))
      ? jevPerFlag[0]
      : undefined;
    state = {
      ...state,
      jevBefore: anomalies.reduce(
        (store, anomaly) => forgetJevBefore(store, anomaly.sessionId, anomaly.kind),
        state.jevBefore ?? {},
      ),
      lastSpawnAt: input.at,
      lastSpawnFingerprint: key,
      sweepCoverage: {
        wardenId: facts.sessionId,
        reportPath,
        anomalies: anomalies.map(anomaly => ({ sessionId: anomaly.sessionId, kind: anomaly.kind })),
      },
      investigations: retainRecords(
        [
          {
            id: facts.sessionId,
            scope: 'fleet',
            origin: guarded ? 'jev' : 'sweep',
            startedAt: input.at,
            reportPath,
            agent: facts.agent,
            ...(facts.model === undefined ? {} : { model: facts.model }),
            ...(investigator === undefined ? {} : { wardenName: investigator }),
            ...(jev === undefined ? {} : { jev }),
          },
          ...(state.investigations ?? []),
        ],
        input.at.slice(0, 10),
        WARDEN_HISTORY_LIMIT,
      ),
    };
    this.ports.journal.record('fleet.warden_spawned', {
      sessionId: facts.sessionId,
      ...(investigator === undefined ? {} : { investigator: displaySystemCallsign(investigator) }),
      count: anomalies.length,
      reportPath,
    });
    return { state, outcome: { spawned: facts.sessionId } };
  }

  /**
   * Why the fleet warden may not start now, from the gates that cost nothing and do not depend on which
   * flags it would be sent: the concurrency cap, the spawn gap and the hourly limit. `force` passes the
   * last two, never the first — the cap protects the host, not the operator's patience.
   */
  private spawnHeldBack(
    config: WardenConfig,
    state: WardenRuntimeState,
    fleet: readonly WardenFleetSession[],
    budget: TriageBudget,
    nowMs: number,
    force: boolean,
  ): string | undefined {
    if (this.ports.investigationsHeld?.() === true) return 'machine pressure holds investigations';
    const live = this.liveWardens(fleet, state);
    if (wardenSlotsFree(config.maxAssignedWardens, live.length) <= 0)
      return `warden concurrency cap reached (${live.length}/${Math.max(1, config.maxAssignedWardens)} live)`;
    if (force) return undefined;
    const lastSpawnMs = Date.parse(state.lastSpawnAt ?? '');
    if (Number.isFinite(lastSpawnMs) && nowMs - lastSpawnMs < spawnGapMs(config))
      return `spawn gap not elapsed (last spawn ${state.lastSpawnAt})`;
    if (budget.spend.investigationsLastHour >= config.caps.maxInvestigationsPerHour)
      return `hourly investigation limit reached (${config.caps.maxInvestigationsPerHour} per hour)`;
    return undefined;
  }

  // ─── escalation to a human ──────────────────────────────────────────────────

  /**
   * Raise, refresh and clear the node-scoped Attention a warden's explicit
   * NEEDS_HUMAN verdict earns.
   *
   * RUNS ON EVERY SWEEP, INCLUDING A DISABLED ONE. `enabled: false` stops the
   * daemon SPENDING sessions on new investigations; it does not mean a person
   * should keep staring at an escalation whose node recovered an hour ago. The
   * raise side is inert on a disabled warden anyway, because a disabled warden
   * writes no new reports to be judged from.
   *
   * BOARDS ARE READ FOR THE WHOLE FLEET, one read per session, which is the same
   * order the sweep already pays for the done markers. A durable pointer list of
   * "where we raised something" would be cheaper and would be a second account
   * of a fact the board owns — the failure this reconciliation exists to avoid.
   *
   * A BOARD AND ITS NODE ARE ADDED TOGETHER OR NOT AT ALL, which is what makes
   * `planWardenEscalations` safe to hand two independent lists: every board it
   * receives from here has a node, so its absent-node clearing is unreachable
   * from this caller. A session the fleet reader no longer returns contributes
   * neither, so it is not escalated and not cleared — its row, if it still has
   * one, is simply no longer readable. That is the honest consequence of removal
   * being an observation rather than an act, and it is why nothing here claims to
   * clear a session that has left.
   *
   * A DELETE SERVICE MUST RESOLVE OUTSIDE THE STORAGE RECONCILE, and this is the
   * constraint to meet before writing one. The rows have to be cleared while the
   * board is still authorized, which means before the index row is dropped — but
   * NOT from inside `DaemonStorage.reconcile`, which holds the exclusive storage
   * barrier for its whole body. Authorizing an attention write re-enters storage
   * to read the session documents, and that keyed read waits on the very barrier
   * the reconcile is holding, so the home lock would never be released. Resolve
   * first, outside; retire second.
   */
  private async reconcileEscalations(
    flagged: readonly WardenAnomaly[],
    fleet: readonly WardenFleetSession[],
    sweep: {
      readonly config: WardenConfig;
      readonly login: ResolvedWardenLogin;
      /** The state this sweep wrote last. */
      readonly state: WardenRuntimeState;
      readonly at: string;
      /** Wardens this sweep started: not in the fleet it read, and running all the same. */
      readonly spawned: readonly string[];
    },
  ): Promise<void> {
    // THE SECOND LOOK: a stuck flag is told to the owner only when the sweep before saw it too (`second-look.ts`).
    const looked = secondLook(flagged, sweep.state.susSeen);
    const anomalies = looked.confirmed;
    const verdicts = await this.ports.verdicts.recent();
    // What this sweep saw is remembered whether or not the reports could be read: a sighting stands on its own.
    if (JSON.stringify(looked.seen) !== JSON.stringify(sweep.state.susSeen ?? []))
      await this.ports.state.write({ ...sweep.state, susSeen: looked.seen });
    if (verdicts === undefined) {
      // Blind, and said out loud. Reconciling from a partial verdict list would
      // clear live escalations on the strength of reports nobody could read.
      this.ports.journal.record('fleet.warden_escalation_blind', {
        reason: 'the warden reports could not be read, so no escalation was raised or cleared this sweep',
      });
      return;
    }

    // A few at a time: the fleet includes every ferret that ever ended, and each read is one query on Asks. The ferrets that
    // can still be waiting on someone are read FIRST, so however the finished ones fare they are never the ones left over.
    const liveFirst = [
      ...fleet.filter(session => !isTerminalStatus(session.state.status)),
      ...fleet.filter(session => isTerminalStatus(session.state.status)),
    ];
    const read = await mapLimit(liveFirst, BOARD_READ_LIMIT, async session => ({
      session,
      board: await this.ports.attention.board(session.config.id),
    }));
    const boards: WardenEscalationBoard[] = [];
    const nodes: WardenFleetSession[] = [];
    for (const { session, board } of read) {
      if (board === undefined) {
        // FAIL CLOSED, PER NODE. A board we could not open is a board whose
        // addressed history we cannot see, and that history is the only thing
        // standing between a verdict a person already answered and the same
        // interruption arriving again. Dropping the node from the plan costs one
        // late escalation; raising without the watermark costs their trust in
        // the board.
        // A finished ferret says nothing: it is left alone either way, and said every sweep it was most of the log.
        if (!isTerminalStatus(session.state.status))
          this.ports.journal.record('fleet.warden_escalation_blind_node', {
            sessionId: session.config.id,
            reason: 'this node’s agenda could not be read, so it was neither escalated nor cleared this sweep',
          });
        continue;
      }
      boards.push(board);
      nodes.push(session);
    }

    // Where each ferret's notification sits: a sub-ferret's is on its agenda home, so the plan looks for it there.
    const homes = new Map<string, string>();
    for (const { session } of read) {
      const id = session.config.id;
      const home = await this.ports.attention.homeOf?.(id).catch(() => id);
      if (home !== undefined && home !== id) homes.set(id, home);
    }
    // A home that is no ferret of this fleet (the machine agenda) is read too, or its notifications would never be seen.
    for (const home of new Set(homes.values())) {
      if (boards.some(board => board.sessionId === home)) continue;
      const board = await this.ports.attention.board(home);
      if (board !== undefined) boards.push(board);
    }
    const unreadable = new Set(read.filter(each => each.board === undefined).map(each => each.session.config.id));

    // Why each standing flag is the owner's, from what this sweep decided (`owner-routes.ts`).
    const nowMs = this.ports.nowMs();
    const live = new Set([...this.liveWardens(fleet, sweep.state).map(warden => warden.wardenId), ...sweep.spawned]);
    const statuses = new Map(fleet.map(session => [session.config.id, session.state.status]));
    const routes = wardenOwnerRoutes({
      anomalies,
      state: sweep.state,
      layers: this.budget(sweep.config, sweep.state, nowMs, sweep.login.usable).layers,
      enabled: sweep.config.enabled,
      statusOf: sessionId => statuses.get(sessionId),
      liveWarden: wardenId => live.has(wardenId),
      nowMs,
    });
    const machine = this.settings.machineName?.();
    const told = anomalies.filter(anomaly => ladderHasCase(sweep.state, anomaly, nowMs));
    const plans = (elsewhere: readonly WardenAnomaly[]) =>
      planWardenEscalations({
        elsewhere,
        anomalies,
        nodes,
        verdicts,
        boards,
        remedy: planWardenRemedy({ mayAct: this.settings.mayAct }),
        clientName: this.settings.clientName,
        routes,
        homes,
        unreadable,
        notified: new Set(Object.keys(sweep.state.notified ?? {})),
        ...(machine === undefined || machine === '' ? {} : { machine }),
        at: sweep.at,
      });
    const first = plans(told);
    const toLeads = await this.hangsToLeads(first.raise, anomalies, fleet);
    const plan = toLeads.length === 0 ? first : plans([...told, ...toLeads]);

    // No flag is no life: the owner's item of a ferret that hangs stays until the ferret showed some.
    const waits = new Map<string, { readonly ferret: string; readonly sourceRef: string }>();
    for (const { subject, ferret, sourceRef } of unflaggedHangs(sweep.state, anomalies, nowMs))
      if ((await this.ports.hangs?.stands(ferret).catch(() => true)) === true)
        waits.set(subject, { ferret, sourceRef });
    const stays = (resolution: (typeof plan.resolve)[number]): boolean =>
      [...waits.values()].some(
        each =>
          each.sourceRef === resolution.sourceRef && (homes.get(each.ferret) ?? each.ferret) === resolution.sessionId,
      );

    // Clearing first: a node may recover one class in the same sweep another is
    // raised on, and the two must not race for the board's active capacity.
    for (const resolution of plan.resolve) {
      if (stays(resolution)) continue;
      const cleared = await this.ports.attention.resolveSource(
        resolution.sessionId,
        resolution.source,
        resolution.sourceRef,
        resolution.note,
      );
      if (cleared)
        this.ports.journal.record('fleet.warden_escalation_resolved', {
          sessionId: resolution.sessionId,
          anomalyKind: resolution.anomalyKind,
          sourceRef: resolution.sourceRef,
          reason: resolution.note,
        });
    }

    // Who was told: a subject is remembered from the notification that landed until it has no reason left,
    // so the owner hears about it once per episode however often they clear it (`escalation.ts`).
    const standing = new Set([...plan.standing, ...waits.keys()]);
    const notified: Record<string, string> = Object.fromEntries(
      Object.entries(sweep.state.notified ?? {}).filter(([key]) => standing.has(key)),
    );
    let state = sweep.state;
    for (const request of plan.raise) {
      const write = await this.ports.attention.raise(request.sessionId, request);
      if (write !== 'rejected' && notified[request.subjectKey] === undefined) {
        notified[request.subjectKey] = sweep.at;
        // Counted once per episode, when the owner is first told — the day's "Asked you".
        // A notification that did not buzz asked nothing new of the owner: the same ferret was already told.
        const actor = request.ping === true ? wardenAskActor(request.reason) : undefined;
        if (actor !== undefined) state = recordWardenAsk(state, sweep.at, actor);
      }
      if (write === 'rejected') {
        this.ports.journal.record('fleet.warden_escalation_failed', {
          sessionId: request.sessionId,
          anomalyKind: request.anomalyKind,
          sourceRef: request.sourceRef,
        });
        continue;
      }
      if (saysItHangs({ sessionId: request.sessionId, kind: request.anomalyKind }))
        await this.ports.hangs?.seen(request.subjectKey.split('|')[0] as string).catch(() => undefined);
      // `unchanged` is the steady state of a situation nobody has fixed yet: the
      // item is already there and says the same thing. Recording it every sweep
      // would bury the transitions that mean something.
      if (write === 'unchanged') continue;
      this.ports.journal.record('fleet.warden_escalated', {
        sessionId: request.sessionId,
        anomalyKind: request.anomalyKind,
        sourceRef: request.sourceRef,
        reason: request.reason,
        ...(request.reportPath === undefined ? {} : { reportPath: request.reportPath }),
        change: write,
      });
    }
    const seenChanged = JSON.stringify(looked.seen) !== JSON.stringify(sweep.state.susSeen ?? []);
    if (state !== sweep.state || seenChanged || JSON.stringify(notified) !== JSON.stringify(sweep.state.notified ?? {}))
      await this.ports.state.write({ ...state, notified, susSeen: looked.seen });
  }

  /** The ferrets that hang whose lead was told by {@link hangsToLeads}, with the cause they were told under. */
  private hangsWithLeads: ReadonlyMap<string, string> = new Map();

  /**
   * TO THE LEAD FIRST: a ferret that hangs, in whatever way (frozen, stuck in a command, a long thought), which the stuck ladder has not told
   * about (it may not nudge, its act was refused, or it has no step for it) and this sweep would put before the owner. One hang keeps its
   * first cause while it lasts, also when the way it hangs changes, and two flags of one ferret are one letter. The lead teller takes it up the line and gives the owner one notice when no lead takes it. The flags it
   * took; one it could not keep, and one with no lead above, stay the owner's.
   */
  private async hangsToLeads(
    raise: readonly WardenEscalationRaise[],
    flagged: readonly WardenAnomaly[],
    fleet: readonly WardenFleetSession[],
  ): Promise<readonly WardenAnomaly[]> {
    const lead = this.ports.lead;
    if (lead === undefined) return [];
    const byId = new Map(fleet.map(session => [session.config.id, session]));
    const taken = new Map<string, string>();
    for (const flag of flagged) {
      const id = flag.sessionId;
      if (!saysItHangs(flag) || taken.has(id)) continue;
      // Its turn is over: a command it left running behind it is no hang, and the look at long commands tells its lead (`long-process`).
      if (byId.get(id)?.state.turnState === 'your-turn') continue;
      if (!raise.some(each => each.anomalyKind === flag.kind && each.subjectKey.startsWith(`${id}|`))) continue;
      const before = this.hangsWithLeads.get(id);
      const causeKey = before ?? `frozen:${flag.since ?? ''}`;
      // A case that went to a lead stays with the teller, also when that lead has ended since: else there would be two items.
      const has = before !== undefined || (await this.ports.hangs?.told(id).catch(() => false)) === true;
      if (!has && leadOf(id, byId) === undefined) continue;
      const how: 'command' | 'thinking' | undefined =
        flag.kind === 'sus_subprocess' ? 'command' : flag.kind === 'sus_thinking' ? 'thinking' : undefined;
      const cause = {
        kind: 'unanswered',
        stopped: false,
        untouched: true,
        ...(how === undefined ? {} : { hangs: how, seen: flag.detail }),
      } as const;
      const outcome = await lead({ sessionId: id, causeKey, cause }).catch(() => 'unsent' as const);
      if (outcome !== 'unsent') taken.set(id, causeKey);
    }
    this.hangsWithLeads = taken;
    return flagged.filter(flag => saysItHangs(flag) && taken.has(flag.sessionId));
  }

  // ─── accounts ───────────────────────────────────────────────────────────────

  /**
   * Start one warden, handing the spawn to the next login when one fails to start — within this sweep,
   * bounded by {@link MAX_SPAWN_ATTEMPTS} and by the logins there are.
   *
   * Every failure strikes its ACCOUNT, as a single failure always did, so the order of the next sweep is
   * still decided by the failover state; trying the next login now only stops one broken login from
   * costing a whole sweep. `exhausted` means no login was eligible at the FIRST pick: nothing was tried,
   * and the caller defers rather than cooling anything down.
   */
  private async spawnOnAnyAccount(
    accounts: readonly WardenAccount[],
    config: WardenConfig,
    state: WardenRuntimeState,
    request: Omit<WardenSpawnRequest, 'agent' | 'model'>,
    context: Readonly<Record<string, unknown>>,
    rotation?: { readonly ownLogins?: readonly string[] },
  ): Promise<{
    readonly state: WardenRuntimeState;
    readonly started?: {
      readonly facts: WardenSpawnFacts;
      readonly account: WardenAccount;
      readonly selection: WardenSelectionProvenance;
      /** The investigator's callsign, `warden-00002a`. */
      readonly investigator: string;
    };
    readonly exhausted: boolean;
    readonly held?: true;
    /** The start chokepoint refused: the internet is down. Nothing was started, struck, charged or named. */
    readonly offline?: true;
    readonly error?: unknown;
  }> {
    const tried = new Set<string>();
    const attempts = Math.min(MAX_SPAWN_ATTEMPTS, Math.max(1, accounts.length));
    let next = state;
    let error: unknown;
    if (this.ports.investigationsHeld?.() === true) return { state: next, exhausted: false, held: true };
    // One name per spawn, kept across the accounts it is tried on: a login that fails to start has not
    // used it, so the sequence has no gaps for a refused start.
    const issued = await this.issueInvestigator(next);
    next = issued.state;
    let investigator = issued.name;
    if (investigator === undefined) return { state: next, exhausted: false, error: NO_INVESTIGATOR_NAME };
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const picked = await this.pickAccount(accounts, config, next, tried, rotation);
      next = picked.state;
      if (this.ports.investigationsHeld?.() === true) return { state: next, exhausted: false, held: true };
      if (picked.account === undefined) return { state: next, exhausted: attempt === 0, error };
      const start = (
        teammate: string,
      ): Promise<{ readonly facts?: WardenSpawnFacts; readonly error?: unknown; readonly offline?: true }> =>
        this.spawn({
          ...request,
          teammate,
          agent: (picked.account as WardenAccount).agent,
          ...((picked.account as WardenAccount).model === undefined
            ? {}
            : { model: (picked.account as WardenAccount).model }),
        });
      let result = await start(investigator);
      if (result.offline === true) return this.refusedOffline(state, next);
      // A name another session took since the ledger was read is no fault of the account: take the next
      // free one and try once more, without a strike.
      if (result.error instanceof WardenCallsignTakenError) {
        this.ports.journal.record('fleet.warden_callsign_taken', {
          ...context,
          investigator: displaySystemCallsign(investigator),
        });
        const taken = wardenInvestigatorSequence(investigator);
        const again = await this.issueInvestigator(next, taken === undefined ? [] : [taken]);
        next = again.state;
        if (this.ports.investigationsHeld?.() === true) return { state: next, exhausted: false, held: true };
        if (again.name !== undefined) {
          investigator = again.name;
          result = await start(investigator);
          if (result.offline === true) return this.refusedOffline(state, next);
        }
      }
      if (result.facts !== undefined)
        return {
          state: { ...next, failover: recordWardenSuccess(next.failover ?? {}, picked.account.agent) },
          started: { facts: result.facts, account: picked.account, selection: picked.selection, investigator },
          exhausted: false,
        };
      error = result.error;
      next = this.recordSpawnFailure(next, config, picked.account.agent, error);
      tried.add(picked.account.agent);
      this.ports.journal.record('fleet.warden_spawn_failed', {
        ...context,
        agent: picked.account.agent,
        attempt: attempt + 1,
        message: failureMessage(error),
      });
    }
    return { state: next, exhausted: false, error };
  }

  /**
   * The next investigator name, `warden-00002a`: the sequence after the last one issued that no session
   * in the fleet holds, and not one in `refused`. Persisted at once, so a restart never reissues it.
   * Never a name from the pool: those are for real ferrets.
   */
  private async issueInvestigator(
    state: WardenRuntimeState,
    refused: readonly number[] = [],
  ): Promise<{ readonly state: WardenRuntimeState; readonly name?: string }> {
    const fleet = await this.ports.fleet.fleet().catch(() => []);
    const inUse = new Set<number>(refused);
    for (const session of fleet) {
      const sequence = wardenInvestigatorSequence(session.config.teammate);
      if (sequence !== undefined) inUse.add(sequence);
    }
    const sequence = nextWardenInvestigatorSequence(state.investigatorSequence ?? 0, inUse);
    if (sequence === undefined) return { state };
    return { state: { ...state, investigatorSequence: sequence }, name: wardenInvestigatorName(sequence) };
  }

  /**
   * The account the next warden spawn should use, or `undefined` on exhaustion.
   *
   * Demotions are reconciled against the usage feed first, so positive evidence
   * restores an account early rather than making it serve out a cooldown timer
   * whose cause has passed. Exhaustion is reported EDGE-triggered: one event per
   * episode, not one per sweep, or the journal would fill with the same fact.
   */
  /**
   * The configured runtimes that run on the SAME sign-in as a ferret's runtime, the runtime itself included: two runtimes on one login
   * share its limit, so a look on either would land on the login that just ran dry. Unknown sign-ins compare by runtime name alone.
   */
  private async runtimesOnLoginOf(
    runtime: string | undefined,
    accounts: readonly WardenAccount[],
  ): Promise<readonly string[]> {
    if (runtime === undefined) return [];
    const loginOf = this.ports.agents.loginOf?.bind(this.ports.agents);
    const own = await loginOf?.(runtime).catch(() => undefined);
    if (own === undefined || loginOf === undefined) return [runtime];
    const same: string[] = [runtime];
    for (const account of accounts) {
      if (account.agent === runtime) continue;
      if ((await loginOf(account.agent).catch(() => undefined)) === own) same.push(account.agent);
    }
    return same;
  }

  private async pickAccount(
    accounts: readonly WardenAccount[],
    config: WardenConfig,
    state: WardenRuntimeState,
    tried: ReadonlySet<string> = new Set(),
    rotation?: { readonly ownLogins?: readonly string[] },
  ): Promise<{
    readonly state: WardenRuntimeState;
    readonly account?: WardenAccount;
    readonly selection: WardenSelectionProvenance;
  }> {
    const policy = effectiveFailoverConfig(config.failover).policy;
    // No login at all is not an exhausted one: nothing failed, so nothing is journalled or raised.
    if (accounts.length === 0)
      return { state, selection: { policy, selection: 'preferred', configuredFirst: '', skipped: {} } };
    const usage = await this.ports.usage.accounts().catch(() => []);
    const nowMs = this.ports.nowMs();
    const reconciled = reconcileDemotions(state.failover ?? {}, usage, nowMs);
    for (const restored of reconciled.restored)
      this.ports.journal.record('fleet.warden_account_restored', { agent: restored.agent, how: restored.how });

    const installed = await this.installedAgents();
    const wasExhausted = reconciled.state.exhaustedSince !== undefined;
    const previous = reconciled.state.lastSelection?.agent;
    const configuredFirst = accounts[0]?.agent ?? '';
    const selection = selectWardenAccount({
      accounts,
      failover: config.failover,
      installedAgents: installed,
      usage,
      state: reconciled.state,
      nowMs,
      excluded: tried,
      ...(rotation === undefined
        ? {}
        : {
            rotation: {
              ...(rotation.ownLogins === undefined ? {} : { ownLogins: rotation.ownLogins }),
              ...lastLookOf(state),
            },
          }),
    });

    // Every login left has failed to start this spawn: that is not exhaustion, and nothing is recorded.
    if (selection.exhausted && tried.size > 0)
      return {
        state: { ...state, failover: reconciled.state },
        selection: { policy, selection: 'preferred', configuredFirst, skipped: selection.reasons },
      };
    if (selection.exhausted) {
      if (!wasExhausted)
        this.ports.journal.record('fleet.warden_exhausted', {
          accounts: selection.reasons,
          since: selection.state.exhaustedSince,
        });
      return {
        state: { ...state, failover: selection.state },
        selection: { policy, selection: 'preferred', configuredFirst, skipped: selection.reasons },
      };
    }

    // A failover is a HEALTH-driven change of account. Round-robin rotation is
    // routine and never journalled — the recorded last selection already covers
    // it — so an operator reading the journal sees only changes that mean
    // something went wrong.
    if (selection.reason === 'failover' && previous !== undefined && previous !== selection.account.agent) {
      this.ports.journal.record('fleet.warden_failover', {
        from: previous,
        to: selection.account.agent,
        policy,
        reason: 'preferred account unhealthy',
      });
    }
    // A preference that could not be kept is said once in the journal: the look still runs, on the best that is left.
    for (const sentence of selection.relaxed ?? [])
      this.ports.journal.record('fleet.warden_rotation_relaxed', { agent: selection.account.agent, sentence });
    const relaxedNote = selection.relaxed?.[0];
    return {
      state: { ...state, failover: selection.state },
      account: selection.account,
      selection: {
        policy,
        selection: selection.reason,
        configuredFirst: configuredFirst === '' ? selection.account.agent : configuredFirst,
        skipped: relaxedNote === undefined ? selection.skipped : { ...selection.skipped, rotation: relaxedNote },
      },
    };
  }

  /**
   * Record a spawn failure against the ACCOUNT, never against the target.
   *
   * Punishing the target is what starved suspect sessions one at a time while the
   * broken account stayed first in line: each sus session took one turn on a dead
   * account, was cooled down for it, and the account was never strike-counted.
   */
  private recordSpawnFailure(
    state: WardenRuntimeState,
    config: WardenConfig,
    agent: string,
    error: unknown,
  ): WardenRuntimeState {
    const message = failureMessage(error);
    const result = recordWardenFailure(
      state.failover ?? {},
      agent,
      classifyWardenFailure(message),
      message,
      this.ports.nowMs(),
      config.failover,
    );
    if (result.demoted)
      this.ports.journal.record('fleet.warden_account_demoted', {
        agent,
        until: result.state.demotedUntil?.[agent],
        strikes: result.strikes,
        evidence: message,
      });
    return { ...state, failover: result.state };
  }

  /**
   * THE chokepoint of every call to Jev's provider: refused (`undefined`) while the internet is down, before anything is sent. A
   * provider that FAILS answers a failure judgement, as always.
   */
  private async judge(config: WardenConfig, request: JevQuestionSet): Promise<JevJudgement | undefined> {
    if (await this.down()) return undefined;
    return await this.ports
      .guard(config.guard)
      .judge(request)
      .catch(
        (): JevJudgement => ({
          answers: {},
          model: config.guard.model,
          inputTokens: 0,
          latencyMs: 0,
          failure: { code: 'provider_error' },
        }),
      );
  }

  /** The launch the remedy port captures for a target before facts are read; nothing is captured while the internet is down. */
  private async capturedLaunch(targetId: string): Promise<string | undefined> {
    if (await this.down()) return undefined;
    return await this.ports.remedies.handle?.(targetId).catch(() => undefined);
  }

  /** The spawn answer for a start the internet refused: the strikes earned before it stay, the investigator names it took are given back. */
  private refusedOffline(
    before: WardenRuntimeState,
    now: WardenRuntimeState,
  ): { readonly state: WardenRuntimeState; readonly exhausted: false; readonly offline: true } {
    const { investigatorSequence: _taken, ...rest } = now;
    return {
      state:
        before.investigatorSequence === undefined
          ? rest
          : { ...rest, investigatorSequence: before.investigatorSequence },
      exhausted: false,
      offline: true,
    };
  }

  /**
   * THE chokepoint of every Warden ferret start (the first start, the next login's, the callsign-collision retry): it asks the
   * network FRESH, right before the launch, and refuses while the internet is down. No caller checks; a new caller is gated by
   * construction.
   */
  private async spawn(
    request: WardenSpawnRequest,
  ): Promise<{ readonly facts?: WardenSpawnFacts; readonly error?: unknown; readonly offline?: true }> {
    if (await this.down()) return { offline: true };
    try {
      return { facts: await this.ports.spawner.spawn(request) };
    } catch (error) {
      if (error instanceof OfflineRefusedError) return { offline: true };
      // A launch that failed says nothing of the login if the network went with it, and the cached verdict cannot know: ask afresh.
      if (await this.down(true)) return { offline: true };
      return { error };
    }
  }

  /**
   * Record who ran the check, beside the report the warden will write.
   *
   * A failure here is journalled and never rethrown, and it never strikes the
   * account: the warden is already live and working. Losing the sidecar degrades
   * the verdict list to "provenance unknown", which `reports.ts` already handles;
   * treating it as a launch failure would strike a working account and lose track
   * of a session that is running right now.
   */
  private async writeProvenance(
    reportPath: string,
    facts: WardenSpawnFacts,
    selection: WardenSelectionProvenance,
    targetId?: string,
    investigator?: string,
  ): Promise<void> {
    try {
      await this.ports.artifacts.writeProvenance(
        reportPath,
        buildWardenSpawnProvenance(facts, selection, targetId, investigator),
      );
    } catch (error) {
      this.ports.journal.record('fleet.warden_provenance_failed', {
        wardenId: facts.sessionId,
        ...(targetId === undefined ? {} : { targetId }),
        reportPath,
        message: failureMessage(error),
      });
    }
  }

  /**
   * The stored configuration, with every login named the way the fleet names it today.
   *
   * A `warden.yaml` that holds a runtime's opaque id (an earlier picker stored one) or a name the runtime
   * had before is read as the runtime's current name, so selection, the picker and the status all see one
   * spelling. Nothing is written here: the next save persists the name. A reference nothing answers to
   * stays as written, and is reported unknown rather than guessed at.
   */
  private async storedConfig(): Promise<StoredWardenConfig> {
    const stored = parseStoredWardenConfig(await this.ports.config.read());
    if (stored.config.accounts.length === 0) return stored;
    const accounts = await Promise.all(
      stored.config.accounts.map(async account => {
        const name = await this.ports.agents.currentName(account.agent).catch(() => undefined);
        return name === undefined || name === account.agent ? account : { ...account, agent: name };
      }),
    );
    if (accounts.every((account, index) => account === stored.config.accounts[index])) return stored;
    return { ...stored, config: { ...stored.config, accounts: [...normalizeWardenAccounts(accounts)] } };
  }

  private async installedAgents(): Promise<readonly string[]> {
    return await this.ports.agents.installed().catch(() => []);
  }

  /** The investigation login in effect: the owner's order, else the machine's default runtime, else none. */
  private async resolveLogin(config: WardenConfig): Promise<ResolvedWardenLogin> {
    const installed = await this.installedAgents();
    const defaultRuntime = await this.ports.agents.defaultRuntime().catch(() => undefined);
    return resolveWardenLogin(config, installed, defaultRuntime);
  }

  private async latestReportField(): Promise<Pick<WardenStatusView, 'lastReport'>> {
    const latest = await this.ports.artifacts.latest().catch(() => undefined);
    return latest === undefined ? {} : { lastReport: latest };
  }

  /** The failover block of the status: every configured account with its live
   *  health and why it is or is not eligible right now. */
  private async failoverStatus(
    config: WardenConfig,
    accounts: readonly WardenAccount[],
    state: WardenFailoverState,
  ): Promise<WardenFailoverStatus> {
    const failover = effectiveFailoverConfig(config.failover);
    const usage = await this.ports.usage.accounts().catch(() => []);
    const installed = await this.installedAgents();
    const nowMs = this.ports.nowMs();
    const byAgent = new Map(usage.map(item => [item.agent, item]));
    return {
      policy: failover.policy,
      failureThreshold: failover.failureThreshold,
      cooldownMinutes: failover.cooldownMinutes,
      accounts: accounts.map(account => {
        const reason = ineligibilityReason(account, { installedAgents: installed, usage, state, nowMs });
        const health = byAgent.get(account.agent);
        return {
          agent: account.agent,
          ...(account.model === undefined ? {} : { model: account.model }),
          eligible: reason === undefined,
          ...(reason === undefined ? {} : { reason }),
          ...(isDemoted(state, account.agent, nowMs) ? { demotedUntil: state.demotedUntil?.[account.agent] } : {}),
          ...(state.strikes?.[account.agent] === undefined
            ? {}
            : { strikes: state.strikes[account.agent]?.count ?? 0 }),
          ...(health === undefined
            ? {}
            : {
                quota: {
                  ...(health.atLimit === undefined ? {} : { atLimit: health.atLimit }),
                  ...(health.authOk === undefined ? {} : { authOk: health.authOk }),
                },
              }),
        };
      }),
      ...(state.lastSelection === undefined ? {} : { lastSelection: state.lastSelection }),
      ...(state.exhaustedSince === undefined ? {} : { exhaustedSince: state.exhaustedSince }),
    };
  }
}
