import type { DrivenAssist } from '../lib/driven-keys.ts';
import type { WardenRunView } from '../lib/protocol.ts';
import { StateBootRecovery } from '../adapters/boot-recovery.ts';
import { DONE_TICK_MS } from '../lib/done-check.ts';
import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { BrowsersApi } from '@ferretry/plugin-browsers/contract';
import type { TerminalsApi } from '@ferretry/plugin-terminals/contract';
import { WARDEN_CONFIG, WardenActed, WardenConfigChanged } from '../../contract/index.ts';
import { AsksWardenAgenda, NoticeEntries } from '../asks.ts';
import type { boardReader } from '../board.ts';
import {
  ConfigWardenConfigStore,
  FileWardenArtifacts,
  StateListedNotices,
  type StateMachineMembers,
  StateWardenReportFiles,
  type StateLeadTold,
  WardenReportReader,
} from '../adapters/index.ts';
import type { WardenFleetFacts } from '../adapters/fleet-facts.ts';
import { readFleet, statusOf, TurnOrdinals } from '../fleet.ts';
import { maskedSummary } from '../lib/masked-summary.ts';
import { createWardenRemedies } from '../remedies.ts';
import { endOwnStop, recordOwnStop, type OwnStopKind, type OwnStopPorts } from '../lib/stop-acts.ts';
import { LadderLaunches } from '../lib/fix-ladder-launch.ts';
import { ownerFacingDialog } from '../login-ended-dialog.ts';
import type { dialogLearnService } from '../dialog-learn.ts';
import type { builtInDialogRules } from '../dialog-rules-source.ts';
import type { LivenessSample } from '../lib/liveness.ts';
import type { LoadWait } from '../lib/load-wait.ts';
import { ownerHoldReason, type WardenOwnerHoldKind } from '../lib/owner-hold.ts';
import { hangStands, refTellsOfStop, stillHangs } from '../lib/hang-case.ts';
import type { HangsTold } from '../lib/hangs-told.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import type { WardenAutoMoveService } from '../lib/auto-move-service.ts';
import type { AutoMoveFailures } from '../lib/auto-move-failures.ts';
import type { WardenInboxFix } from '../lib/inbox-fix.ts';
import type { ChatLeads } from '../lib/chat-leads.ts';
import type { WardenLeadTeller } from '../lib/lead-teller.ts';
import type { WardenAgentInventory, WardenSweepService, WardenSpawner } from '../lib/sweep.ts';
import type { WardenLivenessMonitor } from '../lib/liveness-monitor.ts';
import type { OutageGate } from '../lib/connectivity.ts';
import type { WardenDialogClear } from '../lib/dialog-clear.ts';
import type { WardenReviveService } from '../lib/revive-service.ts';
import type { WardenSweepLoop } from '../lib/runtime.ts';
import type { StuckAskerPorts, WardenStuckAsker } from '../lib/stuck-asker.ts';
import type { WardenStuckLadder } from '../lib/stuck-ladder.ts';
import type { WardenStopCheck } from '../lib/stop-check.ts';
import type { StopLadderService } from '../lib/stop-ladder-service.ts';
import type { WardenStrayLogins } from '../lib/stray-logins.ts';
import { ownPaneViewers, sideTerminalViewers } from '../lib/terminal-holds.ts';
import { SweepPulse } from '../lib/sweep-watch.ts';
import type { SweepSilence } from '../lib/sweep-silence.ts';
import { MachineReadingNotice } from '../lib/machine-load-notice.ts';
import type { WardenHost } from '../subsystem-types.ts';

/** A turn's wall-clock is the kernel's: monotonic time for the guard's latency. */
export const stopwatch = { monotonicMs: (): number => performance.now() };

/**
 * How often the liveness monitor looks at every running ferret. Every wait it judges is counted in SECONDS
 * ({@link WARDEN_LIVENESS_JUDGING_SECONDS}), never in looks, so this value can change without moving one of them.
 */
export const WARDEN_LIVENESS_TICK_SECONDS = 15;

