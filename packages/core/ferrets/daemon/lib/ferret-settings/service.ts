/**
 * A ferret changing its own settings: the model, the effort and fast mode it runs on.
 *
 * THIS SERVICE ADDS ONE THING TO THE RUNTIME CONTROL: what to do when the ferret asking is in the middle of a turn. The
 * runtime control types `/model` into the ferret's pane and so refuses a busy one (`busy`) — right for a person at a
 * screen, wrong for a ferret that asks FROM INSIDE its own turn, whose pane is busy by definition. A change is therefore
 * written to a queue FIRST and then applied if the pane will take it; what the pane would not take stays queued and is
 * applied when that turn ends (`turnEnded`, driven by the ferret's `working → idle` change). Queue first, apply second:
 * a turn that ends at any moment in between finds the change waiting, and an apply that finds the pane busy looks once more
 * after putting the rest back, so no end of a turn is ever missed.
 *
 * NO NEW AUTHORITY. Who may change whose ferret is the runtime control's own rule (a ferret reaches itself and its
 * helpers, never its lead; a person reaches any). It is asked when the change is made (`check`) and asked again when each
 * control is applied, as the caller that asked for THAT control (a later ask never lends its caller to an earlier one), so
 * a ferret that lost its reach in between applies nothing.
 *
 * SPEND IS THE OWNER'S. A ferret may turn fast mode OFF; turning it ON spends more, and the harness keeps it in the login's
 * own settings for every ferret that starts on that login after it. The harness has no session-local fast switch, so a
 * ferret's ask is HELD: nothing is typed, the owner is told, and the owner's own `fy ferret fast on` is the confirmation.
 *
 * REFUSALS ARE THE HARNESS'S OWN WORDS. A change the harness cannot express (a model it does not list, a level the model
 * does not take, a fast mode it does not have) is refused before it is queued, with the catalog's reason, so a queued
 * change is one that can be applied. An effort or fast switch that follows a model change is judged when it is applied,
 * against the model that is then in force, because that is the model it is for.
 */
import { type FerretId, RuntimeControlError, type RuntimeControlRequest } from '../../../contract/index.ts';
import type { FerretSettingsChange, FerretSettingsReceipt } from '../../../contract/ferret-settings.ts';
import {
  bundleRefusal,
  changeOf,
  controlsOf,
  dependsOnModel,
  foldControl,
  heldSpend,
  type PlannedControl,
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

/** One control of one ferret: request ids are scoped per session, so the ferret is part of the key. */
const keyOf = (ferret: FerretId, control: PlannedControl): string => `${ferret}\u0000${control.requestId}`;

const who = (caller: FerretId | undefined): string => caller ?? 'a person';

/** The words a refusal carries, for the journal. */
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : 'it could not be applied');

/**
 * What became of ONE control: it was applied, it waits for the end of a turn, it failed (the reason, as thrown), or a later
 * ask replaced it in the queue before it was typed (said in words: what it was and what replaced it).
 */
type Outcome = 'applied' | 'queued' | { readonly failed: unknown } | { readonly superseded: string };

const isFailed = (outcome: Outcome | undefined): outcome is { readonly failed: unknown } =>
  typeof outcome === 'object' && 'failed' in outcome;
const isSuperseded = (outcome: Outcome | undefined): outcome is { readonly superseded: string } =>
  typeof outcome === 'object' && 'superseded' in outcome;

const STOPPED = 'the ferret stopped before this change was applied';

const CONFIRM_WAITING =
  'the model switch is waiting at Claude’s “Switch model?” confirmation and nothing on this machine answers it yet (the startup-screens handler of PR 4014 is not here): press Enter in the ferret’s pane or switch the model from the app; nothing else was typed into it';

/** Adjacent controls of one caller, as one journal row each. */
function byCaller(controls: readonly PlannedControl[]): ReadonlyArray<readonly PlannedControl[]> {
  const groups: PlannedControl[][] = [];
  for (const control of controls) {
    const last = groups.at(-1);
    if (last !== undefined && last[0]?.caller === control.caller) last.push(control);
    else groups.push([control]);
  }
  return groups;
}

