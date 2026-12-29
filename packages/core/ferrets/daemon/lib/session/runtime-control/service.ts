/**
 * Changing what a RUNNING session is running, and reading what it may be changed to.
 *
 * THE DECISION IS NOT MADE HERE EITHER. `HarnessQuirkService.planSwitch` answers "refuse", "type this
 * command" or "drive the picker to this exact target", and this service only performs the answer
 * under the guarantees below. What it owns is the ORDER of things — which is the whole of the safety.
 *
 * FOUR PRECONDITIONS, IN THIS ORDER, and each one is a different question:
 *
 *   1. The session exists in the EXACT lifecycle status this caller may drive: `running` for the
 *      mounted control and `starting` for daemon-private startup.
 *   2. It is not holding the picker quarantine.
 *   3. Its pane is alive.
 *   4. Its harness is at an IDLE PROMPT.
 *
 * THE ANSWER IS THE SAME SESSION VIEW EVERY OTHER SURFACE READS, re-read after the act rather than
 * projected from it. The daemon must not claim the switch took: for Codex it is `thread_settings` in
 * the harness's own transcript that says so, and the observation projection picks that up on the very
 * next read. A view assembled here from what was REQUESTED would be the configured-model lie this
 * whole row exists to remove, one layer further in.
 *
 * IT LIVES IN THE DOMAIN, not in the composition root. The one durable effect ledger, both admission
 * checks, all four preconditions, the catalog gate and the quarantine ordering are therefore proved
 * without constructing a second mount-owned runtime implementation.
 */

import type {
  RuntimeControlRequest,
  RuntimeModelCatalog,
  RuntimeModelChoice,
  SessionView,
} from '../../protocol/session.ts';
import type { RuntimeSwitchAccount } from '../../../../contract/kinds/runtime-switch.ts';
import { byRecordedHarness } from '../../../../contract/records.ts';
import { runtimeRequestFingerprint } from './ledger.ts';
import {
  documentRefusal,
  harnessRefusal,
  needsFastFacts,
  needsLiveCatalog,
  paneRefusal,
  switchRequest,
} from './policy.ts';
import { findAccountByAgent, servableModels } from '../peers/core.ts';
import { type FrozenJsonValue, jsonObject } from '@ferretry/std';
import type { ClockPort, SerialExecutor } from '../../ports.ts';
import type { SessionId } from '../../session-id.ts';
import type { SessionEffectAdmission, SessionEffectKey, SessionEffectLedger } from '../effects/types.ts';
import {
  type CodexRuntimeCatalogCache,
  failureMessage,
  type HarnessQuirkService,
  type HarnessRuntimeCatalogs,
  type HarnessRuntimeSwitchRequest,
  type PickerSleeper,
  type RuntimeSwitchPlan,
} from '../peers/harness.ts';
import { COMPACT_ALREADY_RUNNING, COMPACT_UNSURE, type CompactScreen, readCompactScreen } from './compact-screen.ts';
import {
  CommandNotProvedError,
  type RuntimeInjector,
  type RuntimePane,
  type RuntimePaneObservation,
  type RuntimePickerTransport,
  type RuntimeQuarantinePatch,
  type RuntimeRepository,
  SessionRuntimeError,
  type SessionRuntimeStartupHeldPort,
  type SessionRuntimeSubsystem,
} from './types.ts';

/** The command each harness answers with its own native model picker. */
export const HARNESS_PICKER_COMMAND = '/model';
/** The harness-native context command. It is not a message and never advances the turn. */
export const HARNESS_COMPACT_COMMAND = '/compact';

/** How many more looks a `/compact` that drew no status line yet gets, and how far apart. Bounded: nothing here waits for the compaction itself. */
const COMPACT_LOOKS = 3;
const COMPACT_LOOK_MS = 700;

