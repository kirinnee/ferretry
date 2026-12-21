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
  /**
   * Whether the runtime effect ledger already holds this control id for the ferret, finished or not. It is the ledger's own
   * lookup (never a second record kept here): an id it holds is spent and is refused, so a finished id can neither replay an
   * old effect nor conflict with a new one.
   */
  readonly used: (caller: FerretId | undefined, ferret: FerretId, requestId: string) => Promise<boolean>;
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

/** The request id a caller gave: its controls carry it with `:<n>` after it. */
const baseOf = (control: PlannedControl): string => control.requestId.slice(0, control.requestId.lastIndexOf(':'));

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
   * The call waiting to hear about a control, by (ferret, request id) — never by request id alone: the runtime ledger scopes
   * ids per session, so two ferrets can each have a request "r1" and neither may hear the other's. ONE waiter per control: a
   * request id that is still live is refused (see `change`), so no two calls ever wait for the same control. Whichever drain
   * settles the control — the call's own, or a turn end that took it first — resolves it ONCE with what actually happened to
   * THAT control, so a receipt is read from the control's own result and never inferred from what is left in the queue.
   */
  readonly #waiting = new Map<string, (outcome: Outcome) => void>();
  /** The controls a drain has taken off the queue and not yet settled, by (ferret, request id): still in flight. */
  readonly #driving = new Map<string, PlannedControl>();
  /** The (ferret, request id) of every call that is inside `change` right now: its id is live until it returns. */
  readonly #calls = new Set<string>();
  /**
   * The end of each ferret's line of drains. ONE DRAIN PER FERRET AT A TIME: a drain takes the queue off, so two at once let a
   * newer model leave the queue while an older one comes back busy (the older one then applies last), and let an effort
   * run after the model it depends on failed in the other drain. A second drain waits here and then reads the queue afresh.
   */
  readonly #lines = new Map<FerretId, Promise<void>>();
  /** Controls discarded with nobody waiting for them: the history is told why (a receipt already said "queued"). */
  readonly #unsaid: Array<{ readonly ferret: FerretId; readonly control: PlannedControl; readonly reason: string }> =
    [];

  constructor(private readonly ports: FerretSettingsPorts) {}

  /**
   * One change, as `caller` (a ferret; nobody for a person), to `target`. Applied now when the pane is at its prompt,
   * queued for the end of the turn when it is not, held for the owner when it is a ferret turning fast mode on.
   * A `requestId` is single-use per ferret: one that is still live (any control of it queued or in flight, or its call
   * still running) or that the runtime ledger already holds (finished or not) is refused, before anything is held, noticed,
   * queued or waited for.
   */
  async change(
    caller: FerretId | undefined,
    target: string,
    change: FerretSettingsChange,
    requestId?: string,
  ): Promise<FerretSettingsReceipt> {
    const ferret = await this.ports.resolve(target);
    if (ferret === undefined) throw new RuntimeControlError('not_found', `no ferret ${target}`);
    if (requestId === undefined) return await this.#change(caller, target, ferret, change, this.ports.newRequestId());
    // A request id that is still live for this ferret is refused HERE, before anything is held, noticed, queued or waited
    // for, so the original is never touched. The id is registered in the same tick, so two calls cannot both pass.
    const call = `${ferret}\u0000${requestId}`;
    if (this.#calls.has(call) || this.#isLive(ferret, requestId))
      throw new RuntimeControlError('invalid', `request id ${requestId} is still in progress; use a new id`);
    this.#calls.add(call);
    try {
      return await this.#change(caller, target, ferret, change, requestId);
    } finally {
      this.#calls.delete(call);
    }
  }

  async #change(
    caller: FerretId | undefined,
    target: string,
    ferret: FerretId,
    change: FerretSettingsChange,
    requestId: string,
  ): Promise<FerretSettingsReceipt> {
    const bundle = bundleRefusal(change);
    if (bundle !== undefined) throw new RuntimeControlError('invalid', bundle);
    const { change: rest, held } = heldSpend(change, caller);
    const controls = controlsOf(rest, requestId, {
      combine: await this.ports.combinesEffort(ferret),
      caller,
    });
    for (const control of controls)
      if (await this.ports.used(caller, ferret, control.requestId))
        throw new RuntimeControlError('invalid', `request id ${requestId} was already used; use a new id`);
    await this.#validate(caller, ferret, controls, held === undefined ? undefined : { action: 'fast', fast: true });

    const told = held === undefined ? true : await this.#hold(ferret, caller);
    const outcomes = await this.#apply(ferret, controls);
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
   * call still waiting for it is never left waiting. One nobody waits for (its call was told "queued" long ago) is
   * noted for the history, which says why it never applied.
   */
  #fold(ferret: FerretId, queue: readonly PlannedControl[], next: PlannedControl): readonly PlannedControl[] {
    const folded = foldControl(queue, next);
    for (const gone of queue) {
      if (folded.includes(gone)) continue;
      const reason = `${wordsOf(changeOf([gone]))} was replaced by a later request (${wordsOf(changeOf([next]))}, from ${who(next.caller)}) before it was applied`;
      this.#discard(ferret, gone, { superseded: reason }, reason);
    }
    return folded;
  }

  /**
   * A control that will never apply: whoever waits for it is told; when nobody does (its call already had a "queued" receipt),
   * the history records why, since that receipt is owed a row.
   */
  #discard(ferret: FerretId, control: PlannedControl, outcome: Outcome, reason: string): void {
    const heard = this.#settle(ferret, control, outcome);
    if (!heard) this.#unsaid.push({ ferret, control, reason });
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
  async #apply(ferret: FerretId, controls: readonly PlannedControl[]): Promise<readonly Outcome[]> {
    const mine: string[] = [];
    const heard = controls.map(
      control =>
        new Promise<Outcome>(resolve => {
          const key = keyOf(ferret, control);
          this.#waiting.set(key, resolve);
          mine.push(key);
        }),
    );
    try {
      for (const control of controls) this.#add(ferret, control);
      await this.#flush();
      for (let round = 0; round < 2 && controls.length > 0; round += 1)
        if ((await this.#drainOnce(ferret, false)) === 0) break;
      // What is still waiting for the pane is queued; what a concurrent drain holds is settled by that drain.
      if (controls.length > 0) for (const held of this.#pending.get(ferret) ?? []) this.#settle(ferret, held, 'queued');
      return await Promise.all(heard);
    } finally {
      for (const key of mine) this.#waiting.delete(key);
    }
  }

  /** Whether any control of this request id is still queued or being driven for the ferret. */
  #isLive(ferret: FerretId, base: string): boolean {
    const queued = this.#pending.get(ferret) ?? [];
    const mine = `${ferret}\u0000`;
    return (
      queued.some(control => baseOf(control) === base) ||
      [...this.#driving].some(([key, control]) => key.startsWith(mine) && baseOf(control) === base)
    );
  }

  /** Tells whoever waits for this control what became of it; false when nobody does (it is the journal's, then). */
  #settle(ferret: FerretId, control: PlannedControl, outcome: Outcome): boolean {
    const key = keyOf(ferret, control);
    const resolve = this.#waiting.get(key);
    if (resolve === undefined) return false;
    this.#waiting.delete(key);
    resolve(outcome);
    return true;
  }

  /** The control is no longer being driven (it is settled, or back in the queue). */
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
    const before = this.#lines.get(ferret) ?? Promise.resolve();
    const turn = before.then(async () => await this.#drainTaken(ferret, tellQueued));
    const end = turn.then(ended, ended);
    this.#lines.set(ferret, end);
    try {
      return await turn;
    } finally {
      if (this.#lines.get(ferret) === end) this.#lines.delete(ferret);
    }
  }

  async #drainTaken(ferret: FerretId, tellQueued: boolean): Promise<number> {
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
      return !this.#settle(ferret, control, 'applied');
    });
    await this.#flush();
    await this.#journalApplied(ferret, unheard);
    if (failure !== undefined) {
      const { at, error } = failure;
      const reason = reasonOf(error);
      // A model that failed fails every control that depends on it, whichever drain would have run it: what is still queued
      // for the model's sake (an effort or a fast switch asked after it was taken) is failed here, not left for a later drain.
      const queued = this.#pending.get(ferret) ?? [];
      const failedModel = taken[at]?.request.action === 'model';
      const dependents = failedModel ? queued.filter(dependsOnModel) : [];
      if (dependents.length > 0)
        this.#pending.set(
          ferret,
          queued.filter(control => !dependsOnModel(control)),
        );
      const lost = [...taken.slice(at), ...dependents].filter((control, offset) => {
        const outcome = offset === 0 ? error : behind(reason);
        this.#idle(ferret, control);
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

/** A drain is over, however it ended: the next one in line starts. */
const ended = (): void => undefined;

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