export class FerretSettingsService {
  readonly #pending = new Map<FerretId, readonly PlannedControl[]>();
  /**
   * The calls waiting to hear about a control, by (ferret, request id) — never by request id alone: the runtime ledger scopes
   * ids per session, so two ferrets can each have a request "r1" and neither may hear the other's. A SET, because a retried
   * call carries the same request id as the one still in flight and each of them must hear. Whichever drain settles the
   * control — the call's own, or a turn end that took it first — resolves every one of them ONCE with what actually happened
   * to THAT control, so a receipt is read from the control's own result and never inferred from what is left in the queue.
   */
  readonly #waiting = new Map<string, Set<(outcome: Outcome) => void>>();
  /** The controls a drain has taken off the queue and not yet settled, by (ferret, request id): an identical retry of one JOINS it. */
  readonly #driving = new Map<string, PlannedControl>();
  /**
   * The WHOLE change each request id was first asked for, by (ferret, request id): its controls and how it was asked
   * (model, effort, fast). It is kept for as long as any of its controls is queued or being driven, so a split request
   * whose model already applied still remembers what it was, and an id reused for anything else is refused.
   */
  readonly #asked = new Map<
    string,
    { readonly ferret: FerretId; readonly signature: string; readonly controls: readonly PlannedControl[] }
  >();
  /** The controls a caller was told are "queued" and that have not been applied or discarded since: a discard owes them a history row. */
  readonly #told = new Set<string>();
  /** Controls discarded with nobody waiting for them: the history is told why (a receipt already said "queued"). */
  readonly #unsaid: Array<{ readonly ferret: FerretId; readonly control: PlannedControl; readonly reason: string }> =
    [];

  constructor(private readonly ports: FerretSettingsPorts) {}

  /**
   * One change, as `caller` (a ferret; nobody for a person), to `target`. Applied now when the pane is at its prompt,
   * queued for the end of the turn when it is not, held for the owner when it is a ferret turning fast mode on.
   * `requestId` makes a retried call one change.
   */
  async change(
    caller: FerretId | undefined,
    target: string,
    change: FerretSettingsChange,
    requestId?: string,
  ): Promise<FerretSettingsReceipt> {
    const ferret = await this.ports.resolve(target);
    if (ferret === undefined) throw new RuntimeControlError('not_found', `no ferret ${target}`);
    const bundle = bundleRefusal(change);
    if (bundle !== undefined) throw new RuntimeControlError('invalid', bundle);
    const { change: rest, held } = heldSpend(change, caller);
    const controls = controlsOf(rest, requestId ?? this.ports.newRequestId(), {
      combine: await this.ports.combinesEffort(ferret),
      caller,
    });
    await this.#validate(caller, ferret, controls, held === undefined ? undefined : { action: 'fast', fast: true });

    const told = held === undefined ? true : await this.#hold(ferret, caller);
    const outcomes = await this.#apply(ferret, controls, change);
    const failed = outcomes.find(isFailed);
    if (failed !== undefined) throw failed.failed;
    // A control a later ask replaced is not this request's any more: what is left is reported, and what was replaced is said.
    const replaced = outcomes.filter(isSuperseded).map(outcome => outcome.superseded);
    const mine = controls.filter((_, index) => !isSuperseded(outcomes[index]));
    if (controls.length > 0 && mine.length === 0)
      throw new RuntimeControlError('failed', `nothing was applied for ${target}: ${replaced.join('; ')}`);
    const waiting = controls.filter((_, index) => outcomes[index] === 'queued');
    const done = waiting.length === 0 ? changeOf(mine) : changeOf(waiting);
    const outcome = controls.length === 0 ? 'held' : waiting.length === 0 ? 'applied' : 'queued';
    const clause = held === undefined ? '' : heldClause(target, this.ports.clientName, told);
    const summary =
      outcome === 'held'
        ? `Nothing changed for ${target}: ${clause}`
        : `${outcome === 'applied' ? 'Applied to' : 'Queued for'} ${target}: ${wordsOf(done)}.${
            outcome === 'queued' ? ' It applies after this turn.' : ''
          }${replaced.length === 0 ? '' : ` Not applied: ${replaced.join('; ')}.`}${
            held === undefined ? '' : ` Also, ${clause}`
          }`;
    await this.#requested(ferret, caller, outcome, done, held);
    return { ferret, outcome, change: done, ...(held === undefined ? {} : { held }), summary };
  }