/**
 * The unit the monitor's short windows are measured in (a command "running" = seen within two of them, a frozen verdict =
 * two of them apart, a late look = a gap of two of them, the quiet time after a start). It is the old look of 30 s and
 * stays 30 whatever the look is: a window in looks would be halved by every faster look.
 */
export const WARDEN_LIVENESS_JUDGING_SECONDS = 30;

/**
 * How often a ferret that waits on its owner (its turn is over) is looked at. Equal to the look = every ferret every look.
 * Measured by umar (100 ferrets, a busy server): a full round at 15 s is about 40 percent of one core, so the idle ones are looked at
 * every second look (30 s); 15 here would look at all of them every look.
 */
export const WARDEN_IDLE_LOOK_SECONDS = 30;

/** The full look (process tree, transcript) of every ferret: every 30 s; the 15 s looks between take the screen alone. */
export const WARDEN_FULL_LOOK_SECONDS = 30;

/** The same for a ferret at rest (its turn is over and no program ran at the last full look): the 100 idle ones are where the cost is. */
export const WARDEN_REST_FULL_LOOK_SECONDS = 60;

/** How often the loop detector runs: its own clock, not the look's (it reads 200 events per ferret in the Warden's one queue). */
export const WARDEN_LOOP_DETECTOR_TICK_SECONDS = 30;

/** How often the stop check looks for a stop whose grace has run out. */
export const STOP_CHECK_TICK_SECONDS = 5;

/** How often Warden tells Usage which logins are busy (Usage reads those every 15 s, so it must hear within one cadence). */
export const STEADY_BUSY_TICK_SECONDS = 15;

/** The longest the stop check waits, inside Ferrets' queue, for the owner-hold reads before it reads the answer as held. */
const STOP_CHECK_HOLD_BOUND_MS = 5_000;

/** How often the dialog look runs: a screen a rule can leave should not wait half a minute. */
export const WARDEN_DIALOG_TICK_SECONDS = 10;

/** How often the request coach looks (a ferret that ended on a question is told within about this long). */
export const WARDEN_COACH_TICK_SECONDS = 30;

/** How often the done check looks for a ferret that finished and idles (it acts only after minutes of idleness). */
export const WARDEN_DONE_TICK_SECONDS = DONE_TICK_MS / 1000;

/** The binary's name, for sentences that name a command a ferret types; the other halves quote it the same way. */
export const BINARY = 'fy';

export const REPORTS_DIRECTORY = 'reports';

export function scalars(data: Readonly<Record<string, unknown>>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(data))
    out[key] =
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? value
        : JSON.stringify(value);
  return out;
}

