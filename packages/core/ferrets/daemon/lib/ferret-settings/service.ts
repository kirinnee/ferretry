/**
 * A ferret changing its own settings: the model, the effort and fast mode it runs on.
 *
 * THIS SERVICE ADDS ONE THING TO THE RUNTIME CONTROL: what to do when the ferret asking is in the middle of a turn. The
 * runtime control types `/model` into the ferret's pane and so refuses a busy one (`busy`) — right for a person at a
 * screen, wrong for a ferret that asks FROM INSIDE its own turn, whose pane is busy by definition. A busy refusal is
 * therefore QUEUED here, and the queue is applied when that turn ends (`turnEnded`, driven by the ferret's
 * `working → idle` change). The caller is told, in the receipt, that it "applies after this turn": it was neither refused
 * nor typed into a busy pane.
 *
 * NO NEW AUTHORITY. Who may change whose ferret is the runtime control's own rule (a ferret reaches itself and its
 * helpers, never its lead; a person reaches any). It is asked at queue time (`check`) and asked again at apply time,
 * as the same caller, so a ferret that lost its reach in between applies nothing.
 *
 * REFUSALS ARE THE HARNESS'S OWN WORDS. A change the harness cannot express (a model it does not list, a level the model
 * does not take, a fast mode it does not have) is refused before it is queued, with the catalog's reason, so a queued
 * change is one that can be applied.
 */
import { type FerretId, RuntimeControlError, type RuntimeControlRequest } from '../../../contract/index.ts';
import type { FerretSettingsChange, FerretSettingsReceipt } from '../../../contract/ferret-settings.ts';
import { changeOf, controlsOf, foldControl, type PlannedControl, wordsOf } from './plan.ts';

/** How often a turn end finds the pane not yet at its prompt and waits for it, and how long between looks. */
export const TURN_END_ATTEMPTS = 5;
export const TURN_END_RETRY_MS = 1_000;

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
  readonly journal: (ferret: FerretId, event: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
  readonly newRequestId: () => string;
  readonly sleep: (ms: number) => Promise<void>;
  readonly warn: (
    message: string,
    fields: Readonly<Record<string, string | number | boolean | null | undefined>>,
  ) => void;
}

/** What waits for a ferret's turn to end, and who asked (the caller it is applied as). */
interface Pending {
  readonly caller: FerretId | undefined;
  readonly controls: readonly PlannedControl[];
}

const who = (caller: FerretId | undefined): string => caller ?? 'a person';

/** The words a refusal carries, for the journal. */
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : 'it could not be applied');

export class FerretSettingsService {
  readonly #pending = new Map<FerretId, Pending>();

  constructor(private readonly ports: FerretSettingsPorts) {}

  /**
   * One change, as `caller` (a ferret; nobody for a person), to `target`. Applied now when the pane is at its prompt,
   * queued for the end of the turn when it is not. `requestId` makes a retried call one change.
   */
  async change(
    caller: FerretId | undefined,
    target: string,
    change: FerretSettingsChange,
    requestId?: string,
  ): Promise<FerretSettingsReceipt> {
    const ferret = await this.ports.resolve(target);
    if (ferret === undefined) throw new RuntimeControlError('not_found', `no ferret ${target}`);
    const controls = controlsOf(change, requestId ?? this.ports.newRequestId());
    const left = await this.#applyNow(caller, ferret, controls);
    if (left.length === 0)
      return {
        ferret,
        outcome: 'applied',
        change: changeOf(controls),
        summary: `Applied to ${target}: ${wordsOf(changeOf(controls))}.`,
      };
    // Busy. Asked of the harness BEFORE it is queued: a change it would refuse is refused now, in its own words.
    for (const control of left) await this.ports.check(caller, ferret, control.request);
    const held = this.#pending.get(ferret);
    this.#pending.set(ferret, {
      caller,
      controls: left.reduce<readonly PlannedControl[]>(foldControl, held?.controls ?? []),
    });
    const queued = changeOf(left);
    return {
      ferret,
      outcome: 'queued',
      change: queued,
      summary: `Queued for ${target}: ${wordsOf(queued)}. It applies after this turn.`,
    };
  }

  /**
   * The ferret's turn ended: apply what it asked for during it. Taken off the queue FIRST, so a second signal for the
   * same turn (the turn watch can say it twice) finds nothing and types nothing: one change, one receipt.
   */
  async turnEnded(ferret: FerretId): Promise<void> {
    const taken = this.#pending.get(ferret);
    if (taken === undefined) return;
    this.#pending.delete(ferret);
    let left = taken.controls;
    for (let attempt = 0; attempt < TURN_END_ATTEMPTS; attempt += 1) {
      try {
        left = await this.#applyNow(taken.caller, ferret, left);
      } catch (error) {
        await this.#failed(ferret, taken, left, error);
        return;
      }
      if (left.length === 0) {
        await this.ports.journal(ferret, 'control.settings_applied', {
          queued: true,
          change: changeOf(taken.controls),
          by: who(taken.caller),
        });
        return;
      }
      if (attempt < TURN_END_ATTEMPTS - 1) await this.ports.sleep(TURN_END_RETRY_MS);
    }
    // The pane never reached its prompt in time (the turn watch can say "ended" a moment early): keep what is left for the
    // next turn end, under anything asked since.
    const asked = this.#pending.get(ferret);
    this.#pending.set(ferret, {
      caller: asked?.caller ?? taken.caller,
      controls: (asked?.controls ?? []).reduce<readonly PlannedControl[]>(foldControl, left),
    });
  }

  /** The ferret stopped or is gone: what waited for it waits for nothing. */
  dropped(ferret: FerretId): void {
    this.#pending.delete(ferret);
  }

  /**
   * A ferret's state changed (`ferret.changed`): `idle` is a turn that ended, `stopped` is a queue that goes with the ferret.
   * Any `idle`, not only `working → idle`: the turn watch can miss a turn that began, and a ferret with nothing queued
   * makes this a no-op.
   */
  async observed(change: { readonly ferret: FerretId; readonly state: string }): Promise<void> {
    if (change.state === 'stopped') this.dropped(change.ferret);
    else if (change.state === 'idle') await this.turnEnded(change.ferret);
  }

  /**
   * Applies controls in order until the pane says it is busy; answers what is LEFT. A refusal that is not "busy" ends the
   * run and throws as the runtime control worded it.
   */
  async #applyNow(
    caller: FerretId | undefined,
    ferret: FerretId,
    controls: readonly PlannedControl[],
  ): Promise<readonly PlannedControl[]> {
    for (const [index, control] of controls.entries()) {
      try {
        await this.ports.control(caller, ferret, control.request, control.requestId);
      } catch (error) {
        if (error instanceof RuntimeControlError && error.failure === 'busy') return controls.slice(index);
        throw error;
      }
    }
    return [];
  }

  async #failed(ferret: FerretId, taken: Pending, left: readonly PlannedControl[], error: unknown): Promise<void> {
    const reason = reasonOf(error);
    this.ports.warn('a queued ferret settings change could not be applied', { ferret, reason });
    await this.ports.journal(ferret, 'control.settings_failed', {
      queued: true,
      change: changeOf(left.length === 0 ? taken.controls : left),
      by: who(taken.caller),
      reason,
    });
  }
}