  /**
   * The ferret's turn ended: apply what was asked for during it. Each look takes the queue off FIRST, so a second signal
   * for the same turn (the turn watch can say it twice) finds nothing and types nothing: one change, one receipt. A pane
   * not yet at its prompt is looked at again a few times, then what is left stays for the next turn end.
   */
  async turnEnded(ferret: FerretId): Promise<void> {
    for (let attempt = 0; attempt < TURN_END_ATTEMPTS; attempt += 1) {
      if ((await this.#drainOnce(ferret, true)) === 0) return;
      if (attempt < TURN_END_ATTEMPTS - 1) await this.ports.sleep(TURN_END_RETRY_MS);
    }
  }

  /**
   * The ferret stopped or is gone: what waited for it waits for nothing, and every call still waiting is told so. A control
   * whose call already had its "queued" receipt has no one to tell, so the history records that it never applied, and why.
   */
  async dropped(ferret: FerretId): Promise<void> {
    const gone = this.#pending.get(ferret) ?? [];
    this.#pending.delete(ferret);
    for (const control of gone)
      this.#discard(ferret, control, { failed: new RuntimeControlError('failed', STOPPED) }, STOPPED);
    await this.#flush();
  }

  /**
   * A ferret's state changed (`ferret.changed`): `idle` is a turn that ended, `stopped` is a queue that goes with the ferret.
   * Any `idle`, not only `working → idle`: the turn watch can miss a turn that began, and a ferret with nothing queued
   * makes this a no-op.
   */
  async observed(change: { readonly ferret: FerretId; readonly state: string }): Promise<void> {
    if (change.state === 'stopped') await this.dropped(change.ferret);
    else if (change.state === 'idle') await this.turnEnded(change.ferret);
  }

  /**
   * Proves each control worth queueing (the caller may touch the ferret; the harness can express it). An effort or a fast
   * switch behind a model change is not read against the model in force: it is for the model it is switched to. Reach is
   * still asked, through the model control that is waiting or being asked for.
   */
  async #validate(
    caller: FerretId | undefined,
    ferret: FerretId,
    controls: readonly PlannedControl[],
    heldFast: RuntimeControlRequest | undefined,
  ): Promise<void> {
    const waitingModel = (this.#pending.get(ferret) ?? []).find(control => control.request.action === 'model');
    const asked = controls.some(control => control.request.action === 'model');
    for (const control of controls) {
      if (!dependsOnModel(control) || (!asked && waitingModel === undefined)) {
        await this.ports.check(caller, ferret, control.request);
        continue;
      }
      if (!asked && waitingModel !== undefined) await this.ports.check(caller, ferret, waitingModel.request);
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
   * Folds a newer control onto a queue. A control the fold replaces is settled HERE, with the words for what replaced it, so a
   * call still waiting for it is never left waiting — unless the replacement carries the same request id (a retry of that
   * very call), which the same waiters hear from instead. One nobody waits for (its call was told "queued" long ago) is
   * noted for the history, which says why it never applied.
   */
  #fold(ferret: FerretId, queue: readonly PlannedControl[], next: PlannedControl): readonly PlannedControl[] {
    const folded = foldControl(queue, next);
    for (const gone of queue) {
      if (folded.includes(gone) || folded.some(kept => kept.requestId === gone.requestId)) continue;
      const reason = `${wordsOf(changeOf([gone]))} was replaced by a later request (${wordsOf(changeOf([next]))}, from ${who(next.caller)}) before it was applied`;
      this.#discard(ferret, gone, { superseded: reason }, reason);
    }
    return folded;
  }

  /**
   * A control that will never apply: whoever waits for it is told, and the history records why when ANY earlier call was
   * already given a "queued" receipt for it — even if a retry of it is the one waiting now, since that receipt is owed a row.
   */
  #discard(ferret: FerretId, control: PlannedControl, outcome: Outcome, reason: string): void {
    const heard = this.#settle(ferret, control, outcome);
    const receipted = this.#told.delete(keyOf(ferret, control));
    if (!heard || receipted) this.#unsaid.push({ ferret, control, reason });
  }

  #add(ferret: FerretId, control: PlannedControl): void {
    this.#pending.set(ferret, this.#fold(ferret, this.#pending.get(ferret) ?? [], control));
  }

  /** Writes the notes of discarded controls: the history is the record of why they never applied. */
  async #flush(): Promise<void> {
    for (const { ferret, control, reason } of this.#unsaid.splice(0))
      await this.#write(ferret, 'control.settings_discarded', {
        queued: true,
        change: changeOf([control]),
        by: who(control.caller),
        reason,
      });
  }

  /**
   * Writes the controls to the queue (FIRST: a turn that ends from here on finds them) and applies what the pane will take,
   * then answers what became of each one, in order. A control a concurrent drain took has its outcome from THAT drain.
   */
  async #apply(
    ferret: FerretId,
    controls: readonly PlannedControl[],
    change: FerretSettingsChange,
  ): Promise<readonly Outcome[]> {
    // Refused before anything is registered or queued, so the call that owns the id is never disturbed.
    this.#refuseReusedId(ferret, controls, change);
    const mine: Array<readonly [string, (outcome: Outcome) => void]> = [];
    const heard = controls.map(
      control =>
        new Promise<Outcome>(resolve => {
          const key = keyOf(ferret, control);
          const waiters = this.#waiting.get(key) ?? new Set();
          waiters.add(resolve);
          this.#waiting.set(key, waiters);
          mine.push([key, resolve]);
        }),
    );
    try {
      // A control whose original drive is still running is JOINED, never driven twice: its outcome is that drive's.
      const fresh = controls.filter(control => !this.#driving.has(keyOf(ferret, control)));
      for (const control of fresh) this.#add(ferret, control);
      await this.#flush();
      for (let round = 0; round < 2 && fresh.length > 0; round += 1)
        if ((await this.#drainOnce(ferret, false)) === 0) break;
      // What is still waiting for the pane is queued; what a concurrent drain holds is settled by that drain.
      if (fresh.length > 0) for (const held of this.#pending.get(ferret) ?? []) this.#settle(ferret, held, 'queued');
      const outcomes = await Promise.all(heard);
      controls.forEach((control, index) => {
        if (outcomes[index] === 'queued') this.#told.add(keyOf(ferret, control));
      });
      return outcomes;
    } finally {
      // Only this call's own waiters leave: a retry under the same request id keeps its own.
      for (const [key, resolve] of mine) {
        const waiters = this.#waiting.get(key);
        waiters?.delete(resolve);
        if (waiters?.size === 0) this.#waiting.delete(key);
      }
    }
  }

  /**
   * A request id names ONE change, the WHOLE of it. While any control of the first ask is queued or being driven, a call with
   * the same id is the same change only when it asks for the same model, effort and fast mode; otherwise it would share the
   * first one's outcome (or have its own controls refused by the ledger and the original's queued ones dropped) and be told
   * "applied" for a setting that never ran. Identical calls share one outcome.
   */
  #refuseReusedId(ferret: FerretId, controls: readonly PlannedControl[], change: FerretSettingsChange): void {
    const first = controls[0];
    if (first === undefined) return;
    const base = keyOf(ferret, first).replace(/:\d+$/, '');
    const signature = JSON.stringify([change.model, change.effort, change.fast]);
    // What nothing of is queued or driven any more is forgotten, so the record is never longer than what is in flight.
    for (const [key, asked] of this.#asked) if (!this.#inFlight(asked.ferret, asked.controls)) this.#asked.delete(key);
    const there = this.#asked.get(base);
    if (there !== undefined) {
      if (there.signature !== signature)
        throw new RuntimeControlError(
          'invalid',
          `request id ${first.requestId.replace(/:\d+$/, '')} is already in use for a different change`,
        );
      return;
    }
    this.#asked.set(base, { ferret, signature, controls });
  }

  /** Whether any of these controls is still queued or being driven. */
  #inFlight(ferret: FerretId, controls: readonly PlannedControl[]): boolean {
    const pending = this.#pending.get(ferret) ?? [];
    return controls.some(
      held => this.#driving.has(keyOf(ferret, held)) || pending.some(queued => queued.requestId === held.requestId),
    );
  }

  /** Tells whoever waits for this control what became of it; false when nobody does (it is the journal's, then). */
  #settle(ferret: FerretId, control: PlannedControl, outcome: Outcome): boolean {
    const key = keyOf(ferret, control);
    const waiters = this.#waiting.get(key);
    if (waiters === undefined || waiters.size === 0) return false;
    this.#waiting.delete(key);
    for (const resolve of waiters) resolve(outcome);
    return true;
  }

  /** The control is no longer being driven (it is settled, or back in the queue): a retry of it is a call of its own again. */
  #idle(ferret: FerretId, control: PlannedControl): void {
    this.#driving.delete(keyOf(ferret, control));
  }

  /**
   * Takes the whole queue and applies it in order until the pane says it is busy or a control fails. What is left because the
   * pane was busy goes back UNDER anything asked since BEFORE anything is awaited again, so nothing that touches the history
   * can lose it. Every control's own caller hears its own outcome (applied, still queued, failed); the one that no caller
   * waits for is the journal's. A control behind a failed one is not typed (it may depend on it) and fails with the reason.
   * Answers how many controls were put back.
   */
  async #drainOnce(ferret: FerretId, tellQueued: boolean): Promise<number> {
    const taken = this.#pending.get(ferret);
    if (taken === undefined || taken.length === 0) return 0;
    this.#pending.delete(ferret);
    for (const control of taken) this.#driving.set(keyOf(ferret, control), control);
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
    if (left.length > 0) {
      for (const control of left) this.#idle(ferret, control);
      const asked = this.#pending.get(ferret) ?? [];
      this.#pending.set(
        ferret,
        asked.reduce<readonly PlannedControl[]>((queue, control) => this.#fold(ferret, queue, control), left),
      );
      // A caller's own apply looks once more before it says "queued", so only a turn end tells a waiting caller so here.
      if (tellQueued) for (const control of left) this.#settle(ferret, control, 'queued');
    }
    const unheard = applied.filter(control => {
      this.#idle(ferret, control);
      this.#told.delete(keyOf(ferret, control));
      return !this.#settle(ferret, control, 'applied');
    });
    await this.#flush();
    await this.#journalApplied(ferret, unheard);
    if (failure !== undefined) {
      const { at, error } = failure;
      const reason = reasonOf(error);
      const lost = taken.slice(at).filter((control, offset) => {
        const outcome = offset === 0 ? error : behind(reason);
        this.#idle(ferret, control);
        this.#told.delete(keyOf(ferret, control));
        return !this.#settle(ferret, control, { failed: outcome });
      });
      await this.#journalFailed(ferret, lost, error);
    }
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

  async #journalApplied(ferret: FerretId, controls: readonly PlannedControl[]): Promise<void> {
    for (const group of byCaller(controls))
      await this.#write(ferret, 'control.settings_applied', {
        queued: true,
        change: changeOf(group),
        by: who(group[0]?.caller),
      });
  }

  async #journalFailed(ferret: FerretId, controls: readonly PlannedControl[], error: unknown): Promise<void> {
    if (controls.length === 0) return;
    const reason = reasonOf(error);
    this.ports.warn('a queued ferret settings change could not be applied', { ferret, reason });
    for (const group of byCaller(controls))
      await this.#write(ferret, 'control.settings_failed', {
        queued: true,
        change: changeOf(group),
        by: who(group[0]?.caller),
        reason,
      });
  }
}

/** What a control that sat behind a failed one is told: it was not typed, and why. */
const behind = (reason: string): RuntimeControlError =>
  new RuntimeControlError(
    'failed',
    `an earlier change queued for this ferret failed (${reason}), so this one was not applied`,
  );

/** The clause a receipt says about a ferret's fast-mode-on ask: not done, why, who decides, the command. */
function heldClause(target: string, binary: string, told: boolean): string {
  const command = `${binary} ferret fast on --ferret ${target}`;
  return `fast mode was not turned on, because it costs more and later ferrets on the same login inherit it, so the owner decides (${
    told ? 'they have been told; ' : 'they could not be told, so ask them; '
  }they can run \`${command}\`).`;
}