export interface WardenBindings {
  /** The core's boot hand-over answers (the idle-alone rule reads which ferrets were brought back at this start). */
  bootRecovery: StateBootRecovery;
  mcpOutdated: () => Promise<readonly { ferret: string; servers: string[] }[]>;
  takeSample: (target: { readonly id: string }) => Promise<LivenessSample>;
  liveness: WardenLivenessMonitor;
  monitorOn: () => boolean;
  leadMemory: StateLeadTold;
  leadTeller: WardenLeadTeller;
  /** The words for leads the owner chats with, kept until each lead has them (`022-chat-leads.feature.ts`). */
  chatLeads: ChatLeads;
  /** The ferrets whose hang was told already (`020-lead-teller.feature.ts`): the Warden's next step is no second letter. */
  hangsTold: HangsTold;
  /** When the model of a ferret last wrote, as its transcript dates it; `undefined` when that cannot be read. */
  modelWroteAt: (ferret: string) => Promise<string | undefined>;
  revive: WardenReviveService;
  spawner: WardenSpawner;
  agents: WardenAgentInventory;
  facts: WardenFleetFacts;
  waitingForReset: () => Promise<readonly string[]>;
  autoMove: WardenAutoMoveService;
  /** The ONE notice of ferrets that wait for a login or could not be moved (`050-moves.feature.ts`): a ferret whose move did not happen is put on it, never given a card of its own. */
  moveList: AutoMoveFailures;
  inboxFix: WardenInboxFix;
  investigationsHeld: () => boolean;
  jevHeld: () => boolean;
  stuckPorts: StuckAskerPorts;
  stuckAsker: WardenStuckAsker;
  stuckLadder: WardenStuckLadder;
  wardenBoard: () => ReturnType<typeof boardReader> | undefined;
  service: WardenSweepService;
  /** The same sweep over ports that report each step to the watch; only the loop's `run()` uses it (`070-sweep.feature.ts`). */
  runService: WardenSweepService;
  builtInRules: ReturnType<typeof builtInDialogRules>;
  dialogProposals: StateMachineMembers;
  dialogLearn: ReturnType<typeof dialogLearnService>;
  loop: WardenSweepLoop<WardenRunView>;
  /** The silence watch, read by the status and the doctor (`225-sweep-silence.feature.ts`). */
  selfWatch: SweepSilence;
  stopCheck: WardenStopCheck;
  /** Every stop needs somebody who takes it over (`056-stops.feature.ts`): the open points and the ladder. */
  stopLadder: StopLadderService;
  strayLogins: WardenStrayLogins;
  syncMachineReading: () => Promise<void>;
  /** Whether a busy computer holds the optional work now, and since when (`load-wait.ts`). */
  loadWait: () => LoadWait | undefined;
  /** The one question of every act, asked right before it acts: is the internet definitely down? (`190-offline.feature.ts`) */
  outage: OutageGate;
  /**
   * A NEW dialog clearer over the same rules and reads (`080-prompts.feature.ts`), remembering its attempts under its own `ref`.
   * Each feature that leaves screens takes its own, so no two share an attempt memory. `armed`, when given, is asked right before
   * EVERY key (inside the guarded key), so a clear under way presses nothing once its feature disarms. `inheritedRef`, when given, names
   * another clearer's attempt memory whose receipts this one also honours, read only (a screen that one keyed is never keyed again).
   */
  newDialogClear: (ref: string, armed?: () => boolean, inheritedRef?: string) => WardenDialogClear;
  /** What every key in a ferret the owner drives needs: the screen proof, a durable one-key-per-message memory, the Activity line (`080-prompts.feature.ts`). */
  driven: DrivenAssist;
}

type StateReader = { read(): Promise<unknown> };
type Roster = Pick<WardenHost['ferrets'], 'get' | 'rosterComplete'>;

/** Whether a ferret runs. Throws while it cannot be known: one not found is gone only once every record was read (just after a start they are not). */
export const runsNow = async (ferrets: Roster, ferret: string): Promise<boolean> => {
  const found = await ferrets.get(ferret as FerretId);
  if (found === undefined && (await ferrets.rosterComplete?.()) !== true)
    throw new Error('not every ferret was read yet');
  return found !== undefined && found.state !== 'stopped';
};

/** Whether what a notice (`sourceRef`) told of a ferret that hangs still holds, from the Warden's memory and the ferret itself. Throws when either cannot be read. */
export const hangsNow =
  (state: StateReader, ferrets: Roster, marked: (ferret: string) => Promise<boolean> = async () => false) =>
  async (ferret: string, sourceRef: string): Promise<boolean> => {
    const runs = await runsNow(ferrets, ferret);
    const stored = parseWardenRuntimeState(await state.read());
    return stillHangs(stored, ferret, runs, refTellsOfStop(sourceRef), await marked(ferret));
  };

/** When a lead last sent its ferret something after an instant, from the ferret's own sends. */
export const leadSent =
  (conversation: Pick<WardenHost['conversation'], 'sends'>) =>
  async (lead: string, ferret: string, afterMs: number): Promise<number | undefined> => {
    const sent = (await conversation.sends(ferret as FerretId)).sends
      .filter(send => send.from === lead)
      .map(send => Date.parse(send.acceptedAt))
      .filter(at => at > afterMs);
    return sent.length === 0 ? undefined : Math.max(...sent);
  };

