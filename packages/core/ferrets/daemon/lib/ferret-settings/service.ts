/**
 * A ferret changing its own settings: the model, the effort and fast mode it runs on.
 *
 * THIS SERVICE ADDS ONE THING TO THE RUNTIME CONTROL: what to do when the ferret asking is in the middle of a turn. The
 * runtime control types `/model` into the ferret's pane and so refuses a busy one (`busy`) — right for a person at a
 * screen, wrong for a ferret that asks FROM INSIDE its own turn, whose pane is busy by definition. A request is therefore
 * written down FIRST and then applied if the pane will take it; what the pane would not take stays waiting and is applied
 * when that turn ends (`turnEnded`, driven by the ferret's `working → idle` change). Write first, apply second: a turn that
 * ends at any moment in between finds the request waiting, and an apply that finds the pane busy looks once more after
 * putting the rest back, so no end of a turn is ever missed.
 *
 * ONE CHANGE AT A TIME. A ferret has at most one settings request, from the moment it is accepted until it is DONE: every
 * step applied, a step failed, it was refused while being admitted, it only held fast mode on, or the ferret stopped. While
 * one is being admitted, waiting or being applied a new one for that ferret is refused at once. Requests are never folded, merged or replaced: every blocker in eight rounds of review came from joining a
 * request to one already waiting. The request applies whole and in its own order (model, then effort, then fast mode); a step
 * that fails fails the rest of THAT request with the step's reason.
 *
 * ONE LIFE, ONE RELEASER. A request has an explicit phase (`admitting` → `applying` | `queued` → `done`), never inferred from
 * what is left to type: the slot is deleted only by the one path that makes a request `done`. An idle event meets a request
 * that is still `admitting` and does nothing; a drain that puts steps back leaves it `queued` and keeps the slot; the caller
 * releases only a request it never got past admission with.
 *
 * ONE ID PER REQUEST. A request id is checked once, against the runtime effect ledger's own lookup, before anything is held,
 * noticed, checked or written: an id the ledger holds is spent and is refused, so a finished id can neither replay an old
 * effect nor conflict with a new one. This service keeps no record of spent ids of its own.
 *
 * NO NEW AUTHORITY. Who may change whose ferret is the runtime control's own rule (a ferret reaches itself and its
 * helpers, never its lead; a person reaches any). It is asked when the change is made (`check`) and asked again when each
 * step is applied, as the caller that asked, so a ferret that lost its reach in between applies nothing.
 *
 * SPEND IS THE OWNER'S. A ferret may turn fast mode OFF; turning it ON spends more, and the harness keeps it in the login's
 * own settings for every ferret that starts on that login after it. The harness has no session-local fast switch, so a
 * ferret's ask is HELD: nothing is typed, the owner is told, and the owner's own `fy ferret fast on` is the confirmation.
 *
 * REFUSALS ARE THE HARNESS'S OWN WORDS. A change the harness cannot express (a model it does not list, a level the model
 * does not take, a fast mode it does not have) is refused before it is written down, with the catalog's reason, so a waiting
 * request is one that can be applied. An effort that follows a model change is judged against the model it is for.
 */
import { type FerretId, RuntimeControlError, type RuntimeControlRequest } from '../../../contract/index.ts';
import type { FerretSettingsChange, FerretSettingsReceipt } from '../../../contract/ferret-settings.ts';
import {
  bundleRefusal,
  changeOf,
  controlsOf,
  dependsOnModel,
  heldSpend,
  type PlannedControl,
  requestMark,
  wordsOf,
} from './plan.ts';

/** How often a turn end finds the pane not yet at its prompt and waits for it, and how long between looks. */
export const TURN_END_ATTEMPTS = 5;
export const TURN_END_RETRY_MS = 1_000;
/** How long after a model switch the pane is given to put up a confirmation before it is looked at. */
export const CONFIRM_LOOK_MS = 500;

