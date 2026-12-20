import { readCutProgram } from './cut-command.ts';
import { StateBootRecovery } from './adapters/boot-recovery.ts';
import type { AutoResumeDecideInput } from '@ferretry/core-ferrets/contract';
import type { HookDecision } from '@ferretry/kernel/contract';
import { MovePreflightRefusal } from './lib/move-retry.ts';
import { recordCommittedDeclines } from './lib/lead-answer-feed.ts';
import { StateLeadAnswerCursor } from './adapters/state-store.ts';
import { posix } from 'node:path';
import { milliseconds } from '@ferretry/std';
import { type AsksApiV2, isOwner, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import {
  type FerretId,
  type FerretsApi,
  type JobKeeperSource,
  recordedFamilyOfKey,
} from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { BrowsersApi } from '@ferretry/plugin-browsers/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { TerminalsApi } from '@ferretry/plugin-terminals/contract';
import type { LoginFactsApi, OwnerHoldApi, UsageHeadroomApi } from '../contract/others.ts';
import { WARDEN_CONFIG, WardenActed, WardenConfigChanged, WardenFlagged } from '../contract/index.ts';
import { AsksWardenAgenda, NoticeEntries } from './asks.ts';
import { findAll, QUESTION_TYPES } from './ask-reads.ts';
import { proposalOfKey, proposalWords } from './lib/move-proposal.ts';
import { boardReader } from './board.ts';
import {
  ConfigWardenConfigStore,
  FileWardenArtifacts,
  episodeFingerprint,
  ScratchWardenWorkFolders,
  kernelSecretSender,
  StateListedNotices,
  StateMachineMembers,
  StateWardenJevCheckLog,
  StateWardenReportFiles,
  StateAutoMoveLedger,
  StateLeadTold,
  StateWardenStateStore,
  WardenReportReader,
  runtimesWardenAgents,
} from './adapters/index.ts';
import { WardenFleetFacts } from './adapters/fleet-facts.ts';
import { harnessOfFerret, reviveMoveLogin } from './revive-move.ts';
import { spendHeldReason } from './lib/revive-spend.ts';
import {
  exchangeSends,
  limitedFerrets,
  livenessTargets,
  modelEvidence,
  readFleet,
  reviveEventsOf,
  wardenFleetSession,
  statusOf,
  TurnOrdinals,
  transcriptDigest,
  withLiveness,
  withRateLimited,
} from './fleet.ts';
import { maskedSummary } from './lib/masked-summary.ts';
import { onceFiled } from './lib/filed-reports.ts';
import { maskedRedactor } from './lib/masked-redactor.ts';
import { createWardenRemedies } from './remedies.ts';
import { ferretRequestCoachPorts, sayNowOrTakeBack } from './request-coach.ts';
import { ferretsWardenSpawner } from './spawner.ts';
import { conversationStuckInbox, conversationStuckInput } from './stuck-ports.ts';
import { agendaDialogNotices } from './dialogs.ts';
import { ownerFacingDialog, watchableDialogs } from './login-ended-dialog.ts';
import { ferretCommandPrompt } from './command-prompt.ts';
import { type DoneFactsDeps, doneFacts, doneFresh, doneLast } from './done-check.ts';
import { dialogRuleSource, ferretClearPane } from './dialog-clear.ts';
import { ferretScreenState } from './screen-state.ts';
import { dialogLearnService, dialogRulesView } from './dialog-learn.ts';
import { builtInDialogRules, type DialogRuleProvision } from './dialog-rules-source.ts';
import type { DialogLearnAnswer, DialogLearnRequest, DialogRulesView } from '../contract/dialog-rules.ts';
import {
  AUTO_MOVE_FAILED_REF,
  type HostLoad,
  AutoMoveFailures,
  DIALOG_CLEAR_REF,
  DIALOG_PROPOSALS_REF,
  DIALOG_WATCH_REF,
  DONE_CHECK_REF,
  keptJobsSection,
  REQUEST_COACH_REF,
  WardenRequestCoach,
  DialogLearnRefused,
  INBOX_STUCK_REF,
  INPUT_STUCK_REF,
  type LivenessSample,
  StuckInboxList,
  StuckInputList,
  ownerHoldReason,
  WARDEN_SWEEP_ORIGIN,
  EMPTY_AUTO_MOVE_MEMORY,
  type WardenSaveOptions,
  parseAutoMoveMemory,
  waitingFerrets,
  WardenAutoMoveService,
  WardenLeadTeller,
  COMMAND_PROMPT_REF,
  type CommandPromptInput,
  decideCommand,
  WardenCommandPrompts,
  WardenDialogClear,
  WardenDialogWatch,
  WardenDoneCheck,
  type WardenAgentInventory,
  WardenLivenessMonitor,
  WardenReviveService,
  WardenSweepLoop,
  type StuckAskerPorts,
  WardenStuckAsker,
  WardenStuckLadder,
  WardenStopCheck,
  WardenSweepService,
  liveGate,
  ownPaneViewers,
  parseWardenRuntimeState,
  sideTerminalViewers,
  type WardenSpawner,
  type WardenReadScope,
  wardenTriggerEnabled,
} from './lib/index.ts';
import { hostLoad } from './host-load.ts';
import { parseStoredWardenConfig, parseWardenConfigPatch } from './lib/config.ts';
import { JevTriageGuard } from './lib/jev.ts';
import type { WardenDecisions } from './lib/decisions.ts';
import type {
  WardenAgendaView,
  WardenInvestigateView,
  WardenRunView,
  WardenStatusView,
  WardenVerdict,
} from './lib/protocol.ts';
import { wardenFlags } from './lib/protocol.ts';
import { isoFromMs } from './lib/time.ts';
import { MachineReadingNotice } from './lib/machine-load-notice.ts';

/** The reports folder inside the warden's own state; a report's path is `reports/<stamp>.md`. */
const REPORTS_DIRECTORY = 'reports';

/** What the warden needs of the rest of the daemon: ports it was handed, and the optional Usage and Board. */
export interface WardenHost {
  readonly kernel: KernelPorts;
  readonly ferrets: FerretsApi;
  readonly conversation: ConversationApi;
  readonly asks: AsksApiV2;
  readonly usage: () => UsageHeadroomApi | undefined;
  /** Logins, when it is on: each login's sign-in word, quota and budget, for the auto-move's facts. Off: nothing is moved. */
  readonly logins?: () => LoginFactsApi | undefined;
  /** Accounts, when it is on: its one owner-hold yes or no. Off: nothing is moved (a hold cannot be checked). */
  readonly accounts?: () => OwnerHoldApi | undefined;
  /** Runtimes, when it is on: the catalog the auto-move chooses a login from. Off: nothing is moved. */
  readonly runtimes?: () => RuntimesApi | undefined;
  /** Board, when it is on: read at each sweep, never during build. */
  readonly board: () => BoardApi | undefined;
  /** The Warden's own decision API, asked only for a command prompt the fixed rules have no opinion on; it may only refuse. Absent: rules only. */
  readonly decisions?: Pick<WardenDecisions, 'decide'>;
  /** Terminals, when it is on: the liveness look at each ferret's own pane. Off, the liveness checks do not run. */
  readonly terminals?: () => TerminalsApi | undefined;
  /** Browsers, when it is on: it closes the browsers left under a ferret's pane. Off, that check does not run. */
  readonly browsers?: () => BrowsersApi | undefined;
  /**
   * A clock that only goes forward and is never set, in milliseconds: how long a ferret was REALLY watched (the five quiet minutes after
   * an interrupt are counted on it, never on the wall clock a person or NTP can move). Absent: `performance.now()`. A test lends one.
   */
  readonly monotonicMs?: () => number;
  /** The host's load now (`hostLoad`): the sus thresholds stretch by it. Absent: the machine's own. A test lends a quiet one. */
  readonly hostLoad?: () => HostLoad;
  /**
   * The built-in dialog rules each harness plugin provides, read now (`warden.dialog-rules.<harness>`): a harness that
   * provides none, or whose plugin is off, has none. Absent: no built-in rules at all.
   */
  readonly dialogRules?: () => readonly DialogRuleProvision[];
  /**
   * The job keeper, read now: a resumed ferret is told which kept jobs to re-attach to. NOT WIRED YET (GAP): Warden has no read of
   * the `jobs.keeper` hook (it is Ferrets' to offer) nor a Terminals port method for kept jobs. Absent or
   * unanswering: the turn names none, and the resume goes on.
   */
  readonly jobKeeper?: () => JobKeeperSource | undefined;
}

/** What the routes serve (today's `WardenSubsystem`, in the contract's words where they differ). */
export interface WardenSubsystem {
  /**
   * A scope narrows the ROWS of every list before its cut (see `WardenReadScope`). What a ferret is TOLD of the answer
   * is `ferretWardenView`'s, applied by the route: a scoped answer is never served as it is.
   */
  status(scope?: WardenReadScope): Promise<WardenStatusView>;
  verdicts(scope?: WardenReadScope): Promise<readonly WardenVerdict[]>;
  /** One report's text: the owner's and a person's. The route never asks for it on a ferret's behalf. */
  report(reportPath: string): Promise<string | undefined>;
  run(spawn: boolean): Promise<WardenRunView>;
  config(): ReturnType<WardenSweepService['view']>;
  /** `nameJevKey`: the same write also names the Jev key, so a save that must name it is ONE write of `warden.yaml`. */
  updateConfig(patch: unknown, options?: WardenSaveOptions): ReturnType<WardenSweepService['updateConfig']>;
  /** The owner's act of naming the Jev key in `warden.yaml`; held for the owner unless the kernel finds the caller is. */
  nameJevKey(): ReturnType<WardenSweepService['view']>;
  agenda(scope?: WardenReadScope): Promise<WardenAgendaView>;
  investigate(ferret: string, note?: string): Promise<WardenInvestigateView>;
  leave(ferret: string, duration: '1h' | '4h' | 'until_change'): ReturnType<WardenSweepService['leaveAlone']>;
  /** An event that may bring the next sweep forward (a turn ended, a ferret stopped). */
  nudgeSweep(trigger: 'turnEnd' | 'question' | 'paneDied'): void;
  /** A ferret was launched (started, resumed, revived, restarted, model switch): its quiet clock starts again now. */
  launched(ferret: string): void;
  /** A stop of this ferret was attempted (`ferret.stop_intent`): a real stop of a known launch is watched, and looked at again after its grace. */
  stopping(ferret: string, intent: string | undefined, launch: string | undefined): void;
  arm(): () => void;
}

/** A turn's wall-clock is the kernel's: monotonic time for the guard's latency. */
export const stopwatch = { monotonicMs: (): number => performance.now() };

/** How often the liveness monitor looks at every working ferret: kteam's own tick (today's). */
export const WARDEN_LIVENESS_TICK_SECONDS = 30;
/** How often the stop check looks for a stop whose grace has run out. */
const STOP_CHECK_TICK_SECONDS = 5;
/** The longest the stop check waits, inside Ferrets' queue, for the owner-hold reads before it reads the answer as held. */
const STOP_CHECK_HOLD_BOUND_MS = 5_000;

/** How often the dialog look runs: a screen a rule can leave should not wait half a minute. */
const WARDEN_DIALOG_TICK_SECONDS = 10;
/** How often the request coach looks (a ferret that ended on a question is told within about this long). */
const WARDEN_COACH_TICK_SECONDS = 30;

/** How often the done check looks for a ferret that finished and idles (it acts only after minutes of idleness). */
const WARDEN_DONE_TICK_SECONDS = 60;

/** The binary's name, for sentences that name a command a ferret types; the other halves quote it the same way. */
const BINARY = 'fy';

/** Teaching Ferretry a screen it does not know (`dialog-learn.ts`): what it clears, and the propose-then-save flow. */
export interface WardenDialogs {
  /** What Ferretry clears by itself, what the owner taught it and what waits for a yes. */
  rules(): Promise<DialogRulesView>;
  /** Propose a rule from a ferret's dialog, or save the one proposed (the owner's yes). */
  learn(request: DialogLearnRequest): Promise<DialogLearnAnswer>;
}

export function createWardenSubsystem(host: WardenHost): WardenSubsystem & {
  readonly dialogs: WardenDialogs;
  takeBootRecovery(input: AutoResumeDecideInput): Promise<HookDecision>;
} {
  const { kernel, ferrets, conversation, asks } = host;
  const nowMs = (): number => kernel.clock.nowMs();
  const turns = new TurnOrdinals();
  const entries = new NoticeEntries();
  const agenda = new AsksWardenAgenda(asks, entries);
  const machineNotices = agenda.machineNotices(new StateListedNotices(kernel.state));
  const machineReadingNotice = new MachineReadingNotice(machineNotices);
  const nowIso = (): string => new Date(kernel.clock.nowMs()).toISOString();
  const files = new StateWardenReportFiles(kernel.state);
  const reader = new WardenReportReader(files, REPORTS_DIRECTORY);
  // A finished investigator's report is the summary of its last `signal done`, masked before it is filed.
  const artifacts = new FileWardenArtifacts(files, reader, REPORTS_DIRECTORY, async investigator => {
    const summary = await ferrets.summary(investigator as FerretId);
    if (summary === undefined) return undefined;
    return await maskedSummary(kernel.redaction, summary);
  });
  const configStore = new ConfigWardenConfigStore(kernel.config);
  const bootRecovery = new StateBootRecovery(kernel.state, kernel.clock);
  let bootId: string | undefined;
  void Promise.resolve(ferrets.bootId?.())
    .then(id => {
      bootId = id;
    })
    .catch(() => undefined);
  /** Every settings answer says whether `warden.yaml` names the Jev key: a fact about a reference, never the key. */
  const naming = <View extends object>(view: View): View & { readonly jevKey: 'named' | 'not_named' } => ({
    ...view,
    jevKey: configStore.jevKeyNamed() ? 'named' : 'not_named',
  });
  // A settings screen hears warden.yaml move the moment the kernel reloads it, from any editor (not only on mount).
  kernel.config.watch(WARDEN_CONFIG, () => kernel.events.publish(WardenConfigChanged, {}));

  const acted: Parameters<typeof createWardenRemedies>[0]['acted'] = (ferret, action, outcome, leftAlone) =>
    kernel.events.publish(WardenActed, {
      ferret: ferret as FerretId,
      action,
      outcome,
      ...(leftAlone === undefined || leftAlone.length === 0 ? {} : { leftAlone: [...leftAlone] }),
    });
  // ── the remedies: every one goes through Ferrets or Conversation, never around them (`remedies.ts`) ──────────────
  const terminals = (): TerminalsApi | undefined => host.terminals?.();
  const browsers = (): BrowsersApi | undefined => host.browsers?.();
  const {
    remedies,
    resume: automaticResume,
    stopIf,
  } = createWardenRemedies({
    ferrets,
    conversation,
    asks,
    acted,
    browsers,
    noticeUndelivered: (ferret, reason) => kernel.log.info('warden.notice_undelivered', { ferret, reason }),
    leadHeld: ferret => host.accounts?.()?.ownerHold?.(ferret) !== false,
  });
  const fleetNow = async () => await readFleet(ferrets, conversation, asks, turns, ferret => `ferrets/${ferret}`);

  // ── the liveness monitor: what the Warden SEES of each working ferret between sweeps (today's) ────────────────────
  // Each tick takes Terminals' look at the ferret's own pane (masked screen, process tree) and Conversation's digest of
  // its transcript tail; the monitor folds them into the ledger the sus classifiers read and says which ferrets it is
  // watching. It runs only while Terminals is on: off, no ferret is looked at, Ferrets' own account stands in (a
  // running ferret counts as watched) and `dead_monitor`, `sus_*` and `agent_frozen` do not run.
  /** One look at a ferret: its own pane, the transcript's growth, and what the MODEL wrote (by author). Total. */
  const takeSample = async (target: { readonly id: string }): Promise<LivenessSample> => {
    const pane = terminals();
    if (pane === undefined) return {};
    const [sample, transcriptHash, model] = await Promise.all([
      pane.liveness(target.id as FerretId).catch((): LivenessSample => ({})),
      transcriptDigest(conversation, target.id as FerretId),
      modelEvidence(conversation, target.id as FerretId),
    ]);
    return {
      ...sample,
      ...(transcriptHash === undefined ? {} : { transcriptHash }),
      ...(model === undefined ? {} : { model }),
    };
  };
  const liveness = new WardenLivenessMonitor(
    {
      targets: async () => livenessTargets(await fleetNow()),
      sample: takeSample,
      // A nudge Mailbox only queued has landed when its send says `delivered`; anything else is not a receipt.
      receipt: async (ferret, sendId) =>
        (await conversation.sendRecord(ferret as FerretId, sendId).catch(() => undefined))?.fate === 'delivered',
      monotonicMs: () => (host.monotonicMs ?? stopwatch.monotonicMs)(),
      // Time the owner holds a ferret (any surface) is never counted as its silence after an interrupt.
      ownerHold: async ferret => await ladderHeld(ferret),
      // The model step (Surfaces S2): one question about a quiet ferret whose signals are mixed, before it is nudged.
      // The call is made outside the sweep's exclusive section; only counting it in is done inside.
      judge: async (target, look) => {
        const asked = await stuckAsker.ask({
          sessionId: target.id,
          assessment: look.assessment,
          ledger: look.ledger,
          nowMs: look.nowMs,
          ...(look.sample.pane === undefined ? {} : { pane: look.sample.pane }),
        });
        if (asked.judgement !== undefined) {
          const { judgement } = asked;
          await loop.exclusive(async () => await stuckAsker.note(judgement));
        }
        return asked.verdict;
      },
      nowMs,
    },
    WARDEN_LIVENESS_TICK_SECONDS,
  );
  // Armed while Terminals is on and the sweep is armed; a monitor that is not armed is never read.
  let livenessArmed = false;
  const monitorOn = (): boolean => livenessArmed && terminals() !== undefined;
  const syncLiveness = (): boolean => {
    const on = terminals() !== undefined;
    if (on && !livenessArmed) liveness.arm();
    if (!on && livenessArmed) liveness.disarm();
    livenessArmed = on;
    return on;
  };

  // ── telling the lead: a ferret that died, a move that was refused, a ferret that cannot move (`lead-teller.ts`) ─────────
  // One passive inbox receipt per ferret and cause, drained independently of remedies to the live autonomous lead; where nobody leads the
  // ferret (top-level, an interactive lead, a lead gone) the owner gets a QUIET notice on their agenda, never a phone buzz.
  const leadMemory = new StateLeadTold(kernel.state);
  const leadTeller = new WardenLeadTeller({
    fleet: fleetNow,
    nudge: async (lead, message, sendId) => {
      // Accounts' owner hold includes handed-over surfaces and pending owner input. Unknown is held, never typed blind.
      if (host.accounts?.()?.ownerHold?.(lead) !== false)
        throw new Error('lead surface held or hold check unavailable');
      const sent = await conversation.send(
        lead as FerretId,
        { kind: 'warden', delivery: 'live-lead' },
        { message, ...(sendId === undefined ? {} : { sendId }), label: 'action' },
      );
      if (!sent.ok || sent.value.fate !== 'delivered')
        throw new Error('lead notice has no confirmed passive inbox receipt');
    },
    passiveRead: async (lead, sendId) => (await conversation.passiveRead?.(lead as FerretId, sendId)) ?? 'absent',
    mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
    noteOwner: async notice =>
      (
        await agenda.noticeOutcome(notice.sessionId, {
          sourceRef: notice.sourceRef,
          subject: notice.subject,
          why: await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(notice.why)),
          context: 'A ferret died, or could not be moved, and no live autonomous lead could receive this notice.',
          howToResolve: 'Nothing to answer. The commands above are yours to run if you want to act on it.',
        })
      ).write,
    ownerItemExists: async key =>
      (await asks.find({ key: RaiseKeySchema.parse(key), state: ['open'], limit: 1 })).rows.length > 0,
    memory: leadMemory,
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  });

  // ── auto-revive: today's default-on revive, resuming through Ferrets under today's automatic refusals ─────────────
  // It revives only a ferret that DIED (status `failed`, its last terminal event an abnormal exit: `classifyEnd`). What
  // the session journal said is now Ferrets' own `FerretSummary.cause`, read back as that one event (`reviveEventsOf`).
  // The breaker, the per-day caps and the owner's `mayActAlone.resume` govern it as before.
  const revive = new WardenReviveService({
    events: {
      read: async ferret => reviveEventsOf(await ferrets.get(ferret as FerretId)),
      emit: async (ferret, type, data) => kernel.log.info(type, { ferret, ...scalars(data) }),
    },
    resume: automaticResume,
    // Ferrets owns the runner and refuses a resume it cannot start; there is no separate tmux server to wait for.
    tmuxReady: async () => true,
    // The machine's restart, told from a crash by the boot id each of the ferret's own cause lines carries (Ferrets' read).
    boot: {
      bootId: async () => await ferrets.bootId?.(),
      causes: async id => (await ferrets.causes?.(id as FerretId)) ?? { kind: 'unavailable' },
    },
    recovery: bootRecovery,
    current: async id => {
      const ferret = await ferrets.get(id as FerretId);
      return ferret === undefined
        ? (await ferrets.rosterComplete?.()) === true
          ? 'gone'
          : undefined
        : wardenFleetSession(ferret, 0, undefined, '');
    },
    recoveryFault: async () => {
      await machineNotices.raiseOrUpdate(
        'warden-boot-recovery-unreadable',
        {
          subject: 'Warden cannot read its boot recovery ledger',
          why: 'Boot recovery is paused. Core retains new restart recoveries; ordinary crash revival continues.',
          howToResolve: 'Check boot-recovery.json in Warden state and repair the unreadable file.',
        },
        ['boot-recovery'],
      );
    },
    startsHeld: () => kernel.loop?.machineHold?.().holdStarts === true,
    // Spend cap first: a login past its budget starts nothing new, said before anything is started.
    spendHeld: async login => spendHeldReason(await facts.facts(), login),
    cutCommand: async id => await readCutProgram(conversation, kernel, id),
    ownerHold: async id => {
      if (host.accounts?.()?.ownerHold?.(id) !== false)
        return 'a person holds it, or the owner-hold check is unavailable';
      const open = await findAll(asks, { in: `ferret:${id}`, state: ['open'], type: [...QUESTION_TYPES] });
      return open.length === 0 ? undefined : 'it has an open question or proposal';
    },
    // A ferret's third death in a row on one login: the mover PROPOSES another login (its lock, hold read and cap apply).
    moveLogin: reviveMoveLogin({
      harnessOf: harnessOfFerret(id => ferrets.get(id), recordedFamilyOfKey),
      mover: () => autoMoveService,
    }),
    // The machine's "Auto-resume after restart" switch, Runtimes' to answer (no per-ferret switch exists). Runtimes off, or
    // unable to say, is no: the revive then does nothing, as a hold that cannot be checked is a hold.
    autoResume: async () => await host.runtimes?.()?.autoResume(),
    sleep: async ms =>
      await new Promise<void>(resolve => {
        kernel.clock.after(milliseconds(ms), resolve);
      }),
    notifyOwner: async notice => {
      // The breaker's one notice lands on the ferret that tripped it, as a plain notification (today's); a ferret left
      // dead at the hourly cap gets the same kind of notice, one per ferret per hour.
      await agenda.notice(
        notice.sessionId,
        notice.kind === 'cap'
          ? {
              sourceRef: 'warden-revive-cap',
              subject: await maskedRedactor(kernel.redaction).batch(
                async scrub => await scrub.text(`${notice.title}: ${notice.subject}`),
              ),
              why: notice.why,
              context: 'Auto-revive left one ferret stopped after it died four times in an hour.',
              howToResolve: 'Nothing to answer. Look at why it keeps dying, then resume it yourself.',
            }
          : {
              sourceRef: 'warden-revive-breaker',
              subject: `${notice.title}: ${notice.subject}`,
              why: notice.why,
              context: 'Auto-revive paused itself after revived sessions kept dying.',
              howToResolve:
                'Nothing to answer. Look at why sessions keep dying; revives resume by themselves after the pause.',
            },
      );
    },
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    lead: async request => await leadTeller.tell(request),
  });

  // ── investigators ────────────────────────────────────────────────────────────────────────────────────────────────────
  // Each starts through Ferrets as the Warden, in a folder of its own that the kernel's scratch port made outside the
  // Ferretry home (never the home, never a project), and hands its report back with `signal done` (`spawner.ts`).
  const workFolders = new ScratchWardenWorkFolders(kernel.scratch);
  const spawner: WardenSpawner = ferretsWardenSpawner({ ferrets, folders: workFolders });

  // The logins an investigation may run on: this machine's agent runtimes by NAME, and its default runtime for an owner who
  // never chose one (`runtime-agents.ts`). Runtimes not answering is "unreadable": it condemns no account and leaves the login
  // not set. Ferrets resolves the runtime at the start itself and refuses a signed-out one: the sweep then strikes that
  // account and tries the next, which is the check that matters. (The harness keys Ferrets lists are not runtime names.)
  const agents: WardenAgentInventory = runtimesWardenAgents(() => host.runtimes?.());

  // ── auto-move: a ferret on a login that hit its limit goes to one with room (`auto-move-service.ts`) ────────────────
  // No Jev, no investigation, no spend: a rule over recorded facts and the owner's `autoMove` setting. The act is
  // Ferrets' own move (same session, same conversation), under its own safety check and NEVER forced; the Warden only
  // chooses the login, and only for a ferret nothing of the owner's is open on.
  const facts = new WardenFleetFacts(
    () => host.runtimes?.(),
    () => host.logins?.(),
    () => host.usage(),
    async () => (await ferrets.paneLimits?.()) ?? [],
    () => kernel.clock.now() as string,
    async () => parseStoredWardenConfig(await configStore.read()).config.staleAfterMs,
  );
  const moveLedger = new StateAutoMoveLedger(kernel.state, leadMemory);
  /** The ferrets the mover remembers waiting for a limit to reset: read again once Ferrets stops showing the limit. */
  const waitingForReset = async (): Promise<readonly string[]> => {
    try {
      return waitingFerrets(parseAutoMoveMemory(await moveLedger.read()) ?? EMPTY_AUTO_MOVE_MEMORY);
    } catch {
      return [];
    }
  };
  // ONE yes or no from Accounts (an input card, a sign-in waiting on their phone, a plan card or a copied secret all
  // answer it), then the ferret's own prompt. A check that cannot be made is a reason not to act: the mover reads it, and so
  // does the stuck ladder before it types Escape or stops a ferret (a screen a person holds is theirs).
  // GAP(warden): a terminal or browser the ferret handed to the owner is not on any 5.0 port, so it is not checked.
  const ownerHeld = async (sessionId: string): Promise<string | undefined> => {
    const held = host.accounts?.()?.ownerHold?.(sessionId);
    if (held === undefined)
      return "whether something of the owner's is open on it could not be checked (Accounts did not answer)";
    if (held)
      return 'it has something of the owner open (an input, a sign-in approval on their phone, a plan or a secret it copied)';
    return await ownerHoldReason(
      {
        inputCardOpen: () => false,
        phoneApprovalOpen: () => false,
        planAwaitingOwner: () => false,
        heldSecrets: () => 0,
        surfaceAsked: async () => false,
        state: async id => {
          const [summary, prompt] = await Promise.all([ferrets.get(id as FerretId), ferrets.prompt?.(id as FerretId)]);
          if (summary === undefined || prompt === undefined) return undefined;
          return {
            status: statusOf(summary),
            ...(prompt.permissionRequest === undefined ? {} : { permissionRequest: prompt.permissionRequest }),
            ...(ownerFacingDialog(prompt.dialog) === undefined ? {} : { harnessDialog: prompt.dialog }),
          };
        },
      },
      sessionId,
    );
  };

  // The ferrets the mover could not move, as ONE machine item (`auto-move-failures.ts`), beside the stuck-input list below.
  // It lists a ferret where the failure is recorded, and drops it once the ferret is moved, stopped or gone.
  let autoMoveService: WardenAutoMoveService | undefined;
  const autoMoveFailures = new AutoMoveFailures(
    new StateMachineMembers(kernel.state, AUTO_MOVE_FAILED_REF),
    machineNotices,
    {
      // A stopped or gone ferret needs no move: `undefined`.
      current: async sessionId => {
        const ferret = await ferrets.get(sessionId as FerretId).catch(() => undefined);
        if (ferret === undefined || ferret.state === 'stopped') return undefined;
        return {
          agent: ferret.runtime ?? ferret.harness,
          name: ferret.name,
          midTurn: ferret.state === 'working',
        };
      },
      // The login the mover's own ranking would pick for it now (the first ready one), or none.
      candidate: async sessionId => {
        const ferret = await ferrets.get(sessionId as FerretId).catch(() => undefined);
        const harness = ferret === undefined ? undefined : recordedFamilyOfKey(ferret.harness);
        if (ferret === undefined || harness === undefined || autoMoveService === undefined) return undefined;
        const config = parseStoredWardenConfig(await configStore.read()).config;
        const [candidates] = await autoMoveService.moveCandidates(
          [
            {
              config: {
                id: ferret.id,
                mode: ferret.mode ?? 'interactive',
                agent: ferret.runtime ?? ferret.harness,
                harness,
              },
            },
          ],
          config,
        );
        return candidates?.candidates[0];
      },
    },
    nowIso,
  );
  const autoMove = new WardenAutoMoveService({
    mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
    failed: async (sessionId, detail, quiet) =>
      await autoMoveFailures.note(
        sessionId,
        await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(detail)),
        quiet,
      ),
    settled: async () => await autoMoveFailures.reconcile(),
    proposed: async sessionId => await autoMoveFailures.forget(sessionId),
    lead: async request => await leadTeller.tell(request),
    approvals: async (sessionId, from, sinceMs, askId) => await agenda.moveApprovals(sessionId, from, sinceMs, askId),
    facts: async () => await facts.facts(),
    // The full ladderHeld, failing closed. A Browsers port that is undefined means the plugin is off (no page to hold); a read that fails is held.
    ownerHold: async sessionId => await ladderHeld(sessionId),
    // Ferrets reads no background job and its move refuses one in flight (never forced), so the mover sees none: a
    // ferret with jobs is refused by the move's own check and the owner is told, as a failed move. The ask-to-stop and
    // force-stop paths need a Ferrets read of the jobs that 5.0 does not publish yet (GAP).
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (sessionId, request) => {
      if (ferrets.move === undefined) throw new Error('Moving a ferret to another account is not available here.');
      const moved = await ferrets.move(sessionId as FerretId, request.agent, {
        origin: WARDEN_SWEEP_ORIGIN,
        actor: 'warden',
        movedBy: 'warden',
        note: request.note,
        expectedAgent: request.from,
        // The exact model and effort, held by Ferrets under its move lock: a plan that would change either is refused first.
        model: request.keep.model,
        keep: request.keep,
      });
      if (!moved.ok) throw new MovePreflightRefusal(moved.error);
    },
    // The same guarded resume every Warden act makes (`remedies.resume`: it refuses where today's authorizeResume does).
    resume: async (sessionId, message) => {
      await remedies.resume(sessionId, message, WARDEN_SWEEP_ORIGIN);
    },
    agentOf: async sessionId => {
      const ferret = await ferrets.get(sessionId as FerretId).catch(() => undefined);
      return ferret === undefined ? undefined : (ferret.runtime ?? ferret.harness);
    },
    launchOf: async sessionId => {
      return await ferrets.launchFacts(sessionId as FerretId).catch(() => undefined);
    },
    ledger: moveLedger,
    propose: async (proposal, because, reading) => {
      try {
        const ferret = await ferrets.get(proposal.sessionId as FerretId).catch(() => undefined);
        await agenda.proposeMove(
          proposal,
          proposalWords(proposal, ferret?.name ?? proposal.sessionId, because, reading),
        );
        return 'raised';
      } catch (error) {
        return { refused: error instanceof Error ? error.message : String(error) };
      }
    },
    notifyOwner: async notice => {
      await agenda.notice(notice.sessionId, {
        sourceRef: 'warden-auto-move',
        subject: `${notice.title}: ${notice.subject}`,
        why: notice.why,
        context:
          notice.trigger === 'login_ended'
            ? 'A ferret whose login ended waits until that login is signed in again, or until you approve moving it to another login.'
            : 'A ferret whose login hit a limit waits, or you approve moving it to another login. The Warden moves it by itself only between two logins you marked "Allow automatic moves".',
        howToResolve: 'Nothing to answer. Move the ferret yourself if you want it on another login now.',
      });
    },
    emit: async (sessionId, type, data) => kernel.log.info(type, { ferret: sessionId, ...scalars(data) }),
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
  });
  autoMoveService = autoMove;
  // The owner's answer to a proposed move ("Move X to Y?") makes the move, here, before the ask counts as answered: a move that
  // cannot be made is the sentence they read, and the approval stays open. Any other ask of the Warden's has nothing to apply.
  asks.registerSource({
    apply: async answer => {
      const proposal = proposalOfKey(answer.raiseKey);
      if (proposal === undefined) return 'applied';
      if (!isOwner(answer.by)) return { refused: 'Only you can approve moving a ferret to another login.' };
      // No commits immediately. Its report is recovered from the durable answer feed by the separate drain.
      if (answer.answer.effect !== 'approve') return 'applied';
      const config = parseStoredWardenConfig(await configStore.read()).config;
      const moved = await autoMove.approve(proposal, config, nowMs(), answer.ask);
      return moved === 'moved' ? 'applied' : moved;
    },
  });

  // What the sweep and the stuck ladder's model step (`stuck-asker.ts`) share: one guard, one redactor, one state.
  const investigationsHeld = (): boolean => kernel.loop?.machineHold?.().shedOptional === true;
  const stuckPorts: StuckAskerPorts = {
    investigationsHeld,
    guard: () => new JevTriageGuard(kernelSecretSender(kernel.secrets), stopwatch),
    redactor: maskedRedactor(kernel.redaction),
    state: new StateWardenStateStore(kernel.state, leadMemory),
    config: configStore,
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  };
  const stuckAsker = new WardenStuckAsker(stuckPorts);
  // Steps 3 and 4 of the stuck ladder (`stuck-ladder.ts`): interrupt a ferret that did not answer the nudge, stop one that did not
  // answer that, and tell its lead. A ferret counts as working while its status says so, or says the ladder interrupted it.
  const launchKey = async (id: string): Promise<string> =>
    `L${parseWardenRuntimeState(await stuckPorts.state.read()).launches?.[id] ?? 0}`;
  /** Anything of the owner's: Accounts' hold, then every surface. Whatever cannot be proved clear is held. */
  const ladderHeld = async (id: string): Promise<string | undefined> => {
    const held = await ownerHeld(id);
    if (held !== undefined) return held;
    if (terminals() === undefined) return 'whether it has a terminal open could not be read (Terminals did not answer)';
    const viewers = await sideTerminalViewers(terminals(), id as FerretId);
    if (viewers === undefined) return 'whether it has a terminal open could not be read';
    if (viewers > 0) return 'someone has a terminal of it open';
    const watchers = await ownPaneViewers(terminals(), id as FerretId, async ferret => await ferrets.handle(ferret));
    if (watchers === undefined) return 'whether someone has its own screen open could not be read';
    if (watchers > 0) return 'someone has its own screen open';
    // GAP(warden): whether a browser page was HANDED to the owner is not on any port the Warden reads, so a ferret holding one is left alone.
    const pages = await browsers()
      ?.pagesOf(id as FerretId)
      .catch(() => undefined);
    if (browsers() !== undefined && pages === undefined) return 'whether it has a browser page open could not be read';
    if (pages !== undefined && pages.length > 0)
      return 'it holds a browser page, and whether it was handed to the owner cannot be proved';
    return undefined;
  };
  const stuckLadder = new WardenStuckLadder({
    remedies,
    gate: async (id, act, episode) =>
      await liveGate(
        {
          ferret: async ferret => {
            const found = await ferrets.get(ferret as FerretId);
            if (found === undefined) return undefined;
            return {
              state: found.state,
              mode: found.mode ?? 'interactive',
              waiting: found.waiting !== undefined,
              ...(found.working === undefined ? {} : { workingUntil: found.working.until }),
              finished: found.finishedAt !== undefined,
            };
          },
          prompt: async ferret => await ferrets.prompt?.(ferret as FerretId),
          ownerHold: ladderHeld,
          launch: launchKey,
          launchedSince: (ferret, ms) => liveness.launchedSince(ferret, ms),
          fresh: async ferret => {
            const target = livenessTargets(await fleetNow()).find(candidate => candidate.id === ferret);
            if (target === undefined) return 'it is not in the fleet';
            return liveness.freshLife(target, await takeSample(target));
          },
          nowMs,
        },
        id,
        act,
        episode,
      ),
    launch: launchKey,
    ended: async id => {
      const found = await ferrets.get(id as FerretId);
      return found === undefined || found.state === 'stopped' ? 'ended' : 'live';
    },
    lead: async request => await leadTeller.tell(request),
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  });
  /** The board as the Warden reads it (the sweep and the done check): off, no port. */
  const wardenBoard = () => {
    const board = host.board();
    return board === undefined
      ? undefined
      : boardReader(board, {
          // A helper is a ferret another ferret started: it may not move tasks, so its brief does not say to.
          isHelper: async ferret => (await ferrets.get(ferret as FerretId))?.parent !== undefined,
          jobsSection: async ferret => {
            const kept = await host.jobKeeper?.()?.jobs(ferret);
            return kept === undefined ? undefined : keptJobsSection(kept, nowMs());
          },
        });
  };
  const service = new WardenSweepService(
    {
      investigationsHeld,
      orphans: {
        // Every orphaned card nobody can be messaged about is a row of ONE item on the machine board, as v4 listed
        // them (a standing raise): the same item while the list changes, nothing written when it is the same,
        // closed when it is empty, and raised again after the owner closed it only when a card joins. An Agenda that
        // refuses it makes the sweep journal `fleet.warden_orphan_failed` once per reason and try again next sweep:
        // one attempt of one item.
        sync: async (item, announce) => {
          await agenda.standingOrphans(item, announce);
        },
        // The per-card asks an earlier Warden left on ferret boards, closed once (the memory names which boards).
        remove: async resolution => {
          await agenda.resolveSource(resolution.sessionId, 'agent-raised', resolution.sourceRef, resolution.note);
        },
      },
      // THE SEAM THAT KEEPS "NO UNATTENDED SPEND BY SURPRISE": the Jev key is spent only by the kernel
      // (`kernel.secrets.send`, D2 #19), and only once the OWNER wrote `jev.key: ${secret:JEV_API_KEY}` into warden.yaml;
      // until then every call is `not_set` and nothing leaves the machine. The layer and its caps still gate each call.
      // GAP(warden): this one line is untested through a sweep (5.0 Ferrets reports no state a Jev-triaged flag comes
      // from); the guard over `kernelSecretSender` is tested on a host with the Warden's own manifest
      // (tests/unit/jev-kernel-secret.test.ts).
      guard: stuckPorts.guard,
      evidence: { evidence: async () => ({ recentTurns: [] }) },
      redactor: stuckPorts.redactor,
      remedies,
      // An investigation is priced from its OWN analytics row — one keyed read per investigation, never a read of the
      // whole history per item. Unpriced (or Usage off) is `undefined`, and the sweep asks again for a day.
      costs: { costUsd: async investigator => await host.usage()?.sessionCostUsd?.(investigator) },
      feed: { board: async ferret => await agenda.feed(ferret) },
      fleet: {
        fleet: async () => {
          const fleet = await fleetNow();
          const limited = await limitedFerrets(ferrets, await waitingForReset());
          if (!monitorOn()) return withRateLimited(fleet, limited);
          const now = isoFromMs(nowMs());
          const leftovers = browsers() !== undefined;
          return withRateLimited(
            fleet.map(session => withLiveness(session, liveness, now, leftovers)),
            limited,
          );
        },
        // A monitor that has stopped seeing is ONE fault of this daemon, never one per ferret.
        monitorStalled: () => monitorOn() && liveness.stalled(),
        ladderStep: id => (monitorOn() ? liveness.ladderStep(id) : undefined),
        hostLoad: host.hostLoad ?? hostLoad,
      },
      ladder: stuckLadder,
      spawner,
      artifacts: onceFiled(artifacts),
      state: stuckPorts.state,
      config: configStore,
      agents,
      usage: { accounts: async () => [] },
      verdicts: { recent: async scope => await reader.readVerdicts(undefined, scope).catch(() => undefined) },
      attention: agenda,
      journal: stuckPorts.journal,
      jevChecks: new StateWardenJevCheckLog(kernel.state, nowMs),
      revive,
      autoMove,
      // Board off (or not loaded): no port, so no card is reported orphaned and none is cleared.
      board: wardenBoard,
      // The send ledgers: a sub-ferret overdue on a report its parent asked for is flagged `report_overdue`, nudged
      // once, and its parent told (a ferret that declared a wait or said `signal done` is skipped).
      exchanges: { sends: async ferret => await exchangeSends(conversation, ferret as FerretId) },
      // A message of ours typed and never sent, and a queue stuck far past due (B187): both checks read Conversation's
      // ledger and queue, act only through its verified paths, and list a ferret on ONE machine notice each.
      stuckInput: conversationStuckInput(
        conversation,
        new StuckInputList(new StateMachineMembers(kernel.state, INPUT_STUCK_REF), machineNotices, nowIso),
        { record: (type, data) => kernel.log.info(type, data) },
        ferrets,
      ),
      stuckInbox: conversationStuckInbox(
        conversation,
        new StuckInboxList(new StateMachineMembers(kernel.state, INBOX_STUCK_REF), machineNotices, nowIso),
      ),
      nowMs,
      capabilities: () => `${crypto.randomUUID()}${crypto.randomUUID().replaceAll('-', '')}`,
    },
    {
      clientName: BINARY,
      wardenCwd: '',
      supervisesMonitors: true,
      mayAct: false,
      machineName: () => undefined,
    },
  );

  // ── dialog watch: a ferret parked on a harness screen nothing pre-answered is told to the owner ONCE per episode ───
  // Not a flag and not a sweep step: a rule over the dialog Ferrets already recorded (`dialog-watch.ts`).
  // A screen a rule knows how to leave is left in the same look, before the owner is told of anything (`dialog-clear.ts`).
  const builtInRules = builtInDialogRules(host.dialogRules ?? (() => []), (type, data) => kernel.log.info(type, data));
  // A ferret the owner drives is pressed only while idle and unheld: the same reads the stuck ladder makes, plus a typing look.
  const screenStateOf = ferretScreenState(ferrets, {
    accountsHold: id => host.accounts?.()?.ownerHold?.(id),
    // SIDE terminals the ferret opened, and its OWN pane (the app's Console, a `tmux attach`): the same two reads the stuck ladder makes
    // (`terminal-holds.ts`). A read that cannot be proved is `undefined`, which is held.
    viewers: async id => await sideTerminalViewers(terminals(), id as FerretId),
    ownPane: async id =>
      await ownPaneViewers(terminals(), id as FerretId, async ferret => await ferrets.handle(ferret)),
    // No Browsers plugin: no page to hold. A plugin that cannot answer is an unread fact.
    pages: async id => (browsers() === undefined ? 0 : (await browsers()?.pagesOf(id as FerretId))?.length),
  });
  const dialogRules = dialogRuleSource(kernel.config, builtInRules);
  const dialogClear = new WardenDialogClear({
    rules: dialogRules.rules,
    builtIn: dialogRules.isBuiltIn,
    screenState: screenStateOf,
    nudgeOf: ruleId => builtInRules.nudgeOf(ruleId),
    ...ferretClearPane(ferrets),
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    memory: new StateMachineMembers(kernel.state, DIALOG_CLEAR_REF),
    record: (type, data) => kernel.log.info(type, data),
  });
  const decisions = host.decisions;
  const commandPrompts = new WardenCommandPrompts({
    ...ferretCommandPrompt(ferrets, conversation),
    screenState: screenStateOf,
    ...ferretClearPane(ferrets),
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    nowMs,
    fingerprint: episodeFingerprint(kernel.state),
    memory: new StateMachineMembers(kernel.state, COMMAND_PROMPT_REF),
    ...(decisions === undefined
      ? {}
      : {
          later: async (input: CommandPromptInput) =>
            await decideCommand({ ask: async request => await decisions.decide(request) }, input),
        }),
    acted: (sessionId, action, outcome, detail, by) => {
      acted(sessionId, action, outcome);
      void service
        .noteAct({ at: nowIso(), sessionId, action, outcome, by: 'warden', actor: by ?? 'auto', detail })
        .catch(error =>
          kernel.log.info('fleet.warden_command_prompt_unlisted', { reason: String(error).slice(0, 200) }),
        );
    },
    record: (type, data) => kernel.log.info(type, data),
  });
  const dialogWatch = new WardenDialogWatch({
    dialogs: async () => await watchableDialogs(ferrets, fleetNow),
    memory: new StateMachineMembers(kernel.state, DIALOG_WATCH_REF),
    notices: agendaDialogNotices(agenda),
    clear: dialogClear,
    prompts: commandPrompts,
    // A prompt of an autonomous ferret that Warden cannot answer and that has stood: its LEAD hears once (never an owner card).
    // The lead is told through the teller's LEAD-ONLY delivery: it is kept and retried until a lead takes it, never put on the owner's list.
    episode: () => String(nowMs()),
    lead: async (watched, episode) =>
      (await leadTeller.tell({
        sessionId: watched.sessionId,
        causeKey: `prompt:${watched.dialog.id}:${episode}`,
        cause: { kind: 'prompt_stuck', why: { code: 'standing' } },
      })) !== 'unsent',
    record: (type, data) => kernel.log.info(type, data),
  });

  // ── the done check: a ferret that finished and idles is asked once, then stopped by Ferrets' CONDITIONAL stop ──
  // Not a sweep step (`done-check.ts`): a rule over the task, the idle prompt and the owner's holds, with its own durable episodes.
  const doneReads: DoneFactsDeps = {
    ferrets, // its runner handle, independent of the sweep's queued launch counter
    conversation,
    focusTask: async ferret => await wardenBoard()?.focusCard(ferret),
    // Asked again inside Ferrets' queue for the ferret, so it is bounded: an unreadable surface or a slow one is held.
    held: async ferret => await boundedHold(ladderHeld(ferret)),
  };
  const doneCheck = new WardenDoneCheck({
    config: async () => {
      const config = await service.currentConfig();
      return { enabled: config.enabled, mayNudge: config.mayActAlone.nudge, mayKill: config.mayActAlone.kill };
    },
    fresh: doneFresh({ rosterComplete: async () => (await ferrets.rosterComplete?.()) === true, fleet: fleetNow }),
    facts: doneFacts(doneReads),
    ...doneLast(doneReads),
    ask: async (ferret, message) => {
      // Only a question Mailbox says was DELIVERED starts the ten minutes: without a receipt nothing is typed.
      if (remedies.nudgeReceipt === undefined) throw new Error('delivery of the question cannot be confirmed');
      return await remedies.nudgeReceipt(ferret, message);
    },
    stopIf: async (ferret, handle, reason, confirm) => await stopIf(ferret, handle, reason, confirm),
    lead: async request => await leadTeller.tell(request),
    memory: new StateMachineMembers(kernel.state, DONE_CHECK_REF),
    // The audit line is a read-modify-write of the sweep's own state file: it runs in the sweep's chain, never beside it.
    record: async action => await loop.exclusive(async () => await service.noteAct(action)),
    journal: { record: (type, data) => kernel.log.info(type, data) },
    nowMs,
  });

  // ── request coaching: a ferret that ended its turn on a question to the owner, with no Request open, is told once to raise one ──
  // Not a flag and not a sweep step: its own look on its own tick (`lib/request-coach.ts`). It types nothing at a ferret someone holds.
  const requestCoach = new WardenRequestCoach(
    ferretRequestCoachPorts(
      {
        asks,
        conversation,
        fleet: fleetNow,
        allowed: async () => {
          // Optional work: it waits while the machine is overloaded, and the ferret is looked at again when that is over.
          if (investigationsHeld()) return false;
          const current = await service.currentConfig();
          return current.enabled && current.mayActAlone.nudge;
        },
        ownerHold: ladderHeld,
        nudge: async (sessionId, message) =>
          await sayNowOrTakeBack(remedies.nudgeReceipt, conversation, sessionId, message),
      },
      {
        memory: new StateMachineMembers(kernel.state, REQUEST_COACH_REF),
        record: (type, data) => kernel.log.info(type, scalars(data)),
        nowMs,
      },
    ),
  );

  // ── teaching Ferretry a screen it does not know: a proposal the owner reads, then saves ──
  const dialogProposals = new StateMachineMembers(kernel.state, DIALOG_PROPOSALS_REF);
  const dialogLearn = dialogLearnService({
    ferrets,
    config: kernel.config,
    state: kernel.state,
    mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
    proposals: dialogProposals,
    record: (type, data) => kernel.log.info(type, data),
  });

  // A flag is announced when it first appears (not on every sweep that still sees it).
  let flagged = new Set<string>();
  const announce = (view: WardenRunView): void => {
    const now = new Set<string>();
    for (const anomaly of wardenFlags(view)) {
      const key = `${anomaly.sessionId}|${anomaly.kind}`;
      now.add(key);
      if (!flagged.has(key))
        kernel.events.publish(WardenFlagged, { ferret: anomaly.sessionId as FerretId, kind: anomaly.kind });
    }
    flagged = now;
  };

  const leadAnswers = new StateLeadAnswerCursor(kernel.state);
  let drainingLeadReports = false;
  const drainLeadReports = async (): Promise<void> => {
    if (drainingLeadReports) return;
    drainingLeadReports = true;
    try {
      await recordCommittedDeclines(asks, leadAnswers, proposal => autoMove.declined(proposal));
      await leadTeller.reconcile();
    } catch {
      // Outbox and answer cursor are durable; the next sweep retries without holding up any remedy.
    } finally {
      drainingLeadReports = false;
    }
  };

  // The loop drives the service through its own wrapper so a timer tick and a manual run share one chain.
  const loop = new WardenSweepLoop(
    {
      run: async options => {
        await machineReadingNotice.sync(kernel.loop?.machineHold?.()).catch(() => undefined);
        const view = await service.run(options);
        void drainLeadReports();
        announce(view);
        return view;
      },
      intervalMs: async () => await service.intervalMs(),
    },
    {
      every: (intervalMs, tick) => kernel.clock.every(milliseconds(intervalMs), tick),
      after: (delayMs, action) => kernel.clock.after(milliseconds(delayMs), action),
      nowMs,
    },
  );

  // ── the stop check (piece 32): a ferret still live after its stop is stopped once more (`stop-check.ts`) ────────────
  // The hold check runs while Ferrets' queue for the ferret is held, so it is bounded: a surface that does not answer in
  // time is read as held (fail closed), never waited on.
  const boundedHold = async (check: Promise<string | undefined>): Promise<string | undefined> => {
    let cancel: (() => void) | undefined;
    const late = new Promise<string>(resolve => {
      cancel = kernel.clock.after(milliseconds(STOP_CHECK_HOLD_BOUND_MS), () =>
        resolve('whether a person holds it did not answer in time'),
      );
    });
    try {
      return await Promise.race([check, late]);
    } finally {
      cancel?.();
    }
  };
  const stopCheck = new WardenStopCheck({
    allowed: async () => {
      const config = await service.currentConfig();
      return config.enabled && config.mayActAlone.kill;
    },
    look: async ferret => {
      const found = await ferrets.get(ferret as FerretId).catch(() => 'unreadable' as const);
      if (found === 'unreadable') return 'unknown';
      return found === undefined || found.state === 'stopped' ? 'ended' : 'live';
    },
    launchedSince: (ferret, ms) => liveness.launchedSince(ferret, ms),
    // Asked again inside Ferrets' queue for the ferret, so it is bounded: an unreadable surface or a slow one is held.
    held: async ferret => await boundedHold(ladderHeld(ferret)),
    stopIf: async (ferret, launch, reason, confirm) => await stopIf(ferret, launch, reason, confirm),
    lead: async request => await leadTeller.tell(request),
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  });

  return {
    takeBootRecovery: async input => {
      const allowed = configStore.read().then(stored => {
        const { config } = parseStoredWardenConfig(stored);
        return config.enabled && config.revive.enabled && config.mayActAlone.resume;
      });
      return await bootRecovery.take(input, allowed, nowIso(), bootId);
    },
    status: async scope => {
      const due = loop.nextDueAtMs();
      return await service.status(due === undefined ? undefined : isoFromMs(due), scope);
    },
    verdicts: async scope => await reader.readVerdicts(undefined, scope),
    report: async reportPath => await reader.readReportAt(posix.join(REPORTS_DIRECTORY, posix.basename(reportPath))),
    run: async spawn => await loop.run(spawn),
    config: async () => naming(await service.view()),
    // A save that asks to name a key already named names nothing, so the journal does not say it did.
    updateConfig: async (patch, options) =>
      naming(
        await service.updateConfig(
          parseWardenConfigPatch(patch),
          options?.nameJevKey === true && configStore.jevKeyNamed() ? { ...options, nameJevKey: false } : options,
        ),
      ),
    nameJevKey: async () => {
      const held = await configStore.nameJevKey();
      const view = naming(await service.view());
      return held.length === 0 ? view : { ...view, held: [...held] };
    },
    agenda: async scope => await service.agenda(scope),
    dialogs: {
      rules: async () => await dialogRulesView(kernel.config, dialogProposals, builtInRules),
      learn: async request => {
        const address = await ferrets.resolve(request.ferret);
        if (address.kind !== 'ferret')
          throw new DialogLearnRefused(address.kind === 'ambiguous' ? address.message : `no ferret ${request.ferret}.`);
        return request.confirm === true
          ? await dialogLearn.confirm(address.id)
          : await dialogLearn.learn(address.id, request.row);
      },
    },
    // Queued inside the sweep chain, then a sweep right behind it: if a slot is free the investigation starts now.
    investigate: async (ferret, note) => {
      const queued = await loop.exclusive(async () => await service.requestInvestigation(ferret, note));
      if (queued.state === 'running') return queued;
      await loop.run(false).catch(() => undefined);
      return await service.investigationStatus(ferret);
    },
    leave: async (ferret, duration) => await loop.exclusive(async () => await service.leaveAlone(ferret, duration)),
    stopping: (ferret, intent, launch) => stopCheck.stopping(ferret, intent, launch),
    launched: ferret => {
      liveness.launched(ferret);
      stopCheck.launched(ferret);
      // Durable too, so an episode begun on an earlier launch is never acted on after a restart: counted inside the sweep chain.
      void loop.exclusive(async () => await service.noteLaunch(ferret)).catch(() => undefined);
    },
    nudgeSweep: trigger => {
      void service
        .currentConfig()
        .then(config => {
          if (config.enabled && wardenTriggerEnabled(trigger, config.events)) loop.trigger();
        })
        .catch(() => undefined);
    },
    arm: () => {
      let disarm: (() => void) | undefined;
      let stopped = false;
      // The liveness monitor's own tick (today's): one at a time — a slow tick is skipped over, never stacked. A quiet
      // ferret is nudged only while the Warden is on and the owner lets it nudge alone, inside the sweep chain; a ferret
      // that froze brings the next sweep forward. Terminals off: the tick looks at nothing.
      syncLiveness();
      let looking = false;
      const look = async (): Promise<void> => {
        if (looking || stopped) return;
        looking = true;
        try {
          if (!syncLiveness()) return;
          const config = await service.currentConfig();
          // Not allowed to nudge: a frozen verdict does not wait for a nudge that will never come (`reflexAssess`).
          const nudgeAllowed = config.enabled && config.mayActAlone.nudge;
          const events = await liveness.tick({ nudgeAllowed, interrupted: await service.interrupted() });
          const result = await loop.exclusive(async () => await service.reflex(events));
          // What Mailbox said of each nudge: step 3 may follow only one that was delivered to this launch.
          for (const nudge of result.nudges) liveness.nudgeSent(nudge.sessionId, nudge.sendId, nudge.delivered);
          if (result.frozen) loop.trigger();
        } catch (error) {
          kernel.log.warn('warden: a liveness tick failed', { error: String(error) });
        } finally {
          looking = false;
        }
      };
      const stopLooking = kernel.clock.every(milliseconds(WARDEN_LIVENESS_TICK_SECONDS * 1000), () => void look());
      // The stop check's own tick: one at a time, inside the sweep chain so it never runs beside another Warden act.
      let checkingStops = false;
      const checkStops = async (): Promise<void> => {
        if (checkingStops || stopped || stopCheck.watching === 0) return;
        checkingStops = true;
        try {
          await loop.exclusive(async () => await stopCheck.check());
        } catch (error) {
          kernel.log.warn('warden: a stop check failed', { error: String(error) });
        } finally {
          checkingStops = false;
        }
      };
      const stopChecking = kernel.clock.every(milliseconds(STOP_CHECK_TICK_SECONDS * 1000), () => void checkStops());
      // The dialog look: its own tick (the liveness one needs Terminals), one at a time, off with the Warden.
      let dialogLooking = false;
      const lookForDialogs = async (): Promise<void> => {
        if (dialogLooking || stopped) return;
        dialogLooking = true;
        try {
          await dialogWatch.look((await service.currentConfig()).enabled);
        } catch (error) {
          kernel.log.warn('warden: a dialog look failed', { error: String(error) });
        } finally {
          dialogLooking = false;
        }
      };
      const stopDialogs = kernel.clock.every(
        milliseconds(WARDEN_DIALOG_TICK_SECONDS * 1000),
        () => void lookForDialogs(),
      );
      // The done check: its own tick, one at a time, off with the Warden.
      let doneLooking = false;
      const lookForDone = async (): Promise<void> => {
        if (doneLooking || stopped) return;
        doneLooking = true;
        try {
          await doneCheck.look();
        } finally {
          doneLooking = false;
        }
      };
      const stopDone = kernel.clock.every(milliseconds(WARDEN_DONE_TICK_SECONDS * 1000), () => void lookForDone());

      // The coach look: its own tick, one at a time, off with the Warden.
      let coaching = false;
      const lookToCoach = async (): Promise<void> => {
        if (coaching || stopped) return;
        coaching = true;
        try {
          await requestCoach.look();
        } catch (error) {
          kernel.log.warn('warden: a request coach look failed', { error: String(error) });
        } finally {
          coaching = false;
        }
      };
      const stopCoach = kernel.clock.every(milliseconds(WARDEN_COACH_TICK_SECONDS * 1000), () => void lookToCoach());
      void loop.arm().then(
        off => {
          if (stopped) off();
          else disarm = off;
        },
        error => kernel.log.error('warden: the sweep timer did not start', { error: String(error) }),
      );
      return () => {
        stopped = true;
        stopLooking();
        stopChecking();
        stopDialogs();
        stopDone();

        stopCoach();
        if (livenessArmed) liveness.disarm();
        livenessArmed = false;
        disarm?.();
        void workFolders.close().catch(() => undefined);
      };
    },
  };
}

function scalars(data: Readonly<Record<string, unknown>>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(data))
    out[key] =
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? value
        : JSON.stringify(value);
  return out;
}
