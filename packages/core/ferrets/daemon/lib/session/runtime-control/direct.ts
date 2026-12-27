/**
 * Changing the model and effort of a RUNNING ferret that is not driven through a pane (an agent on the ACP runner), and the same
 * change for a harness that has no way to take it live: the ferret is then restarted with the new model, on the same conversation.
 *
 * It is a service of its own and not a branch of the pane service, because that one is built around a pane (an idle prompt, typed
 * commands, a picker) and refuses every harness but Claude and Codex by name. What it shares with it is what must be the same:
 * the lifecycle window (`documentRefusal`), the durable request ledger (one request id, one change), the per-ferret serial queue
 * and the refusal vocabulary; ferret-settings waits on its `busy` exactly as it waits on the pane's.
 *
 * ORDER, which is the whole of the safety:
 *   1. the request is judged against what THIS ferret's own runtime serves (`served`, never anything the request carries);
 *   2. a busy ferret is refused as `busy` BEFORE the id is spent, so the same id can be asked again;
 *   3. the id is spent on the last line before the agent is told, and the ledger settles once the outcome is known;
 *   4. what counts is what the agent CONFIRMS. A value it does not report is not claimed: the change is then made by a restart,
 *      which does not depend on the agent's word. A value it reports that is not the one asked for is recorded as reported and
 *      said plainly as "not taken".
 */
import type { FerretId } from '../../../../contract/index.ts';
import type {
  DirectSwitchRequest,
  HarnessDirectSwitch,
  RuntimeControlRequest,
  RuntimeModelCatalog,
  RuntimeModelChoice,
} from '../../../../contract/index.ts';
import type { FerretView } from '../../../../contract/index.ts';
import type { ClockPort, SerialExecutor } from '../../ports.ts';
import type { SessionId } from '../../session-id.ts';
import type { SessionEffectKey, SessionEffectLedger } from '../effects/types.ts';
import { failureMessage } from '../peers/harness.ts';
import { runtimeRequestFingerprint } from './ledger.ts';
import { documentRefusal } from './policy.ts';
import { SessionRuntimeError } from './types.ts';

/** What a change is, once it has been judged: the model and effort to run, each only when it changes something. */
export interface DirectChange {
  readonly model?: string;
  readonly effort?: string;
}

export interface DirectRuntimeControlPorts {
  readonly ferret: FerretId;
  readonly id: SessionId;
  /** The harness's own way of telling its live agent; absent: this harness has none, and every change is a restart. */
  readonly harness: HarnessDirectSwitch | undefined;
  /** What the runtime THIS ferret was started on serves (read from its own record by the host), or nothing when it cannot say. */
  readonly served: () => Promise<RuntimeModelCatalog | undefined>;
  readonly view: () => Promise<FerretView | undefined>;
  readonly effects: SessionEffectLedger;
  readonly serial: SerialExecutor;
  readonly clock: ClockPort;
  readonly clientName: string;
  readonly journal: (event: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
  /** Writes what the ferret now runs where a resume, a Restart, a daemon restart, the list and Usage read it. */
  readonly record: (change: DirectChange) => Promise<void>;
  /** Restarts the ferret with the change on its own runtime and conversation. Refuses with the gate's sentence, nothing changed. */
  readonly restart: (change: DirectChange, requestId: string) => Promise<void>;
  /** The pane handle the request was admitted on, when it pins one (a queued settings step). */
  readonly currentHandle?: () => string | undefined;
}

/**
 * What the ferret runs now: what its AGENT last said it runs, else what was recorded (the model and level it was started or last
 * changed to). An observation read from a transcript is never used here: an agent on this control writes none, and a stale one
 * would make a change to B and straight back to A read as "already A" while the agent still ran B.
 */
function recordedModel(view: FerretView): string | undefined {
  return view.config.model;
}

function recordedEffort(view: FerretView): string | undefined {
  return view.config.launchReasoningEffort;
}

const choiceOf = (catalog: RuntimeModelCatalog, model: string): RuntimeModelChoice | undefined =>
  catalog.choices.find(choice => choice.value === model);

export class DirectRuntimeControlService {
  constructor(private readonly ports: DirectRuntimeControlPorts) {}