/** One look at the pane after `/compact`: the pane as read, and what its screen says about the compaction. */
interface CompactLook {
  readonly pane: RuntimePaneObservation;
  readonly screen: CompactScreen;
}

/** Nothing seen yet, and the pane is still there to be looked at again. */
const isUnknownAndAlive = (look: CompactLook | undefined): boolean =>
  look === undefined || (look.screen.kind === 'unknown' && look.pane.alive && !look.pane.dead);

/** Whether the session runs Codex. A harness with no case is refused by name, never read as the other one. */
const runsCodex = (harness: string): boolean => byRecordedHarness(harness, { claude: () => false, codex: () => true });

/**
 * Merge picker quarantine fields without weakening a verified failed-stop verdict.
 *
 * The storage adapter calls this inside its atomic state update. A standing `kill_failed` owns the
 * termination result, so runtime recovery may close its input gates and add diagnostics but may not
 * replace the status, reason, finish time, exit code, or any other terminal evidence.
 */
export function runtimeQuarantineState(current: FrozenJsonValue, patch: RuntimeQuarantinePatch): FrozenJsonValue {
  const state = jsonObject(current) ?? {};
  if (state.status !== 'kill_failed') return { ...state, ...patch };
  return {
    ...state,
    health: patch.health,
    promptReady: patch.promptReady,
    needsHuman: patch.needsHuman,
    needsHumanKind: patch.needsHumanKind,
  };
}

export interface SessionRuntimeControlPorts {
  readonly repository: RuntimeRepository;
  /** Durable begun/settled ownership for every irreversible runtime-control request. */
  readonly effects: SessionEffectLedger;
  readonly pane: RuntimePane;
  readonly injector: RuntimeInjector;
  readonly picker: RuntimePickerTransport;
  /** The per-harness decision and the recovery for a picker drive that failed part-way. */
  readonly harness: HarnessQuirkService;
  /**
   * The harness plugin's catalog projections and picker driver (`claudeRuntimeCatalog`, `codexRuntimeCatalog`,
   * `codexSwitchContext`, `fastModeFacts`, `new CodexModelPickerDriver`), injected because Ferrets cannot import them.
   */
  readonly catalogs: HarnessRuntimeCatalogs;
  /** The accounts this service may read, as a switch reads them (a published row satisfies it). */
  readonly accounts: { accounts(): Promise<readonly RuntimeSwitchAccount[]> };
  /** One held catalog per account, so opening the model sheet twice does not spawn two probes. */
  readonly catalog: CodexRuntimeCatalogCache;
  /** Serializes controls per session: two drives into one modal is the failure this prevents. */
  readonly serial: SerialExecutor;
  /** Current active runner handle, read under the lifecycle lock for a request pinned to one launch. */
  readonly currentHandle?: () => string | undefined;
  readonly sleeper: PickerSleeper;
  readonly clock: ClockPort;
  /** The CLI a quarantined session tells a human to type. Never this daemon's own name. */
  readonly clientName: string;
  /** Writes the model or level just picked to where a resume, a Restart and a move read it, so none of them brings the old one back. */
  readonly recordPick?: (pick: { readonly model?: string; readonly effort?: string }) => Promise<void>;
  /** Said when that write failed: the ferret runs on the pick, and its next restart may not. */
  readonly pickNotKept?: (error: unknown) => void;
}

/** A fingerprint no control carries: `inspect` then answers `conflict` for any held id, and `unclaimed` only for a free one. */
const USED_PROBE = '\u0000used';

export class SessionRuntimeControlService implements SessionRuntimeSubsystem, SessionRuntimeStartupHeldPort {
  constructor(private readonly ports: SessionRuntimeControlPorts) {}

  async models(reference: string): Promise<RuntimeModelCatalog> {
    return await this.#catalogFor(this.#require(reference));
  }