export function createWardenShared(host: WardenHost) {
  const late = {} as WardenBindings;
  // What the sweep reports as it goes (`lib/sweep-watch.ts`): the watch reads it, nothing in the sweep depends on it.
  const pulse = new SweepPulse(host.monotonicMs ?? stopwatch.monotonicMs);

  const { kernel, ferrets, conversation, asks } = host;
  const nowMs = (): number => kernel.clock.nowMs();
  const turns = new TurnOrdinals();
  const entries = new NoticeEntries();
  // A board that cannot be read is said once per ferret and reason, not every sweep: the sweep reads the whole fleet.
  const unreadableBoards = new Map<string, string>();
  const agenda = new AsksWardenAgenda(asks, entries, (ferret, reason) => {
    if (unreadableBoards.get(ferret) === reason) return;
    unreadableBoards.set(ferret, reason);
    kernel.log.warn('warden: agenda board unreadable', { ferret, reason });
  });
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
  late.bootRecovery = bootRecovery;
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
  const launches = new LadderLaunches();
  const launchKey = async (id: string) => await launches.capture(id, async () => await ferrets.handle(id as FerretId));
  const {
    remedies: plainRemedies,
    resume: automaticResume,
    stopIf: plainStopIf,
    startStopped,
  } = createWardenRemedies({
    ferrets,
    conversation,
    asks,
    nowMs,
    launchKey,
    acted,
    browsers,
    noticeUndelivered: (ferret, reason) => kernel.log.info('warden.notice_undelivered', { ferret, reason }),
    leadHeld: ferret => host.accounts?.()?.ownerHold?.(ferret) !== false,
    chatLead: async word => await late.chatLeads.take(word),
    // Every outward call a remedy makes asks the outage gate (bound late, by 190-offline) right before it is made.
    gate: () => late.outage,
  });
  // ── every stop needs somebody who takes it over: the Warden's OWN stops write their open point BEFORE the act (`lib/stop-acts.ts`) ──
  const ownStops: OwnStopPorts = {
    report: async stop => {
      if (late.stopLadder === undefined) throw new Error('the stop ladder is not there');
      return await late.stopLadder.report(stop);
    },
    settle: async (key, why) => await late.stopLadder?.settle(key, why),
    nameOf: async ferret => (await ferrets.get(ferret as FerretId))?.name,
    nowMs,
  };
  /** A stop of the Warden's own, recorded first: no point written, no stop; a stop that did not take settles its point. */
  const stopIf = async (
    ferret: string,
    launch: string,
    reason: string,
    confirm: () => Promise<boolean>,
    kind?: Extract<OwnStopKind, 'stuck' | 'finished'>,
  ): Promise<'stopped' | 'moved' | 'declined'> => {
    if (kind === undefined) return await plainStopIf(ferret, launch, reason, confirm);
    const key = await recordOwnStop(ownStops, { ferret, kind, reason, launch });
    if (key === undefined) return 'declined';
    try {
      // "stopped" without the confirmation ever passing is a ferret that had ended before the stop entered the queue: the Warden stopped
      // nothing, so its point must not stand (the ladder would tell a lead "the Warden stopped it").
      let confirmed = false;
      const outcome = await plainStopIf(ferret, launch, reason, async () => (confirmed = await confirm()));
      if (outcome !== 'stopped' || !confirmed) await endOwnStop(ownStops, key);
      return outcome;
    } catch (error) {
      await endOwnStop(ownStops, key);
      throw error;
    }
  };
  /** The judge's stop (a verdict's STOP) is recorded first too. */
  const remedies: typeof plainRemedies = {
    ...plainRemedies,
    stop: async (ferret, reason) => {
      const key = await recordOwnStop(ownStops, { ferret, kind: 'judge', reason });
      if (key === undefined) throw new Error('the stop could not be written down first, so the ferret was not stopped');
      try {
        await plainRemedies.stop(ferret, reason);
      } catch (error) {
        await endOwnStop(ownStops, key);
        throw error;
      }
    },
  };
  const fleetNow = async () => {
    const fleet = await readFleet(ferrets, conversation, asks, turns, ferret => `ferrets/${ferret}`);
    launches.retain(fleet.map(row => row.config.id));
    return fleet;
  };
  // ONE yes or no from Accounts (an input card, a sign-in waiting on their phone, a plan card or a copied secret all
  // answer it), then the ferret's own prompt. A check that cannot be made is a reason not to act: the mover reads it, and so
  // does the stuck ladder before it types Escape or stops a ferret (a screen a person holds is theirs).
  // GAP(warden): a terminal or browser the ferret handed to the owner is not on any 5.0 port, so it is not checked.
  const ownerHeld = async (
    sessionId: string,
    stopped = false,
    kind?: WardenOwnerHoldKind,
  ): Promise<string | undefined> => {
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
          if (summary === undefined) return undefined;
          if (stopped && summary.state === 'stopped') return { status: 'stopped' };
          // A LIVE ferret whose screen could not be read (Ferrets answers `{ unreadable: true }`, never nothing, for a known ferret) shows
          // nothing and proves nothing: a person may be at it, so it is held, as an absent prompt is.
          if (prompt === undefined || prompt.unreadable === true) return undefined;
          return {
            status: statusOf(summary),
            ...(prompt.permissionRequest === undefined ? {} : { permissionRequest: prompt.permissionRequest }),
            ...(ownerFacingDialog(prompt.dialog) === undefined ? {} : { harnessDialog: prompt.dialog }),
          };
        },
      },
      sessionId,
      kind,
    );
  };
  /** Anything of the owner's: Accounts' hold, then every surface. Whatever cannot be proved clear is held. */
  const ladderHeld = async (id: string, stopped = false, kind?: WardenOwnerHoldKind): Promise<string | undefined> => {
    const held = await ownerHeld(id, stopped, kind);
    if (held !== undefined) return held;
    if (terminals() === undefined) return 'whether it has a terminal open could not be read (Terminals did not answer)';
    const viewers = await sideTerminalViewers(terminals(), id as FerretId);
    if (viewers === undefined) return 'whether it has a terminal open could not be read';
    if (viewers > 0) return 'someone has a terminal of it open';
    const watchers = stopped
      ? 0
      : await ownPaneViewers(terminals(), id as FerretId, async ferret => await ferrets.handle(ferret));
    if (watchers === undefined) return 'whether someone has its own screen open could not be read';
    if (watchers > 0) return 'someone has its own screen open';
    const rule = kind?.pages ?? 'any';
    // An owner's Yes asks nothing about pages; everything above this line still held in this rule.
    if (rule === 'ignored') return undefined;
    // The Browsers plugin being off means there is no page to hold.
    const port = browsers();
    if (port === undefined) return undefined;
    if (rule === 'with-owner') {
      // Only a page the owner has a hand in. A port that cannot say, or a read that fails, is held: never "none".
      if (port.pagesWithOwner === undefined) return 'whether it has a browser page with you could not be read';
      const withOwner = await port.pagesWithOwner(id as FerretId).catch(() => undefined);
      if (withOwner === undefined) return 'whether it has a browser page with you could not be read';
      return withOwner.length > 0 ? 'you have one of its browser pages' : undefined;
    }
    const pages = await port.pagesOf(id as FerretId).catch(() => undefined);
    if (pages === undefined) return 'whether it has a browser page open could not be read';
    if (pages.length > 0) return 'it holds a browser page, and whether it was handed to the owner cannot be proved';
    return undefined;
  };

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
  const currentConfig = () => late.service.currentConfig();
  return {
    host,
    kernel,
    ferrets,
    conversation,
    asks,
    nowMs,
    agenda,
    machineNotices,
    machineReadingNotice,
    nowIso,
    reader,
    artifacts,
    configStore,
    bootRecovery,
    naming,
    acted,
    terminals,
    browsers,
    remedies,
    automaticResume,
    stopIf,
    ownStops,
    startStopped,
    launches,
    launchKey,
    fleetNow,
    ownerHeld,
    ladderHeld,
    boundedHold,
    pulse,
    currentConfig,
    bootId: () => bootId,
    late,
  };
}

export type WardenContext = ReturnType<typeof createWardenShared>;
