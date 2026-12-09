/**
 * A FERRET'S ARCHIVE AND REVIVE REACH THE BOARD (PLAN §2.2, §13c). When Ferrets archives or removes a ferret
 * (`ferret.changed` with `change: 'archived'` or `'removed'`), Board archives that ferret's steps (whatever their state)
 * and drops its focus row, in one transaction. When Ferrets revives it (`change: 'revived'`, CORE-21), Board gives back
 * the ferret's still-OPEN steps; its focus stays lost (the ferret sets it again) and its closed steps stay archived.
 * Authority: the ferret id comes from the hook payload, parsed, never from a request; there is no route for this, so a
 * ferret cannot archive another's steps or a person's task. Idempotent: a second call finds nothing to move.
 *
 * `revived` is read as a plain string: the hook's enum gains it with CORE-21, and until then nothing emits it. Any other
 * change, and a payload with no ferret id, does nothing.
 *
 * DECLARED GAP: Ferrets emits `archived` and `revived` nowhere until CORE-21.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { RetentionStore } from './ports.ts';

export interface StepArchiveDeps {
  readonly store: RetentionStore;
  readonly now: () => string;
}

/** The ferret and the change of a `ferret.changed` payload, or `undefined` when either is not there. */
const readChange = (payload: unknown): { readonly ferret: string; readonly change: string } | undefined => {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const { ferret, change } = payload as { readonly ferret?: unknown; readonly change?: unknown };
  const id = FerretIdSchema.safeParse(ferret);
  return id.success && typeof change === 'string' ? { ferret: id.data, change } : undefined;
};

/** The observer of `ferret.changed`: answers the steps it moved (0 for a change it does not act on). */
export const archiveStepsOnFerretArchive =
  (deps: StepArchiveDeps) =>
  async (payload: unknown): Promise<number> => {
    const seen = readChange(payload);
    if (seen === undefined) return 0;
    if (seen.change === 'archived' || seen.change === 'removed')
      return await deps.store.archiveFerretSteps({ ferret: seen.ferret, at: deps.now() });
    if (seen.change === 'revived') return await deps.store.reviveFerretSteps({ ferret: seen.ferret });
    return 0;
  };