  async control(reference: string, request: RuntimeControlRequest, requestId: string): Promise<SessionView> {
    const id = this.#require(reference);
    const effect = this.#effect(id, request, requestId);
    // A settled retry need not wait behind a live picker drive. The held path repeats this check,
    // because only that second read can exclude two concurrent first attempts.
    const replay = await this.#replay(effect, requestId);
    if (replay !== undefined) return replay;
    return await this.ports.serial.run(
      id,
      async () => await this.#driveWhileHeld(effect, request, requestId, 'public'),
    );
  }

  /**
   * Whether this control could be applied, decided exactly as `control` decides it and answered without touching the pane or
   * spending an id: it throws what `control` would throw for the session's lifecycle and for a harness that cannot express
   * the request (in the harness's own words), and says nothing for one that can. It does not look at the pane, so a busy
   * pane passes: this is how a caller learns a change is worth QUEUEING.
   */
  async check(reference: string, request: RuntimeControlRequest): Promise<void> {
    const id = this.#require(reference);
    const current = await this.#view(id);
    const refused = documentRefusal(current, this.ports.clientName, 'public');
    if (refused !== undefined) throw refused;
    if (request.action === 'compact') return;
    const { plan } = await this.#plan(id, current, request);
    if (plan.kind === 'refused') throw new SessionRuntimeError('unsupported', plan.reason);
  }

  /** The daemon-private half; its lifecycle caller already owns this session's mutation fence. */
  async startupWhileHeld(reference: string, request: RuntimeControlRequest, requestId: string): Promise<void> {
    const id = this.#require(reference);
    await this.#driveWhileHeld(this.#effect(id, request, requestId), request, requestId, 'startup');
  }

