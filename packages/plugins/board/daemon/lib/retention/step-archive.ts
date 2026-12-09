/**
 * A FERRET'S ARCHIVE REACHES THE BOARD (PLAN §2.2, §13c). When Ferrets archives a ferret (`ferret.changed` with
 * `change: 'archived'`), Board archives that ferret's steps (whatever their state) and drops its focus row, in one
 * transaction. Authority: the ferret id comes from the hook payload, parsed, never from a request; there is no route
 * for this, so a ferret cannot archive another's steps or a person's task. Idempotent: a second call finds nothing
 * to archive.
 *
 * DECLARED GAP: the board subscribes to the real hook, but Ferrets emits `archived` nowhere until CORE-21.
 */
import { FerretChangedPayloadSchema } from '@ferretry/core-ferrets/contract';
import type { RetentionStore } from './ports.ts';

export interface StepArchiveDeps {
  readonly store: RetentionStore;
  readonly now: () => string;
}

/** The observer of `ferret.changed`: only an `archived` change does anything; a payload that does not parse is refused. */
export const archiveStepsOnFerretArchive =
  (deps: StepArchiveDeps) =>
  async (payload: unknown): Promise<number> => {
    const parsed = FerretChangedPayloadSchema.safeParse(payload);
    if (!parsed.success || parsed.data.change !== 'archived') return 0;
    return await deps.store.archiveFerretSteps({ ferret: parsed.data.ferret, at: deps.now() });
  };
