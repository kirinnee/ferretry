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
import { LadderLaunches } from '../lib/fix-ladder-launch.ts';
import { ownerFacingDialog } from '../login-ended-dialog.ts';
import type { dialogLearnService } from '../dialog-learn.ts';
import type { builtInDialogRules } from '../dialog-rules-source.ts';
import type { LivenessSample } from '../lib/liveness.ts';
import { ownerHoldReason } from '../lib/owner-hold.ts';
import type { WardenAutoMoveService } from '../lib/auto-move-service.ts';
import type { WardenInboxFix } from '../lib/inbox-fix.ts';
import type { WardenLeadTeller } from '../lib/lead-teller.ts';
import type { WardenAgentInventory, WardenSweepService, WardenSpawner } from '../lib/sweep.ts';
import type { WardenLivenessMonitor } from '../lib/liveness-monitor.ts';
import type { WardenReviveService } from '../lib/revive-service.ts';
import type { WardenSweepLoop } from '../lib/runtime.ts';
import type { StuckAskerPorts, WardenStuckAsker } from '../lib/stuck-asker.ts';
import type { WardenStuckLadder } from '../lib/stuck-ladder.ts';
import type { WardenStopCheck } from '../lib/stop-check.ts';
import { ownPaneViewers, sideTerminalViewers } from '../lib/terminal-holds.ts';
import { MachineReadingNotice } from '../lib/machine-load-notice.ts';
import type { WardenHost } from '../subsystem-types.ts';

/** A turn's wall-clock is the kernel's: monotonic time for the guard's latency. */
export const stopwatch = { monotonicMs: (): number => performance.now() };

/** How often the liveness monitor looks at every working ferret: kteam's own tick (today's). */
export const WARDEN_LIVENESS_TICK_SECONDS = 30;

/** How often the stop check looks for a stop whose grace has run out. */
export const STOP_CHECK_TICK_SECONDS = 5;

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
  takeSample: (target: { readonly id: string }) => Promise<LivenessSample>;
  liveness: WardenLivenessMonitor;
  monitorOn: () => boolean;
  leadMemory: StateLeadTold;
  leadTeller: WardenLeadTeller;
  revive: WardenReviveService;
  spawner: WardenSpawner;
  agents: WardenAgentInventory;
  facts: WardenFleetFacts;
  waitingForReset: () => Promise<readonly string[]>;
  autoMove: WardenAutoMoveService;
  inboxFix: WardenInboxFix;
  investigationsHeld: () => boolean;
  stuckPorts: StuckAskerPorts;
  stuckAsker: WardenStuckAsker;
  stuckLadder: WardenStuckLadder;
  wardenBoard: () => ReturnType<typeof boardReader> | undefined;
  service: WardenSweepService;
  builtInRules: ReturnType<typeof builtInDialogRules>;
  dialogProposals: StateMachineMembers;
  dialogLearn: ReturnType<typeof dialogLearnService>;
  loop: WardenSweepLoop<WardenRunView>;
  stopCheck: WardenStopCheck;
  syncMachineReading: () => Promise<void>;
}

export function createWardenShared(host: WardenHost) {
  const late = {} as WardenBindings;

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
  const launches = new LadderLaunches();
  const launchKey = async (id: string) => await launches.capture(id, async () => await ferrets.handle(id as FerretId));
  const {
    remedies,
    resume: automaticResume,
    stopIf,
    endSurvivor,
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
  });
  const fleetNow = async () => {
    const fleet = await readFleet(ferrets, conversation, asks, turns, ferret => `ferrets/${ferret}`);
    launches.retain(fleet.map(row => row.config.id));
    return fleet;
  };
  // ONE yes or no from Accounts (an input card, a sign-in waiting on their phone, a plan card or a copied secret all
  // answer it), then the ferret's own prompt. A check that cannot be made is a reason not to act: the mover reads it, and so
  // does the stuck ladder before it types Escape or stops a ferret (a screen a person holds is theirs).
  // GAP(warden): a terminal or browser the ferret handed to the owner is not on any 5.0 port, so it is not checked.
  const ownerHeld = async (sessionId: string, stopped = false): Promise<string | undefined> => {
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
          if (prompt === undefined) return undefined;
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
  /**
   * Who is looking at the ferret's OWN pane (its console, or a person's `tmux attach`); `undefined` when nobody is. A `stopped`
   * ferret has no pane handle in its record: with no watched launch it has no pane to read, and answers as it did before the
   * stop check existed (clear, so an ordinary resume is never blocked: a cleanly stopped pane is forgotten and reads
   * unreadable). Given the launch a caller watched (`watched`), THAT pane is read, and an unreadable one is held.
   */
  const paneHeld = async (id: string, stopped = false, watched?: string): Promise<string | undefined> => {
    if (stopped && watched === undefined) return undefined;
    const watchers = await ownPaneViewers(terminals(), id as FerretId, async ferret =>
      stopped ? watched : await ferrets.handle(ferret),
    );
    if (watchers === undefined) return 'whether someone has its own screen open could not be read';
    if (watchers > 0) return 'someone has its own screen open';
    return undefined;
  };
  /**
   * Anything of the owner's: Accounts' hold, then every surface, the ferret's own pane LAST (the slowest to change under us is
   * read first, the one a person opens at any moment is read nearest the act). Whatever cannot be proved clear is held.
   * `ownPane: false` leaves that last read to the caller (the stop check asks it itself, right beside its final permission
   * read, `paneHeld`).
   */
  const ladderHeld = async (
    id: string,
    stopped = false,
    watched?: string,
    ownPane = true,
  ): Promise<string | undefined> => {
    const held = await ownerHeld(id, stopped);
    if (held !== undefined) return held;
    if (terminals() === undefined) return 'whether it has a terminal open could not be read (Terminals did not answer)';
    const viewers = await sideTerminalViewers(terminals(), id as FerretId);
    if (viewers === undefined) return 'whether it has a terminal open could not be read';
    if (viewers > 0) return 'someone has a terminal of it open';
    // GAP(warden): whether a browser page was HANDED to the owner is not on any port the Warden reads, so a ferret holding one is left alone.
    const pages = await browsers()
      ?.pagesOf(id as FerretId)
      .catch(() => undefined);
    if (browsers() !== undefined && pages === undefined) return 'whether it has a browser page open could not be read';
    if (pages !== undefined && pages.length > 0)
      return 'it holds a browser page, and whether it was handed to the owner cannot be proved';
    return ownPane ? await paneHeld(id, stopped, watched) : undefined;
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
    endSurvivor,
    startStopped,
    launches,
    launchKey,
    fleetNow,
    ownerHeld,
    ladderHeld,
    paneHeld,
    boundedHold,
    currentConfig,
    bootId: () => bootId,
    late,
  };
}

export type WardenContext = ReturnType<typeof createWardenShared>;
