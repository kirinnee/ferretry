/**
 * A ferret changing its own settings: the model, the effort and fast mode it runs on.
 *
 * THIS SERVICE ADDS ONE THING TO THE RUNTIME CONTROL: what to do when the ferret asking is in the middle of a turn. The
 * runtime control types `/model` into the ferret's pane and so refuses a busy one (`busy`) — right for a person at a
 * screen, wrong for a ferret that asks FROM INSIDE its own turn, whose pane is busy by definition. A request therefore WAITS
 * until the ferret is idle and its pane is at its prompt (normally right after this turn), and is applied then.
 *
 * ONE WORKER OWNS A REQUEST FROM START TO FINISH. A ferret has at most one request; `change()` creates its slot and starts
 * `#run`, and from then on `#run` alone does admission, waiting, applying and release (its `finally` is the one releaser).
 * The caller awaits a receipt that only `#run` tells, once. Another request for the ferret is refused while a slot exists.
 *
 * LEVEL-TRIGGERED, NOT EDGE-TRIGGERED. The worker never relies on an event arriving at the right moment: it waits for a
 * sticky wake (a flag, so a wake while it is busy is kept) or a timer, then RE-READS the level (the registry's state and its
 * own `stopped` flag) and acts on what it reads, at every await. `ferret.changed` latches stops before waking; a stop is read as a
 * level (a registry state that is `stopped`, or gone) as well as a flag. Attempt only when the registry says `idle`: while
 * working or starting, wait for a wake with a 60 s backstop; while idle but the control answers `busy` (a parked prompt), back
 * off 1 s → 30 s. There is no expiry: the request ends when it applies, fails or the ferret stops. Liveness: a pending
 * request is attempted within 30 s of the ferret being idle with its pane at the prompt, and within 60 s of a registry change
 * even if the event was missed.
 *
 * STOP. A stop is seen at every await boundary: before the hold, before each step. A keystroke already typed cannot be
 * recalled, so it is recorded as applied and then the stop wins: later steps are never typed.
 *
 * ONE ID PER REQUEST. A request id is checked once, against the runtime effect ledger's own lookup, before anything is held,
 * noticed, checked or written: an id the ledger holds is spent and is refused.
 *
 * NO NEW AUTHORITY. Who may change whose ferret is the runtime control's own rule, asked when the change is made (`check`)
 * and again when each step is applied, as the caller that asked.
 *
 * SPEND IS THE OWNER'S. Codex fast changes are owner-only. On Claude a ferret may turn fast mode OFF; ON is HELD: nothing is typed, the owner is told, and the
 * owner's own `fy ferret fast on` is the confirmation. On Codex `/fast` flips, so a fast step is SENT, and Codex confirms it at
 * its next turn (the runtime control refuses a second toggle until it has).
 *
 * REFUSALS ARE THE HARNESS'S OWN WORDS. A change the harness cannot express is refused before it is written down, with the
 * catalog's reason. An effort that follows a model change is judged against the model it is for.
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

/** How long after a model switch the pane is given to put up a confirmation before it is looked at. */
export const CONFIRM_LOOK_MS = 500;
/** The backstop wake while the ferret is working or starting: an in-memory read, so it is free. */
export const BACKSTOP_MS = 60_000;
/** The first, and the capped, wait while the ferret is idle but its pane is not at its prompt. */
export const BACKOFF_START_MS = 1_000;
export const BACKOFF_CAP_MS = 30_000;