  /** The list a person may choose from: what this ferret's own runtime serves, the same list New ferret shows. */
  async models(): Promise<RuntimeModelCatalog> {
    const served = await this.ports.served().catch((error: unknown) => {
      throw new SessionRuntimeError('catalog_unavailable', failureMessage(error));
    });
    if (served === undefined || served.choices.length === 0)
      throw new SessionRuntimeError(
        'catalog_unavailable',
        "this ferret's runtime does not list any model, so its model cannot be changed from here",
      );
    return served;
  }

  /** Whether `control` would take the request, decided without touching the agent or spending an id. A busy ferret passes. */
  async check(request: RuntimeControlRequest): Promise<void> {
    this.#offered(request);
    await this.models();
    const view = await this.#view();
    const refused = documentRefusal(view, this.ports.clientName, 'public');
    if (refused !== undefined) throw refused;
    await this.#judge(view, request);
  }

  /** Whether the ledger already holds this request id, finished or not. */
  async used(requestId: string): Promise<boolean> {
    // A runtime that lists no model is said before the ledger is read: nothing here can then be changed.
    await this.models();
    const standing = await this.ports.effects.inspect(this.#key(requestId), '\u0000used').catch((error: unknown) => {
      throw new SessionRuntimeError('failed', failureMessage(error));
    });
    return standing !== 'unclaimed';
  }