  /**
   * Whether the effect ledger already holds this request id for the session, finished or not: the ledger's own lookup, which
   * writes nothing. An id it holds is spent, so a caller that wants single-use ids refuses it before it asks for anything.
   */
  async used(reference: string, requestId: string): Promise<boolean> {
    const id = this.#require(reference);
    const standing = await this.ports.effects.inspect(this.#key(id, requestId), USED_PROBE).catch((error: unknown) => {
      throw new SessionRuntimeError('failed', failureMessage(error));
    });
    return standing !== 'unclaimed';
  }

  /** Both refusals kept apart, because they are two different mistakes and two different statuses. */
  #require(reference: string): SessionId {
    const found = this.ports.repository.find(reference);
    if (found.kind === 'invalid')
      throw new SessionRuntimeError('invalid', `${JSON.stringify(reference)} is not a usable session id`);
    if (found.kind === 'missing') throw new SessionRuntimeError('not_found', `no session ${reference}`);
    return found.id;
  }

  async #view(id: SessionId): Promise<SessionView> {
    const current = await this.ports.repository.view(id).catch((error: unknown) => {
      throw new SessionRuntimeError('failed', failureMessage(error));
    });
    if (current === undefined)
      throw new SessionRuntimeError('failed', `session ${id} exists but its documents do not satisfy the protocol`);
    const refused = harnessRefusal(current);
    if (refused !== undefined) throw refused;
    return current;
  }

  /** The launch document, which is where the pane name and the account's own executable live. */
  async #launch(id: SessionId) {
    const launch = await this.ports.repository.launch(id);
    if (launch === undefined)
      throw new SessionRuntimeError('failed', `session ${id} has no readable launch record to address its pane with`);
    return launch;
  }

  /** The published account this session runs on, by the executable NAME its record carries. */
  async #accountFor(agent: string): Promise<RuntimeSwitchAccount> {
    const published = await this.ports.accounts.accounts().catch((error: unknown) => {
      throw new SessionRuntimeError('catalog_unavailable', failureMessage(error));
    });
    const account = findAccountByAgent(published, agent);
    if (account === undefined)
      throw new SessionRuntimeError(
        'catalog_unavailable',
        `no account is published under ${agent}, so this session's model choices cannot be read`,
      );
    return account;
  }

  async #catalogFor(id: SessionId): Promise<RuntimeModelCatalog> {
    const current = await this.#view(id);
    if (!runsCodex(current.config.harness)) {
      const account = await this.#accountFor(current.config.agent);
      const claude = this.ports.catalogs.claudeRuntimeCatalog(account);
      // AN EMPTY CLAUDE CATALOG IS A FAILURE, NOT AN ANSWER. `servableModels` empties for an account
      // the manifest declared down, and the browser's native-picker escape hatch is Codex-only — so a
      // `200` with no choices renders a blank sheet with no explanation, which is the plausible-empty
      // response this row exists to delete. An account that cannot serve a session cannot serve a
      // switch into one either, and it must say so.
      if (claude.choices.length === 0)
        throw new SessionRuntimeError(
          'catalog_unavailable',
          account.available
            ? `account ${account.agent} publishes no available model, so this session cannot be switched`
            : `account ${account.agent} is unavailable (${account.unavailableReason ?? 'no reason published'}), so this session cannot be switched`,
        );
      return claude;
    }
    const choices = await this.#advertised(id);
    // The catalog only describes what the app-server advertised; an account it cannot find adds nothing.
    const published = await this.ports.accounts.accounts().catch(() => []);
    return this.ports.catalogs.codexRuntimeCatalog(choices, findAccountByAgent(published, current.config.agent));
  }

  /** What this Codex session's own app-server lists right now, under the names its picker renders. */
  async #advertised(id: SessionId): Promise<readonly RuntimeModelChoice[]> {
    const launch = await this.#launch(id);
    return await this.ports.catalog.get(launch.agent, launch.cwd).catch((error: unknown) => {
      throw new SessionRuntimeError('catalog_unavailable', failureMessage(error));
    });
  }

  /** Types one native command, and refuses if the harness read it as a turn instead of a command. */
  async #inject(tmuxSession: string, command: string): Promise<void> {
    const outcome = await this.ports.injector.deliver(tmuxSession, command).catch((error: unknown) => {
      throw new SessionRuntimeError('failed', failureMessage(error));
    });
    if (outcome !== 'handled-local')
      throw new SessionRuntimeError(
        'failed',
        `the harness consumed ${command} as a model turn instead of a native runtime control`,
      );
  }

  /**
   * Types `/compact`, and answers from what the program SHOWS about the compaction rather than from the delivery's label.
   *
   * The delivery names a frame `turn-started` when it shows a status line, and a compaction draws one for as long as it
   * runs (Claude `Compacting conversation…`, Codex `Compacting`). Reading that as "the harness took /compact for a model
   * turn" reported a working compaction as failed, and the person pressed again and compacted twice. So:
   *
   *   - the program's own refusal on screen (too little to compact, failed, canceled) is a refusal, in plain words;
   *   - the program took the text (`handled-local`), or draws its compaction status line: done, success;
   *   - the text was typed and never proved, or it started something that is not a compaction we can see: NOT
   *     "failed" — nothing proves that — but the one sentence that says to look first, and the request id stays
   *     begun, so the same id can never type a second `/compact`;
   *   - a pane that is gone, and a typing the harness refused outright, still say so.
   */
  async #injectCompact(tmuxSession: string, before: string | undefined): Promise<void> {
    const outcome = await this.ports.injector.deliver(tmuxSession, HARNESS_COMPACT_COMMAND).catch((error: unknown) => {
      if (error instanceof CommandNotProvedError) throw new SessionRuntimeError('unsettled', COMPACT_UNSURE);
      throw new SessionRuntimeError('failed', failureMessage(error));
    });
    let looked = await this.#lookAtCompaction(tmuxSession, before);
    // A status line a moment away from being drawn is waited for, a little; a pane that took the text as a command needs none.
    for (let again = 0; outcome === 'turn-started' && again < COMPACT_LOOKS && isUnknownAndAlive(looked); again += 1) {
      await this.ports.sleeper.sleep(COMPACT_LOOK_MS);
      looked = await this.#lookAtCompaction(tmuxSession, before);
    }
    if (looked?.screen.kind === 'refused') throw new SessionRuntimeError('refused', looked.screen.reason);
    if (outcome === 'handled-local' || looked?.screen.kind === 'running') return;
    if (looked !== undefined && (!looked.pane.alive || looked.pane.dead))
      throw new SessionRuntimeError('failed', 'the harness exited right after /compact was typed');
    throw new SessionRuntimeError('unsettled', COMPACT_UNSURE);
  }

  /** One look at the pane after `/compact`; a look that cannot be taken proves nothing and is `undefined`. */
  async #lookAtCompaction(tmuxSession: string, before: string | undefined): Promise<CompactLook | undefined> {
    const pane = await this.ports.pane.state(tmuxSession).catch(() => undefined);
    return pane === undefined ? undefined : { pane, screen: readCompactScreen(pane.visible, before) };
  }

  /**
   * Types the plan's command, then lets the harness answer a question that command raised (Claude Code's "Switch model?", for
   * the model just asked for). That runs ONLY after Ferretry's own Submit went (the harness consumed the command, `handled-local`):
   * when typing failed or the command was read as a turn, no Submit of ours is proved, so a confirm on screen may be a
   * person's own `/model` and is theirs to answer. The typing failure is thrown as it came. A question the harness reports
   * as still waiting is thrown as a failure too: the command went, but the switch is not done.
   */
  async #injectThenSettle(tmuxSession: string, plan: Extract<RuntimeSwitchPlan, { kind: 'inject' }>): Promise<void> {
    await this.#inject(tmuxSession, plan.command);
    const left = await this.ports.harness.afterInject?.(plan).catch(() => undefined);
    // A question the harness raised and nobody answered: the pane sits on a modal, so the switch is NOT done.
    if (left !== undefined) throw new SessionRuntimeError('failed', left.awaiting);
  }

  /**
   * Drive the picker, and if that throws, close whatever it left open BEFORE anything else.
   *
   * The quarantine is written durably before the pane is stopped, so a stop that also fails still
   * leaves the input gates closed — a decision held only in memory is undone by the next restart,
   * which is exactly when nobody is watching.
   */
  async #drivePicker(
    id: SessionId,
    tmuxSession: string,
    plan: Extract<RuntimeSwitchPlan, { kind: 'drive_picker' }>,
  ): Promise<void> {
    const driver = this.ports.catalogs.pickerDriver(this.ports.picker(tmuxSession), this.ports.sleeper);
    try {
      await driver.drive(plan.target);
    } catch (failure) {
      const recovery = await this.ports.harness.recoverFromFailedDrive(tmuxSession, failure);
      if (recovery.kind === 'recovered') throw new SessionRuntimeError('failed', failureMessage(failure));
      await this.ports.repository.quarantine(id, {
        status: 'failed',
        health: 'crashed',
        promptReady: false,
        finishedAt: this.ports.clock.now(),
        reason: recovery.quarantine.reason,
        needsHuman: recovery.quarantine.needsHuman,
        needsHumanKind: recovery.quarantine.needsHumanKind,
      });
      await this.ports.repository.journal(id, 'session.codex_picker_quarantined', recovery.quarantine.evidence);
      const stopFailure = await this.ports.pane
        .stop(tmuxSession)
        .then(() => undefined)
        .catch((error: unknown) => error);
      throw new SessionRuntimeError('failed', this.ports.harness.report(recovery.quarantine, stopFailure));
    }
  }

  /**
   * What the harness would do for this switch, decided and not done: the request in the planner's vocabulary and the plan
   * the harness answers (refuse, type this, drive the picker, nothing to do). Touches no pane and spends no id.
   */
  async #plan(
    id: SessionId,
    current: SessionView,
    request: Exclude<RuntimeControlRequest, { action: 'compact' }>,
  ): Promise<{ readonly wanted: HarnessRuntimeSwitchRequest; readonly plan: RuntimeSwitchPlan }> {
    const wanted = switchRequest(current, request);
    const account = runsCodex(current.config.harness) ? undefined : await this.#accountFor(current.config.agent);
    // A fast request reads the catalog as the picker shows it (labels included), on either harness.
    const fastCatalog = needsFastFacts(wanted) ? await this.#catalogFor(id) : undefined;
    const plan = this.ports.harness.planSwitch(wanted, {
      wrapper: current.config.agent,
      ...(account === undefined
        ? {}
        : {
            allowedModels: servableModels(account).map(model => model.id),
            ...(account.modelCatalog?.customIds === true ? { acceptsCustomModels: true } : {}),
          }),
      ...(needsLiveCatalog(wanted)
        ? { catalog: this.ports.catalogs.codexSwitchContext(await this.#advertised(id)) }
        : {}),
      ...(fastCatalog === undefined ? {} : { fast: this.ports.catalogs.fastModeFacts(current, fastCatalog) }),
    });
    return { wanted, plan };
  }

  async #apply(
    id: SessionId,
    request: RuntimeControlRequest,
    admits: 'public' | 'startup',
    /** Called the instant before the harness is touched, so a retry can never repeat a keystroke. */
    spend: () => Promise<Extract<SessionEffectAdmission, 'perform' | 'settled'>>,
  ): Promise<{ readonly performed: boolean }> {
    const current = await this.#view(id);
    const refused = documentRefusal(current, this.ports.clientName, admits);
    if (refused !== undefined) throw refused;

    const launch = await this.#launch(id);
    const pane = await this.ports.pane.state(launch.tmuxSession);
    // A second press while one compaction runs never types a second `/compact`: it is told so, before the pane is
    // asked anything else (a compacting pane is not at an idle prompt, which would only say "wait").
    if (request.action === 'compact' && pane.alive && !pane.dead && readCompactScreen(pane.visible).kind === 'running')
      throw new SessionRuntimeError('busy', COMPACT_ALREADY_RUNNING);
    const unusable = paneRefusal(pane);
    if (unusable !== undefined) throw unusable;

    if (request.action === 'compact') {
      // Spent BEFORE the keystrokes. `/compact` is the least naturally idempotent arm in the union —
      // compacting twice discards context nobody asked to lose — and it is the arm whose bookkeeping
      // can still fail after the harness has already done the work.
      if ((await spend()) === 'settled') return { performed: false };
      await this.#injectCompact(launch.tmuxSession, pane.visible);
      await this.ports.repository.journal(id, 'control.session_command', {
        harness: current.config.harness,
        command: 'compact',
      });
      return { performed: true };
    }

    const { wanted, plan } = await this.#plan(id, current, request);
    if (plan.kind === 'refused') throw new SessionRuntimeError('unsupported', plan.reason);
    // Nothing to type, so nothing to spend: the session is already as asked.
    if (plan.kind === 'unchanged') return { performed: false };
    // Everything above this line is decision and refusal, and none of it has touched the pane. The id
    // is spent HERE, on the last line before the first keystroke — a refused plan leaves the id unspent
    // so the caller may fix the request and reuse it, and a driven pane can never be driven again.
    if ((await spend()) === 'settled') return { performed: false };
    if (plan.kind === 'inject') await this.#injectThenSettle(launch.tmuxSession, plan);
    else await this.#drivePicker(id, launch.tmuxSession, plan);

    await this.ports.repository.journal(id, 'control.runtime_model', {
      harness: current.config.harness,
      ...(wanted.model === undefined ? {} : { requestedModel: wanted.model }),
      ...(wanted.effort === undefined ? {} : { requestedEffort: wanted.effort }),
      ...(wanted.fast === undefined ? {} : { requestedFast: wanted.fast }),
      // A bare picker open is the one arm where the daemon made no choice, so it claims none.
      ...(plan.kind === 'inject' && !plan.claimsOutcome ? { picker: true } : {}),
    });
    const { model, effort } = wanted;
    if (model !== undefined || effort !== undefined)
      // The change IS made: a write that fails is said in the log and never answered as a change that did not happen.
      await this.ports
        .recordPick?.({ ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) })
        .catch((error: unknown) => this.ports.pickNotKept?.(error));
    return { performed: true };
  }

  #effect(
    id: SessionId,
    request: RuntimeControlRequest,
    requestId: string,
  ): { readonly id: SessionId; readonly key: SessionEffectKey; readonly fingerprint: string } {
    return {
      id,
      key: this.#key(id, requestId),
      fingerprint: runtimeRequestFingerprint(request),
    };
  }

  /** The ledger key of one request id: the one place the id becomes an effect id. */
  #key(id: SessionId, requestId: string): SessionEffectKey {
    return { sessionId: id, effectId: `runtime:${requestId}` };
  }

  async #replay(
    effect: { readonly id: SessionId; readonly key: SessionEffectKey; readonly fingerprint: string },
    requestId: string,
  ): Promise<SessionView | undefined> {
    const standing = await this.ports.effects.inspect(effect.key, effect.fingerprint).catch((error: unknown) => {
      throw new SessionRuntimeError('failed', failureMessage(error));
    });
    if (standing === 'unclaimed') return undefined;
    if (standing === 'settled') return await this.#view(effect.id);
    if (standing === 'conflict')
      throw new SessionRuntimeError(
        'conflict',
        `request id ${JSON.stringify(requestId)} was already spent on a different runtime control for this session`,
      );
    throw new SessionRuntimeError(
      'unsettled',
      `request id ${JSON.stringify(requestId)} already began a runtime control on this session and its outcome was not recorded; the pane may have been touched, so read the session rather than retrying`,
    );
  }

  /**
   * One control while the process-wide session mutation fence is already held.
   *
   * Public control reaches this through `serial.run`; startup reaches it from the lifecycle's
   * `beforeFirstTurn` callback. This method must never acquire the non-reentrant serial itself.
   */
  async #driveWhileHeld(
    effect: { readonly id: SessionId; readonly key: SessionEffectKey; readonly fingerprint: string },
    request: RuntimeControlRequest,
    requestId: string,
    admits: 'public' | 'startup',
  ): Promise<SessionView> {
    if (request.expectedHandle !== undefined && this.ports.currentHandle?.() !== request.expectedHandle)
      throw new SessionRuntimeError('refused', 'the ferret stopped before this change was applied');
    const queued = await this.#replay(effect, requestId);
    if (queued !== undefined) return queued;
    const outcome = await this.#apply(effect.id, request, admits, async () => {
      const admission = await this.ports.effects
        .begin(effect.key, effect.fingerprint, this.ports.clock.now())
        .catch(error => {
          throw new SessionRuntimeError('failed', failureMessage(error));
        });
      if (admission === 'conflict')
        throw new SessionRuntimeError(
          'conflict',
          `request id ${JSON.stringify(requestId)} was already spent on a different runtime control for this session`,
        );
      if (admission === 'unsettled')
        throw new SessionRuntimeError(
          'unsettled',
          `request id ${JSON.stringify(requestId)} already began a runtime control on this session and its outcome was not recorded; the pane may have been touched, so read the session rather than retrying`,
        );
      return admission;
    });
    // Settle after the pane effect and journal, but before the response projection. A failed final
    // read can then replay from the durable fact without repeating any keystroke.
    if (outcome.performed)
      await this.ports.effects.settle(effect.key, effect.fingerprint, this.ports.clock.now()).catch(error => {
        throw new SessionRuntimeError('failed', failureMessage(error));
      });
    return await this.#view(effect.id);
  }
}