export interface FerretSettingsPorts {
  /** The ferret an id or a name addresses, or none. */
  readonly resolve: (reference: string) => Promise<FerretId | undefined>;
  /** The ferret's registry state (`idle`, `working`, `starting`, `stopped`), or nothing when it is gone: read as a level. */
  readonly stateOf: (ferret: FerretId) => string | undefined;
  /** The registry's runner handle identifies the launch/pane, independently of working/idle transitions. */
  readonly incarnationOf: (ferret: FerretId) => string | undefined;
  /** Applies one control as `caller` (a ferret, or nobody for a person). Refuses with a {@link RuntimeControlError}. */
  readonly control: (
    caller: FerretId | undefined,
    target: FerretId,
    request: RuntimeControlRequest,
    requestId: string,
    expectedHandle?: string,
  ) => Promise<unknown>;
  /** The same decision as `control`, without touching the pane: refuses what the harness cannot express. */
  readonly check: (caller: FerretId | undefined, target: FerretId, request: RuntimeControlRequest) => Promise<void>;
  /** Whether the runtime effect ledger already holds this control id for the ferret, finished or not (its own lookup). */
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
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : 'it could not be applied');

const STOPPED = 'the ferret stopped before this change was applied';
const ALREADY_WAITING = 'a settings change is already waiting for this ferret; try again when it is applied';
const CONFIRM_WAITING =
  'the model switch is waiting at Claude’s “Switch model?” confirmation and nothing on this machine answers it yet (the startup-screens handler of PR 4014 is not here): press Enter in the ferret’s pane or switch the model from the app; nothing else was typed into it';

/** A flag that stays raised until the next wait takes it, so a wake while the worker is busy is never lost. */
class Wake {
  #raised = false;
  #wake: (() => void) | undefined;

  raise(): void {
    this.#raised = true;
    this.#wake?.();
  }

  /** Waits for a wake or `ms`; answers whether it was a wake. */
  async park(ms: number, sleep: (ms: number) => Promise<void>): Promise<boolean> {
    if (!this.#raised) {
      const raised = new Promise<void>(resolve => {
        this.#wake = resolve;
      });
      await Promise.race([raised, sleep(ms)]);
      this.#wake = undefined;
    }
    const woken = this.#raised;
    this.#raised = false;
    return woken;
  }
}

/** The one request a ferret has: its caller, the stop flag, the wake, and the receipt only the worker tells (once). */
class Request {
  readonly wake = new Wake();
  stopped = false;
  told = false;
  readonly receipt: Promise<FerretSettingsReceipt>;
  #resolve!: (receipt: FerretSettingsReceipt) => void;
  #reject!: (error: unknown) => void;