  async control(request: RuntimeControlRequest, requestId: string): Promise<FerretView> {
    // What this control does not offer, and a runtime that lists nothing, are said before anything about the ferret is read.
    this.#offered(request);
    await this.models();
    const fingerprint = runtimeRequestFingerprint(request);
    const replay = await this.#replay(fingerprint, requestId, request);
    if (replay !== undefined) return replay;
    const decided = await this.ports.serial.run(this.ports.id, async () => await this.#live(request, requestId));
    if (decided.kind === 'done') return await this.#view();
    // Not live: the ferret is relaunched with the model. Outside the serial queue, which the relaunch takes itself.
    await this.ports.restart(decided.change, requestId).catch((error: unknown) => {
      if (error instanceof SessionRuntimeError) throw error;
      throw new SessionRuntimeError('refused', failureMessage(error));
    });
    // The restarted agent's own word comes last. Only the model it ran BEFORE the change means the change was not taken; any other
    // word (asked for "auto", it says which one it picked) is the change taken, and the journal keeps what it said.
    const said = this.ports.harness?.reported?.(this.ports.ferret)?.model;
    const asked = decided.change.model;
    await this.ports.journal('control.runtime_model', {
      via: 'restart',
      ...(asked === undefined ? {} : { requestedModel: asked }),
      ...(decided.change.effort === undefined ? {} : { requestedEffort: decided.change.effort }),
      ...(said === undefined ? {} : { confirmedModel: said }),
    });
    if (asked !== undefined && said !== undefined && said !== asked && said === decided.before) {
      await this.ports.record({ model: said });
      throw new SessionRuntimeError('failed', `The agent kept running ${said}; it did not take ${asked}.`);
    }
    return await this.#view();
  }

  /** The live half, under the ferret's serial queue: judge, check idleness, spend the id, tell the agent. */
  async #live(
    request: RuntimeControlRequest,
    requestId: string,
  ): Promise<
    { readonly kind: 'done' } | { readonly kind: 'restart'; readonly change: DirectChange; readonly before?: string }
  > {
    const { ports } = this;
    const fingerprint = runtimeRequestFingerprint(request);
    if (request.expectedHandle !== undefined && ports.currentHandle?.() !== request.expectedHandle)
      throw new SessionRuntimeError('refused', 'the ferret stopped before this change was applied');
    // A second first attempt waiting behind the first finds the id settled here.
    const again = await this.#replay(fingerprint, requestId, request);
    if (again !== undefined) return { kind: 'done' };
    const view = await this.#view();
    const refused = documentRefusal(view, ports.clientName, 'public');
    if (refused !== undefined) throw refused;
    const change = await this.#judge(view, request);
    if (change === undefined) return { kind: 'done' };
    const harness = ports.harness;
    const idle = harness === undefined ? 'gone' : await harness.idle(ports.ferret).catch(() => 'gone' as const);
    if (idle === 'busy')
      throw new SessionRuntimeError(
        'busy',
        'The agent is in the middle of a turn. Try again when this turn has ended.',
      );
    // THE LIVE AGENT cannot be told (no way, or it is not running as an ACP agent): not live, so a restart.
    // The model the ferret ran before this change: the only one an agent can "keep".
    const before = this.#running(view);
    if (harness === undefined || idle === 'gone')
      return await this.#restartInstead(requestId, fingerprint, change, before);
    const admission = await ports.effects.begin(this.#key(requestId), fingerprint, ports.clock.now()).catch(error => {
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
        `request id ${JSON.stringify(requestId)} already began a runtime control on this session and its outcome was not recorded; read the session rather than retrying`,
      );
    if (admission === 'settled') return { kind: 'done' };
    const outcome = await harness
      .apply(ports.ferret, change satisfies DirectSwitchRequest)
      .catch(() => ({ kind: 'restart' }) as const);
    if (outcome.kind === 'busy') {
      // A turn began between the look and the call: nothing was sent, but the id is spent, so the caller asks again with a new one.
      await this.#settle(requestId, fingerprint);
      throw new SessionRuntimeError(
        'failed',
        'a turn began while the change was on its way; nothing was changed. Try again.',
      );
    }
    if (outcome.kind === 'restart') return await this.#restartInstead(requestId, fingerprint, change, before, true);
    const reported = outcome.confirmed;
    const taken = {
      ...(reported.model === undefined ? {} : { model: reported.model }),
      ...(reported.effort === undefined ? {} : { effort: reported.effort }),
    };
    // What the agent confirmed is recorded BEFORE anything else is tried (a model taken and a level refused: if the restart that
    // follows is then refused, the agent runs B and the record says B).
    // The model written down is the one asked for, unless the agent says it kept the one it ran before: a word it makes up (the model
    // it picked for "auto") is never a start option, an odd one there would stop the next start.
    const kept = taken.model !== undefined && taken.model === before && taken.model !== change.model;
    const writable = {
      ...(taken.model === undefined ? {} : { model: kept ? taken.model : (change.model ?? taken.model) }),
      ...(taken.effort === undefined ? {} : { effort: taken.effort }),
    };
    if (Object.keys(writable).length > 0) await ports.record(writable);
    // An option asked for and not reported is not claimed: the restart makes the change without needing the agent's word.
    if (
      (change.model !== undefined && reported.model === undefined) ||
      (change.effort !== undefined && reported.effort === undefined)
    )
      return await this.#restartInstead(requestId, fingerprint, change, before, true);
    await ports.journal('control.runtime_model', {
      via: 'live',
      ...(change.model === undefined ? {} : { requestedModel: change.model }),
      ...(change.effort === undefined ? {} : { requestedEffort: change.effort }),
      ...(taken.model === undefined ? {} : { confirmedModel: taken.model }),
      ...(taken.effort === undefined ? {} : { confirmedEffort: taken.effort }),
    });
    await this.#settle(requestId, fingerprint);
    // The agent kept the one it ran before: the person is told it was not taken. Another word is the change taken.
    if (change.model !== undefined && kept)
      throw new SessionRuntimeError(
        'failed',
        `The agent kept running ${taken.model}; it did not take ${change.model}.`,
      );
    if (change.effort !== undefined && taken.effort !== undefined && taken.effort !== change.effort)
      throw new SessionRuntimeError(
        'failed',
        `The agent kept its thinking level at ${taken.effort}; it did not take ${change.effort}.`,
      );
    return { kind: 'done' };
  }

