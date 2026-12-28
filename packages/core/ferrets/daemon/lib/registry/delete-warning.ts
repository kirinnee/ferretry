import type { AsksApiV2, RaiseInput } from '@ferretry/core-asks/contract/v2';
import { RaiseKeySchema, reconcileOneOff } from '@ferretry/core-asks/contract/v2';
import { type Duration, type Instant, instantFromEpochMs } from '@ferretry/std';
import { FERRET_TALK_STAYS, type Log, type RetentionCandidate } from '@ferretry/kernel/contract';
import type { DeleteWarningState } from '../../../contract/index.ts';

/** How long the owner has, from the moment the notice is out, before the first ferret goes. */
export const DELETE_WARNING_MS = 7 * 24 * 60 * 60_000;
/** How many due ferrets are counted for the notice; past it the notice says "more than". */
export const DELETE_WARNING_COUNT = 1_000;
/** The notices of this home's warning, one key per telling. */
export const DELETE_WARNING_KEY = 'ferrets.delete-warning';

const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

export interface DeleteWarningDeps {
  /** What was written, `undefined` when nothing was, and a rejection when it cannot be read (then nothing is deleted). */
  readonly read: () => Promise<DeleteWarningState | undefined>;
  /** Writes the step; `undefined` forgets the warning (the setting is off, or nothing is due any more). */
  readonly write: (state: DeleteWarningState | undefined) => Promise<void>;
  readonly due: (cutoff: Instant, limit: number) => Promise<readonly RetentionCandidate[]>;
  readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'raise' | 'close'>;
  readonly nowMs: () => number;
  readonly log: Pick<Log, 'info'>;
}

/** An age as a person says it: whole days, else hours. */
function ageWords(ms: number): string {
  const [count, unit] = ms % DAY_MS === 0 ? [ms / DAY_MS, 'day'] : [Math.round(ms / HOUR_MS), 'hour'];
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`;
}

/** The notice: what is due, that it never ran before, when it begins, and where to stop it. */
export function deleteWarningInput(count: number, afterMs: number): RaiseInput {
  const many = count > DELETE_WARNING_COUNT;
  const ferrets = many
    ? `More than ${String(DELETE_WARNING_COUNT)} ferrets are`
    : count === 1
      ? '1 ferret is'
      : `${String(count)} ferrets are`;
  const age = ageWords(afterMs);
  return {
    kind: 'notice',
    title: `${ferrets} due to be deleted`,
    why: `Deleting starts 7 days after this notice. ${count === 1 ? 'It' : 'They'} stopped more than ${age} ago.`,
    context: [
      `Your setting deletes a stopped ferret after ${age}. It never worked until now, so old ferrets have piled up.`,
      'Nothing is deleted for 7 days. After that the setting works as you wrote it, without asking again.',
      FERRET_TALK_STAYS,
    ].join('\n'),
    howToResolve:
      'To delete them: do nothing. To keep them: set deleteAfter to off for ferret in config/retention.yaml, or tell a ferret to do it. A longer time works too: then you are told again.',
    urgency: 2,
    about: { kind: 'machine' },
    raisedBy: 'daemon',
  };
}

/**
 * THE BRAKE on deleting ferrets BY AGE (`deleteAfter`), asked on every pass of the retention runner; `fy purge` never asks it.
 *
 * The first pass that finds ferrets due deletes nothing: it tells the owner once and begins a week later. Until it has begun, a setting
 * that is switched off, or a home with nothing due any more, ends the warning; a CHANGED age is told afresh, with a week of its own. A
 * notice that cannot be raised, and a step that cannot be read or written, delete nothing. Once begun, the setting works as written.
 */
export class DeleteWarning {
  /** The last step read or written, so a pass costs no file: `undefined` until the first look. */
  #known: { readonly state: DeleteWarningState | undefined } | undefined;

  constructor(private readonly deps: DeleteWarningDeps) {}

  /** Whether the runner may delete by `deleteAfter` now. `undefined` is a setting that is off. */
  async mayDelete(deleteAfter: Duration | undefined): Promise<boolean> {
    this.#known ??= { state: await this.deps.read() };
    const { state } = this.#known;
    if (state?.step === 'begun') return deleteAfter !== undefined;
    if (deleteAfter === undefined) return await this.#forget(state);
    const afterMs = deleteAfter as number;
    const nowMs = this.deps.nowMs();
    const due = await this.#due(nowMs - afterMs);
    if (due === 0) return await this.#forget(state);
    if (state?.step !== 'told' || state.afterMs !== afterMs) return await this.#tell(due, afterMs, nowMs);
    if (nowMs < state.startsAtMs) return false;
    await this.#write({ step: 'begun' });
    await this.#notice(undefined).catch(() => undefined);
    this.deps.log.info('deleting ferrets by age begins: the week the owner was given is over', { due, afterMs });
    return true;
  }

  /** What is due by its own time: a purge a crash left half done is listed whatever its age, and is no news. */
  async #due(cutoffMs: number): Promise<number> {
    const found = await this.deps.due(instantFromEpochMs(cutoffMs), DELETE_WARNING_COUNT + 1);
    return found.filter(each => Date.parse(each.due) <= cutoffMs).length;
  }

  /** Always answers `false`: telling is never the pass that deletes. */
  async #tell(due: number, afterMs: number, nowMs: number): Promise<false> {
    const startsAtMs = nowMs + DELETE_WARNING_MS;
    await this.#write({ step: 'telling', afterMs, startsAtMs });
    await this.#notice({
      key: RaiseKeySchema.parse(`${DELETE_WARNING_KEY}:${String(startsAtMs)}`),
      input: deleteWarningInput(due, afterMs),
    });
    await this.#write({ step: 'told', afterMs, startsAtMs });
    this.deps.log.info('ferrets are due to be deleted by age: the owner was told, nothing goes for a week', {
      due,
      afterMs,
    });
    return false;
  }

  async #forget(state: DeleteWarningState | undefined): Promise<false> {
    if (state === undefined) return false;
    await this.#notice(undefined);
    await this.#write(undefined);
    return false;
  }

  /** Makes the one open notice be this one: an older one is withdrawn, `undefined` leaves none. */
  async #notice(desired: { readonly key: string; readonly input: RaiseInput } | undefined): Promise<void> {
    await reconcileOneOff(
      this.deps.asks,
      DELETE_WARNING_KEY,
      key => (key.startsWith(`${DELETE_WARNING_KEY}:`) ? DELETE_WARNING_KEY : undefined),
      desired,
    );
  }

  async #write(state: DeleteWarningState | undefined): Promise<void> {
    // Forgotten first: a write that fails half way is read again from the file.
    this.#known = undefined;
    await this.deps.write(state);
    this.#known = { state };
  }
}