  constructor(readonly caller: FerretId | undefined) {
    this.receipt = new Promise<FerretSettingsReceipt>((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
  }

  /** Tells the call its outcome; false when it was already told (the history is the record then). */
  tell(outcome: { readonly receipt: FerretSettingsReceipt } | { readonly error: unknown }): boolean {
    if (this.told) return false;
    this.told = true;
    if ('error' in outcome) this.#reject(outcome.error);
    else this.#resolve(outcome.receipt);
    return true;
  }
}

/** What the worker knows about the request it runs, filled in by admission. */
interface Run {
  readonly ferret: FerretId;
  readonly incarnation: string | undefined;
  readonly target: string;
  readonly req: Request;
  controls: readonly PlannedControl[];
  /** The steps typed so far, in order. */
  readonly done: PlannedControl[];
  /** A fast-on ask a ferret made, split off for the owner; and whether the owner could be told. */
  held: FerretSettingsReceipt['held'];
  ownerTold: boolean;
  /** The harness takes a model and effort in one drive and toggles fast (Codex): a fast step is sent, confirmed at its next turn. */
  codex: boolean;
  queuedRecorded: boolean;
  fastUnchanged: boolean;
}

/** How a step ended: typed, the pane not at its prompt, or refused. */
type Step = 'ok' | 'busy' | { readonly failed: unknown };

export class FerretSettingsService {
  /** The one request each ferret has; only `#run`'s `finally` deletes one. */
  readonly #slots = new Map<FerretId, Request>();

  constructor(private readonly ports: FerretSettingsPorts) {}

  /**
   * One change, as `caller` (a ferret; nobody for a person), to `target`. Applied now when the ferret is idle at its prompt,
   * kept until it is when it is not, held for the owner when it is a ferret turning fast mode on. Refused at once when the
   * ferret already has a request or the request id (single-use per ferret) is one the ledger holds.
   */
  async change(
    caller: FerretId | undefined,
    target: string,
    change: FerretSettingsChange,
    requestId?: string,
  ): Promise<FerretSettingsReceipt> {
    const ferret = await this.ports.resolve(target);
    if (ferret === undefined) throw new RuntimeControlError('not_found', `no ferret ${target}`);
    // The slot is taken in the same tick it is looked for, so two calls cannot both pass.
    if (this.#slots.has(ferret)) throw new RuntimeControlError('refused', ALREADY_WAITING);
    const req = new Request(caller);
    this.#slots.set(ferret, req);
    const run: Run = {
      ferret,
      incarnation: this.ports.incarnationOf(ferret),
      target,
      req,
      controls: [],
      done: [],
      held: undefined,
      ownerTold: true,
      codex: false,
      queuedRecorded: false,
      fastUnchanged: false,
    };
    void this.#run(run, change, requestId ?? this.ports.newRequestId()).catch((error: unknown) => {
      // Not reachable by a refusal (those are told below); an unexpected throw must still release and answer.
      this.ports.warn('a ferret settings request ended unexpectedly', { ferret, reason: reasonOf(error) });
      req.tell({ error });
    });
    return await req.receipt;
  }

  /** `ferret.changed`: something about the ferret moved. Synchronous, and no logic: the worker re-reads the level. */
  wake(ferret: FerretId): void {
    this.#slots.get(ferret)?.wake.raise();
  }

  /** The ferret stopped or is gone: its request ends at the worker's next look. */
  dropped(ferret: FerretId): void {
    const req = this.#slots.get(ferret);
    if (req === undefined) return;
    req.stopped = true;
    req.wake.raise();
  }

  /** The level: the worker was told to stop, or the registry says the ferret is stopped or gone. */
  #stopped({ ferret, req, incarnation }: Run): boolean {
    const state = this.ports.stateOf(ferret);
    req.stopped ||= state === undefined || state === 'stopped' || this.ports.incarnationOf(ferret) !== incarnation;
    return req.stopped;
  }

  #assertLive(run: Run): void {
    if (this.#stopped(run)) throw new RuntimeControlError('failed', STOPPED);
  }

  /** The worker: admission, waiting, applying and the one release, for one request. */
  async #run(run: Run, change: FerretSettingsChange, requestId: string): Promise<void> {
    try {
      await this.#admit(run, change, requestId);
      if (run.controls.length === 0) await this.#complete(run);
      else await this.#drive(run);
    } catch (error) {
      await this.#end(run, { error }, run.done.length);
    } finally {
      if (this.#slots.get(run.ferret) === run.req) this.#slots.delete(run.ferret);
    }
  }