  /** The id's live attempt is over (nothing was or could be told); the restart is the change. */
  async #restartInstead(
    requestId: string,
    fingerprint: string,
    change: DirectChange,
    before: string | undefined,
    spent = false,
  ): Promise<{ readonly kind: 'restart'; readonly change: DirectChange; readonly before?: string }> {
    if (spent) await this.#settle(requestId, fingerprint);
    return { kind: 'restart', change, ...(before === undefined ? {} : { before }) };
  }

  async #settle(requestId: string, fingerprint: string): Promise<void> {
    await this.ports.effects.settle(this.#key(requestId), fingerprint, this.ports.clock.now()).catch(error => {
      throw new SessionRuntimeError('failed', failureMessage(error));
    });
  }

  /**
   * The request against what this ferret's own runtime serves. Answers the change that would be made, or `undefined` when the
   * ferret already runs exactly that. Refuses what the runtime does not serve, a level the model does not take, and what this
   * control does not offer (speed, compacting, opening a picker the agent does not have).
   */
  /** What this control offers: a model and a thinking level, chosen from the list. */
  #offered(request: RuntimeControlRequest): void {
    if (request.action === 'fast' || request.action === 'compact')
      throw new SessionRuntimeError(
        'unsupported',
        'this agent has no speed or compact control; only its model and thinking level',
      );
    if (request.action === 'model' && request.model === undefined)
      throw new SessionRuntimeError('unsupported', 'this agent has no picker of its own: choose a model from the list');
  }

  async #judge(view: FerretView, request: RuntimeControlRequest): Promise<DirectChange | undefined> {
    this.#offered(request);
    const served = await this.models();
    const model = request.action === 'model' ? request.model : undefined;
    const effort = request.action === 'model' || request.action === 'effort' ? request.effort : undefined;
    const customIds = served.catalog?.customIds === true;
    if (model !== undefined && choiceOf(served, model) === undefined && !customIds)
      throw new SessionRuntimeError(
        'unsupported',
        `this ferret's runtime does not serve ${model}. It serves: ${served.choices.map(choice => choice.value).join(', ')}`,
      );
    if (effort !== undefined) {
      const target = choiceOf(served, model ?? this.#running(view) ?? '');
      const levels = target?.reasoningEfforts.map(level => level.value);
      if (levels !== undefined && !levels.includes(effort))
        throw new SessionRuntimeError(
          'unsupported',
          levels.length === 0
            ? `${target?.label ?? 'this model'} takes no thinking level`
            : `${target?.label ?? 'this model'} takes these thinking levels: ${levels.join(', ')}`,
        );
    }
    const sameModel = model === undefined || model === this.#running(view);
    const sameEffort = effort === undefined || effort === recordedEffort(view);
    if (sameModel && sameEffort) return undefined;
    // Only what differs: a model the ferret already runs is not told again (that would reset an agent's own level for it).
    return { ...(sameModel ? {} : { model }), ...(sameEffort ? {} : { effort }) };
  }

  /** The model the ferret runs: what the agent reports, else the record. */
  #running(view: FerretView): string | undefined {
    return this.ports.harness?.reported?.(this.ports.ferret)?.model ?? recordedModel(view);
  }

  async #view(): Promise<FerretView> {
    const view = await this.ports.view().catch((error: unknown) => {
      throw new SessionRuntimeError('failed', failureMessage(error));
    });
    if (view === undefined)
      throw new SessionRuntimeError(
        'failed',
        `session ${this.ports.id} exists but its documents do not satisfy the protocol`,
      );
    return view;
  }

  #key(requestId: string): SessionEffectKey {
    return { sessionId: this.ports.id, effectId: `runtime:${requestId}` };
  }

  /** A settled id answers with the session as it is; a conflict or an unsettled one is refused in the pane service's words. */
  async #replay(
    fingerprint: string,
    requestId: string,
    request: RuntimeControlRequest,
  ): Promise<FerretView | undefined> {
    const standing = await this.ports.effects.inspect(this.#key(requestId), fingerprint).catch((error: unknown) => {
      throw new SessionRuntimeError('failed', failureMessage(error));
    });
    if (standing === 'unclaimed') return undefined;
    if (standing === 'conflict')
      throw new SessionRuntimeError(
        'conflict',
        `request id ${JSON.stringify(requestId)} was already spent on a different runtime control for this session`,
      );
    if (standing === 'unsettled')
      throw new SessionRuntimeError(
        'unsettled',
        `request id ${JSON.stringify(requestId)} already began a runtime control on this session and its outcome was not recorded; read the session rather than retrying`,
      );
    const view = await this.#view();
    // A settled id whose change never reached the ferret (a restart the gate refused) must not read as done.
    if (
      (request.action === 'model' && request.model !== undefined && this.#running(view) !== request.model) ||
      ((request.action === 'model' || request.action === 'effort') &&
        request.effort !== undefined &&
        recordedEffort(view) !== request.effort)
    )
      throw new SessionRuntimeError(
        'refused',
        'this request was already tried and the change was not made; choose it again',
      );
    return view;
  }
}