export interface FerretSettingsPorts {
  /** The ferret an id or a name addresses, or none. */
  readonly resolve: (reference: string) => Promise<FerretId | undefined>;
  /** Applies one control as `caller` (a ferret, or nobody for a person). Refuses with a {@link RuntimeControlError}. */
  readonly control: (
    caller: FerretId | undefined,
    target: FerretId,
    request: RuntimeControlRequest,
    requestId: string,
  ) => Promise<unknown>;
  /** The same decision as `control`, without touching the pane: refuses what the harness cannot express. */
  readonly check: (caller: FerretId | undefined, target: FerretId, request: RuntimeControlRequest) => Promise<void>;
  /**
   * Whether the runtime effect ledger already holds this control id for the ferret, finished or not. It is the ledger's own
   * lookup (never a second record kept here); the service asks it once per request, with the request's first control id.
   */
  readonly used: (caller: FerretId | undefined, ferret: FerretId, controlId: string) => Promise<boolean>;
  /** Whether the harness takes a model and its effort in one drive (Codex) rather than one control each (Claude). */
  readonly combinesEffort: (ferret: FerretId) => Promise<boolean>;
  /** Whether the ferret's pane is waiting at Claude's "Switch model?" confirmation: a person's to answer until PR 4014. */
  readonly modelConfirmOpen: (caller: FerretId | undefined, ferret: FerretId) => Promise<boolean>;
  /** Tells the owner a ferret's ask was held (an agenda notice). Throws when it could not. */
  readonly hold: (ferret: FerretId, caller: FerretId | undefined, what: { readonly fast: true }) => Promise<void>;
  readonly journal: (ferret: FerretId, event: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
  readonly newRequestId: () => string;
  readonly sleep: (ms: number) => Promise<void>;
  readonly warn: (
    message: string,
    fields: Readonly<Record<string, string | number | boolean | null | undefined>>,
  ) => void;
  /** The binary's name, for the command the owner is told to run. */
  readonly clientName: string;
}

const who = (caller: FerretId | undefined): string => caller ?? 'a person';

/** The words a refusal carries, for the journal. */
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : 'it could not be applied');

/** What became of a request, as its caller hears it: all applied, some steps still waiting for the pane, or failed (as thrown). */
type Outcome = 'applied' | { readonly queued: readonly PlannedControl[] } | { readonly failed: unknown };

const isFailed = (outcome: Outcome): outcome is { readonly failed: unknown } =>
  typeof outcome === 'object' && 'failed' in outcome;
const isQueued = (outcome: Outcome | 'held'): outcome is { readonly queued: readonly PlannedControl[] } =>
  typeof outcome === 'object' && 'queued' in outcome;

/**
 * Where a request is: being admitted (id, validation, hold: nothing can be drained yet), applying (a drain holds its steps),
 * queued (steps put back for the end of the turn) or done (the slot is gone).
 */
type Phase = 'admitting' | 'applying' | 'queued' | 'done';

/** The one settings request a ferret has: where it is, what is left of it, and the call (if any) still waiting to hear what became of it. */
interface Request {
  readonly caller: FerretId | undefined;
  phase: Phase;
  /** The steps not typed yet, in order. Empty while a drain holds them, and once the request is over. */
  remaining: readonly PlannedControl[];
  waiter: ((outcome: Outcome) => void) | undefined;
  /** The ferret stopped: nothing of this request is put back. */
  stopped: boolean;
}

const STOPPED = 'the ferret stopped before this change was applied';
const ALREADY_WAITING = 'a settings change is already waiting for this ferret; try again when it is applied';

const CONFIRM_WAITING =
  'the model switch is waiting at Claude’s “Switch model?” confirmation and nothing on this machine answers it yet (the startup-screens handler of PR 4014 is not here): press Enter in the ferret’s pane or switch the model from the app; nothing else was typed into it';

export class FerretSettingsService {
  /** The one request each ferret has, from the moment it is accepted until it is over. */
  readonly #requests = new Map<FerretId, Request>();
  /**
   * The end of each ferret's line of drains. ONE DRAIN PER FERRET AT A TIME: a drain takes the request's steps off, so two at
   * once would let a step run after the one it depends on failed in the other. A second drain waits here and then reads the
   * request afresh.
   */
  readonly #lines = new Map<FerretId, Promise<void>>();

  constructor(private readonly ports: FerretSettingsPorts) {}