  /** Bundle, id, validation, hold. Throws the refusal; a stop seen before the hold ends it with no hold and no notice. */
  async #admit(run: Run, change: FerretSettingsChange, requestId: string): Promise<void> {
    const { ferret, req } = run;
    const { caller } = req;
    const used = await this.ports.used(caller, ferret, requestMark(requestId));
    this.#assertLive(run);
    if (used) throw new RuntimeControlError('invalid', `request id ${requestId} was already used; use a new id`);
    const { change: rest, held } = heldSpend(change, caller);
    run.codex = await this.ports.combinesEffort(ferret);
    this.#assertLive(run);
    if (run.codex && caller !== undefined && change.fast !== undefined)
      throw new RuntimeControlError('refused', 'fast mode is changed by the owner only');
    const bundle = bundleRefusal(change);
    if (bundle !== undefined) throw new RuntimeControlError('invalid', bundle);
    run.controls = controlsOf(rest, requestId, { combine: run.codex, caller });
    await this.#validate(run, held === undefined ? undefined : { action: 'fast', fast: true });
    this.#assertLive(run);
    if (held === undefined) return;
    run.held = held;
    run.ownerTold = await this.#hold(ferret, caller);
  }

  /** WAITING and APPLYING: one level-read per wake, one step at a time, until the request is over. */
  async #drive(run: Run): Promise<void> {
    const { ferret, req } = run;
    let backoff = BACKOFF_START_MS;
    let at = 0;
    while (at < run.controls.length) {
      if (this.#stopped(run)) return await this.#end(run, 'stopped', at);
      if (this.ports.stateOf(ferret) !== 'idle') {
        await this.#queued(run, at);
        if (this.#stopped(run)) return await this.#end(run, 'stopped', at);
        if (await req.wake.park(BACKSTOP_MS, this.ports.sleep)) backoff = BACKOFF_START_MS;
        continue;
      }
      const control = run.controls[at] as PlannedControl;
      const step = await this.#type(run, control);
      if (step === 'busy') {
        if (this.#stopped(run)) return await this.#end(run, 'stopped', at);
        await this.#queued(run, at);
        if (this.#stopped(run)) return await this.#end(run, 'stopped', at);
        const woken = await req.wake.park(backoff, this.ports.sleep);
        backoff = woken ? BACKOFF_START_MS : Math.min(backoff * 2, BACKOFF_CAP_MS);
      } else if (step === 'ok') {
        run.done.push(control);
        at += 1;
        // A keystroke already typed stays applied; the stop wins before the NEXT step.
        if (at < run.controls.length && this.#stopped(run)) return await this.#end(run, 'stopped', at);
      } else {
        return await this.#end(run, this.#stopped(run) ? 'stopped' : { error: step.failed }, at);
      }
    }
    await this.#complete(run);
  }

  /** One step: typed (and, for a model, looked at for Claude's confirmation), the pane busy, or refused. */
  async #type(run: Run, control: PlannedControl): Promise<Step> {
    const { ferret } = run;
    try {
      await this.ports.control(control.caller, ferret, control.request, control.requestId, run.incarnation);
      // A no-op spends no runtime ledger id. A delivered toggle (including a replay) does: use the runtime's own fact.
      if (run.codex && control.request.action === 'fast' && !this.#stopped(run))
        run.fastUnchanged = !(await this.ports.used(control.caller, ferret, control.requestId));
      if (control.request.action === 'model' && !this.#stopped(run)) await this.#confirmation(run, control);
      return 'ok';
    } catch (error) {
      return error instanceof RuntimeControlError && error.failure === 'busy' ? 'busy' : { failed: error };
    }
  }

  /** A model switch that left the pane at a confirmation nobody answers is a failure, said in words. */
  async #confirmation(run: Run, control: PlannedControl): Promise<void> {
    await this.ports.sleep(CONFIRM_LOOK_MS);
    if (this.#stopped(run)) return;
    if (await this.ports.modelConfirmOpen(control.caller, run.ferret))
      throw new RuntimeControlError('failed', CONFIRM_WAITING);
  }

  /** The first time the request has to wait, its caller is told `queued` (once). Anything later is the history's. */
  async #queued(run: Run, at: number): Promise<void> {
    if (run.req.told) return;
    const waiting = changeOf(run.controls.slice(at));
    await this.#requested(run, 'queued', waiting);
    run.queuedRecorded = true;
    if (!this.#stopped(run)) run.req.tell({ receipt: this.#receipt(run, 'queued', waiting) });
  }

  /** Every step was typed (or none was asked: a held fast-on): a call still waiting hears it, else the history does. */
  async #complete(run: Run): Promise<void> {
    const { req, ferret } = run;
    const change = changeOf(run.controls);
    if (req.told)
      return await this.#write(ferret, 'control.settings_applied', { queued: true, change, by: who(req.caller) });
    const outcome = run.controls.length === 0 ? 'held' : 'applied';
    await this.#requested(run, outcome, change);
    req.tell({ receipt: this.#receipt(run, outcome, change) });
  }

  /**
   * The request ended without every step typed: it failed, or the ferret stopped (and a stop wins over a failure). What WAS
   * typed is recorded; then the call still waiting is told, or the history says what never applied, and why.
   */
  async #end(run: Run, how: 'stopped' | { readonly error: unknown }, at: number): Promise<void> {
    const { req, ferret } = run;
    const by = who(req.caller);
    const queued = req.told || run.queuedRecorded;
    const reason = how === 'stopped' ? STOPPED : reasonOf(how.error);
    if (run.done.length > 0)
      await this.#write(ferret, 'control.settings_applied', { queued, change: changeOf(run.done), by, partial: true });
    if (queued) {
      this.ports.warn('a queued ferret settings change did not apply', { ferret, reason });
      const event = how === 'stopped' ? 'control.settings_discarded' : 'control.settings_failed';
      await this.#write(ferret, event, { queued, change: changeOf(run.controls.slice(at)), by, reason });
    }
    if (!req.told) {
      req.tell({ error: how === 'stopped' ? new RuntimeControlError('failed', STOPPED) : how.error });
    }
  }

  /** The receipt of a request: what is, or will be, applied, and the owner clause for a held fast-on. */
  #receipt(
    run: Run,
    outcome: FerretSettingsReceipt['outcome'],
    change: FerretSettingsReceipt['change'],
  ): FerretSettingsReceipt {
    const { held, target } = run;
    const clause = held === undefined ? '' : heldClause(target, this.ports.clientName, run.ownerTold);
    const also = held === undefined ? '' : ` Also, ${clause}`;
    let summary = `Nothing changed for ${target}: ${clause}`;
    if (outcome === 'queued')
      summary = `Queued for ${target}: ${wordsOf(change)}. It applies when the ferret is back at its prompt (normally right after this turn).${also}`;
    if (outcome === 'applied') {
      const sent =
        run.codex && change.fast !== undefined
          ? run.fastUnchanged
            ? ` Fast mode ${change.fast ? 'on' : 'off'} is unchanged.`
            : ` Fast mode ${change.fast ? 'on' : 'off'} was sent; Codex confirms it at its next turn.`
          : '';
      summary = `Applied to ${target}: ${wordsOf(change)}.${sent}${also}`;
    }
    return { ferret: run.ferret, outcome, change, ...(held === undefined ? {} : { held }), summary };
  }

  /**
   * Proves each step worth keeping (the caller may touch the ferret; the harness can express it). An effort behind a model
   * change is not read against the model in force: it is for the model it is switched to, and reach is asked through the
   * model step.
   */
  async #validate(run: Run, heldFast: RuntimeControlRequest | undefined): Promise<void> {
    const {
      controls,
      ferret,
      req: { caller },
    } = run;
    const asksModel = controls.some(control => control.request.action === 'model');
    for (const control of controls) {
      if (!asksModel || !dependsOnModel(control)) {
        await this.ports.check(caller, ferret, control.request);
        this.#assertLive(run);
      }
    }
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
    run: Run,
    outcome: FerretSettingsReceipt['outcome'],
    change: FerretSettingsReceipt['change'],
  ): Promise<void> {
    await this.#write(run.ferret, 'control.settings_requested', {
      by: who(run.req.caller),
      outcome,
      change,
      ...(run.held === undefined ? {} : { held: run.held }),
    });
  }

  /** The history is the record, never the gate: a row that cannot be written is warned about and nothing else is lost. */
  async #write(ferret: FerretId, event: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await this.ports
      .journal(ferret, event, data)
      .catch((error: unknown) =>
        this.ports.warn('a ferret settings change could not be journalled', { ferret, event, reason: reasonOf(error) }),
      );
  }
}

/** The clause a receipt says about a ferret's fast-mode-on ask: not done, why, who decides, the command. */
function heldClause(target: string, binary: string, told: boolean): string {
  const command = `${binary} ferret fast on --ferret ${target}`;
  return `fast mode was not turned on, because it costs more and later ferrets on the same login inherit it, so the owner decides (${
    told ? 'they have been told; ' : 'they could not be told, so ask them; '
  }they can run \`${command}\`).`;
}
