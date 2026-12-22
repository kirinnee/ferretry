import type { CompactionHistorySource, CompactionRecord } from '@ferretry/core-ferrets/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { COMPACTION_HISTORY_STATE, KEPT_COMPACTION_ENTRIES, REMINDER_ZONE_STATE } from '../../../contract/index.ts';

/** The kernel never writes over a damaged file (the owner may want to look at it): that write is dropped, others fail. */
const keepDamaged = (error: unknown): void => {
  if (!(error instanceof Error && error.name === 'StoreDamagedError')) throw error;
};

/**
 * How long this daemon's compactions have taken, so an estimate survives a restart. An absent or damaged file is an EMPTY
 * history, never an error: all it costs is that the next estimate says `typical`. Writes are serialized so two sessions
 * finishing at once cannot lose each other's entry.
 */
export function compactionHistory(state: StatePort): CompactionHistorySource {
  let queue: Promise<unknown> = Promise.resolve();
  const entries = async (): Promise<readonly CompactionRecord[]> => {
    const read = await state.read(COMPACTION_HISTORY_STATE).catch(() => undefined);
    return read?.ok === true ? (read.value?.entries ?? []) : [];
  };
  return {
    async durations(harness, model) {
      const ofHarness = (await entries()).filter(entry => entry.harness === harness);
      const ofModel = ofHarness.filter(entry => entry.model === model);
      // A model with fewer than three watched compactions borrows its harness's; the median is over the newest twenty.
      return (model !== undefined && ofModel.length >= 3 ? ofModel : ofHarness)
        .slice(-20)
        .map(entry => entry.durationMs);
    },
    record(entry) {
      const write = queue.then(async () => {
        const kept = [...(await entries()), entry].slice(-KEPT_COMPACTION_ENTRIES);
        await state.write(COMPACTION_HISTORY_STATE, { entries: kept }).catch(keepDamaged);
      });
      queue = write.catch(() => undefined);
      return write;
    },
  };
}

/**
 * The zone of the owner device last in use. Read once, then held; a report that changes nothing writes nothing. A DAMAGED
 * file fails closed: `current()` says "no zone" (the evening reminder stays quiet) until a device reports in this run,
 * because the host's zone would ask at the wrong local hour. No file at all (a fresh install) answers the host's zone.
 */
export function reminderZone(state: StatePort, hostZone: () => string) {
  type Found = { readonly zone: string | undefined; readonly damaged: boolean };
  const read = async (): Promise<Found> => {
    const stored = await state.read(REMINDER_ZONE_STATE).catch(() => undefined);
    if (stored?.ok !== true) return { zone: undefined, damaged: true };
    if (stored.value !== undefined) return { zone: stored.value.timeZone, damaged: false };
    // A narrower file that is damaged reads `ok` with no value, like a missing one: only a file that exists yet yields
    // nothing is damage (and a look that fails is treated as one).
    return { zone: undefined, damaged: (await state.version(REMINDER_ZONE_STATE).catch(() => ({}))) !== undefined };
  };
  let found: Promise<Found> | undefined;
  return {
    async current(): Promise<string | undefined> {
      found ??= read();
      const known = await found;
      return known.zone ?? (known.damaged ? undefined : hostZone());
    },
    async report(zone: string): Promise<void> {
      found ??= read();
      if ((await found).zone === zone) return;
      found = Promise.resolve({ zone, damaged: false });
      await state.write(REMINDER_ZONE_STATE, { timeZone: zone }).catch(keepDamaged);
    },
  };
}