  /**
   * One change, as `caller` (a ferret; nobody for a person), to `target`. Applied now when the pane is at its prompt, kept
   * for the end of the turn when it is not, held for the owner when it is a ferret turning fast mode on. Refused at once
   * when the ferret already has a request, or when the request id (single-use per ferret) is one the ledger holds.
   */
  async change(
    caller: FerretId | undefined,
    target: string,
    change: FerretSettingsChange,
    requestId?: string,
  ): Promise<FerretSettingsReceipt> {
    const ferret = await this.ports.resolve(target);
    if (ferret === undefined) throw new RuntimeControlError('not_found', `no ferret ${target}`);
    // The ferret's one request is taken in the same tick it is looked for, so two calls cannot both pass.
    if (this.#requests.has(ferret)) throw new RuntimeControlError('refused', ALREADY_WAITING);
    const request: Request = { caller, phase: 'admitting', remaining: [], waiter: undefined, stopped: false };
    this.#requests.set(ferret, request);
    try {
      return await this.#change(target, ferret, request, change, requestId ?? this.ports.newRequestId());
    } finally {
      // Only a request that never got past admission (a refusal or a throw) is the caller's to release.
      if (request.phase === 'admitting') this.#done(ferret, request);
    }
  }

  async #change(
    target: string,
    ferret: FerretId,
    request: Request,
    change: FerretSettingsChange,
    requestId: string,
  ): Promise<FerretSettingsReceipt> {
    const { caller } = request;
    const bundle = bundleRefusal(change);
    if (bundle !== undefined) throw new RuntimeControlError('invalid', bundle);
    // The id is the request's, so it is judged once and before ANY side effect: a request that types nothing (fast mode on,
    // held) is judged the same as one that types something.
    if (await this.ports.used(caller, ferret, requestMark(requestId)))
      throw new RuntimeControlError('invalid', `request id ${requestId} was already used; use a new id`);
    const { change: rest, held } = heldSpend(change, caller);
    const controls = controlsOf(rest, requestId, { combine: await this.ports.combinesEffort(ferret), caller });
    await this.#validate(caller, ferret, controls, held === undefined ? undefined : { action: 'fast', fast: true });

    const told = held === undefined ? true : await this.#hold(ferret, caller);
    if (controls.length === 0) this.#done(ferret, request);
    const result = controls.length === 0 ? 'held' : await this.#apply(ferret, request, controls);
    if (result !== 'held' && isFailed(result)) throw result.failed;
    const waiting = isQueued(result) ? result.queued : [];
    const done = waiting.length === 0 ? changeOf(controls) : changeOf(waiting);
    const outcome = result === 'held' ? 'held' : waiting.length === 0 ? 'applied' : 'queued';
    const clause = held === undefined ? '' : heldClause(target, this.ports.clientName, told);
    const summary =
      outcome === 'held'
        ? `Nothing changed for ${target}: ${clause}`
        : `${outcome === 'applied' ? 'Applied to' : 'Queued for'} ${target}: ${wordsOf(done)}.${
            outcome === 'queued' ? ' It applies after this turn.' : ''
          }${held === undefined ? '' : ` Also, ${clause}`}`;
    await this.#requested(ferret, caller, outcome, done, held);
    return { ferret, outcome, change: done, ...(held === undefined ? {} : { held }), summary };
  }

  /**
   * The ferret's turn ended: apply what was asked for during it. Each look takes the request's steps off FIRST, so a second
   * signal for the same turn (the turn watch can say it twice) finds nothing and types nothing: one change, one receipt. A
   * pane not yet at its prompt is looked at again a few times, then what is left stays for the next turn end.
   */
  async turnEnded(ferret: FerretId): Promise<void> {
    for (let attempt = 0; attempt < TURN_END_ATTEMPTS; attempt += 1) {
      const request = this.#requests.get(ferret);
      if (request === undefined || (await this.#drainOnce(ferret, request, true)) === 0) return;
      if (attempt < TURN_END_ATTEMPTS - 1) await this.ports.sleep(TURN_END_RETRY_MS);
    }
  }

  /**
   * The ferret stopped or is gone: what waited for it waits for nothing, and the call still waiting is told so. A request
   * whose call already had its "queued" receipt has no one to tell, so the history records that it never applied, and why.
   */
  async dropped(ferret: FerretId): Promise<void> {
    const request = this.#requests.get(ferret);
    if (request === undefined) return;
    this.#done(ferret, request);
    request.stopped = true;
    const gone = request.remaining;
    request.remaining = [];
    if (gone.length > 0) await this.#abandon(ferret, request, gone);
  }

  /**
   * A ferret's state changed (`ferret.changed`): `idle` is a turn that ended, `stopped` is a request that goes with the
   * ferret. Any `idle`, not only `working → idle`: the turn watch can miss a turn that began, and a ferret with nothing
   * waiting makes this a no-op.
   */
  async observed(change: { readonly ferret: FerretId; readonly state: string }): Promise<void> {
    if (change.state === 'stopped') await this.dropped(change.ferret);
    else if (change.state === 'idle') await this.turnEnded(change.ferret);
  }

  /**
   * Proves each step worth keeping (the caller may touch the ferret; the harness can express it). An effort behind a model
   * change is not read against the model in force: it is for the model it is switched to, and reach is asked through the
   * model step.
   */
  async #validate(
    caller: FerretId | undefined,
    ferret: FerretId,
    controls: readonly PlannedControl[],
    heldFast: RuntimeControlRequest | undefined,
  ): Promise<void> {
    const asksModel = controls.some(control => control.request.action === 'model');
    for (const control of controls)
      if (!asksModel || !dependsOnModel(control)) await this.ports.check(caller, ferret, control.request);
    if (heldFast !== undefined) await this.ports.check(caller, ferret, heldFast);
  }

  async #hold(ferret: FerretId, caller: FerretId | undefined): Promise<boolean> {
    try {
      await this.ports.hold(ferret, caller, { fast: true });
      return true;
    } catch (error) {
      this.ports.warn('the owner could not be told that fast mode was asked for', { ferret, reason: reasonOf(error) });
      return false;
    }
  }

  /** One row in the target's own history per request: the tool's audit row carries no target of its own. */
  async #requested(
    ferret: FerretId,
    caller: FerretId | undefined,
    outcome: FerretSettingsReceipt['outcome'],
    change: FerretSettingsReceipt['change'],
    held: FerretSettingsReceipt['held'],
  ): Promise<void> {
    await this.ports
      .journal(ferret, 'control.settings_requested', {
        by: who(caller),
        outcome,
        change,
        ...(held === undefined ? {} : { held }),
      })
      .catch((error: unknown) =>
        this.ports.warn('a ferret settings request could not be journalled', { ferret, reason: reasonOf(error) }),
      );
  }

  /**
   * Writes the steps down (FIRST: a turn that ends from here on finds them) and applies what the pane will take, then
   * answers what became of the request: all applied, the steps still waiting for the pane, or the failure. A request a
   * concurrent drain took gets its outcome from THAT drain.
   */
  async #apply(ferret: FerretId, request: Request, controls: readonly PlannedControl[]): Promise<Outcome> {
    // A stop that came during admission already ended the request: nothing is written down for a ferret that is gone.
    if (request.stopped) return { failed: new RuntimeControlError('failed', STOPPED) };
    const heard = new Promise<Outcome>(resolve => {
      request.waiter = resolve;
    });
    request.phase = 'applying';
    request.remaining = controls;
    for (let round = 0; round < 2; round += 1) if ((await this.#drainOnce(ferret, request, false)) === 0) break;
    // What is still waiting for the pane is queued; what a concurrent drain holds is settled by that drain.
    if (this.#isQueued(request)) this.#settle(request, { queued: request.remaining });
    return await heard;
  }

  /** Whether a drain put the steps back (read afresh: the phase moves while the awaits above run). */
  #isQueued(request: Request): boolean {
    return request.phase === 'queued';
  }

  /** The ONE release: the request is done and the ferret may take a new one (never another request's slot). */
  #done(ferret: FerretId, request: Request): void {
    request.phase = 'done';
    if (this.#requests.get(ferret) === request) this.#requests.delete(ferret);
  }

  /** Tells the call waiting for the request what became of it; false when nobody waits (it is the journal's, then). */
  #settle(request: Request, outcome: Outcome): boolean {
    const resolve = request.waiter;
    if (resolve === undefined) return false;
    request.waiter = undefined;
    resolve(outcome);
    return true;
  }

  /** Steps that will never apply because the ferret stopped: whoever waits is told; else the history says why. */
  async #abandon(ferret: FerretId, request: Request, controls: readonly PlannedControl[]): Promise<void> {
    if (this.#settle(request, { failed: new RuntimeControlError('failed', STOPPED) })) return;
    await this.#write(ferret, 'control.settings_discarded', {
      queued: true,
      change: changeOf(controls),
      by: who(request.caller),
      reason: STOPPED,
    });
  }

  /**
   * Takes the request's steps and applies them in order until the pane says it is busy or a step fails. What is left because
   * the pane was busy goes back BEFORE anything is awaited again, so nothing that touches the history can lose it. A step
   * behind a failed one is not typed (it may depend on it): the request fails with the failed step's reason. Answers how many
   * steps were put back.
   */
  async #drainOnce(ferret: FerretId, request: Request, tellQueued: boolean): Promise<number> {
    // A request still being admitted has nothing written down yet: it is its caller's, and no turn end can find it.
    if (request.phase === 'admitting') return 0;
    const before = this.#lines.get(ferret) ?? Promise.resolve();
    const turn = before.then(async () => await this.#drainTaken(ferret, request, tellQueued));
    const end = turn.then(ended, ended);
    this.#lines.set(ferret, end);
    try {
      return await turn;
    } finally {
      if (this.#lines.get(ferret) === end) this.#lines.delete(ferret);
    }
  }

  async #drainTaken(ferret: FerretId, request: Request, tellQueued: boolean): Promise<number> {
    const taken = request.remaining;
    if (taken.length === 0) return 0;
    request.remaining = [];
    request.phase = 'applying';
    try {
      return await this.#driveTaken(ferret, request, taken, tellQueued);
    } finally {
      // Whatever the drain did not put back is over, even when it threw: it is this drain's to end.
      if (request.phase === 'applying') this.#done(ferret, request);
    }
  }

  async #driveTaken(
    ferret: FerretId,
    request: Request,
    taken: readonly PlannedControl[],
    tellQueued: boolean,
  ): Promise<number> {
    const applied: PlannedControl[] = [];
    let left: readonly PlannedControl[] = [];
    let failure: { readonly at: number; readonly error: unknown } | undefined;
    for (const [index, control] of taken.entries()) {
      try {
        await this.ports.control(control.caller, ferret, control.request, control.requestId);
        if (control.request.action === 'model') await this.#confirmation(control, ferret);
        applied.push(control);
      } catch (error) {
        if (error instanceof RuntimeControlError && error.failure === 'busy') left = taken.slice(index);
        else failure = { at: index, error };
        break;
      }
    }
    // Who heard the outcome: the call still waiting. A caller's own drain looks once more before it says "queued".
    let heard: boolean;
    if (failure !== undefined) heard = this.#settle(request, { failed: failure.error });
    else if (left.length === 0) heard = this.#settle(request, 'applied');
    else if (request.stopped) {
      await this.#abandon(ferret, request, left);
      heard = false;
      left = [];
    } else {
      request.remaining = left;
      request.phase = 'queued';
      heard = tellQueued ? this.#settle(request, { queued: left }) : request.waiter !== undefined;
    }
    if (!heard) await this.#journalApplied(ferret, request, applied);
    if (!heard && failure !== undefined)
      await this.#journalFailed(ferret, request, taken.slice(failure.at), failure.error);
    return left.length;
  }

  /** A model switch that left the pane at a confirmation nobody answers is a failure, said in words. */
  async #confirmation(control: PlannedControl, ferret: FerretId): Promise<void> {
    await this.ports.sleep(CONFIRM_LOOK_MS);
    if (await this.ports.modelConfirmOpen(control.caller, ferret))
      throw new RuntimeControlError('failed', CONFIRM_WAITING);
  }

  /** The history is the record, never the gate: a row that cannot be written is warned about and nothing else is lost. */
  async #write(ferret: FerretId, event: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await this.ports.journal(ferret, event, data).catch((error: unknown) =>
      this.ports.warn('a queued ferret settings change could not be journalled', {
        ferret,
        event,
        reason: reasonOf(error),
      }),
    );
  }

  async #journalApplied(ferret: FerretId, request: Request, controls: readonly PlannedControl[]): Promise<void> {
    if (controls.length === 0) return;
    await this.#write(ferret, 'control.settings_applied', {
      queued: true,
      change: changeOf(controls),
      by: who(request.caller),
    });
  }

  async #journalFailed(
    ferret: FerretId,
    request: Request,
    controls: readonly PlannedControl[],
    error: unknown,
  ): Promise<void> {
    const reason = reasonOf(error);
    this.ports.warn('a queued ferret settings change could not be applied', { ferret, reason });
    await this.#write(ferret, 'control.settings_failed', {
      queued: true,
      change: changeOf(controls),
      by: who(request.caller),
      reason,
    });
  }
}

/** A drain is over, however it ended: the next one in line starts. */
const ended = (): void => undefined;

/** The clause a receipt says about a ferret's fast-mode-on ask: not done, why, who decides, the command. */
function heldClause(target: string, binary: string, told: boolean): string {
  const command = `${binary} ferret fast on --ferret ${target}`;
  return `fast mode was not turned on, because it costs more and later ferrets on the same login inherit it, so the owner decides (${
    told ? 'they have been told; ' : 'they could not be told, so ask them; '
  }they can run \`${command}\`).`;
}
