import { milliseconds } from '@ferretry/std';
import { FERRET_WAKE_KEY, FerretWake, type FerretId } from '../../contract/index.ts';
import { FerretStartQueueFile } from '../../contract/state/start-queue.state.ts';
import { StartLine } from '../lib/ferrets/start-line.ts';
import { cancelledNotice, type LeadState, START_QUEUE_JOB, StartQueueTick } from '../lib/ferrets/start-queue-tick.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** How often the line looks at the machine: one bounded timer, one start per look. */
const START_QUEUE_EVERY_MS = 5_000;

function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, registry, service, log, ready, storeLoaded } = f;
  /** Where a waiting ferret's lead stands: a decided end is not a crash (a crash comes back with a revive or a reboot's auto-resume). */
  const leadState = (lead: FerretId): LeadState => {
    const record = registry.get(lead);
    if (record === undefined) return 'ended';
    if (record.state !== 'stopped') return 'alive';
    const cause = record.cause?.kind;
    return cause === undefined || cause === 'stopped' || cause === 'completed' || cause === 'clean_exit'
      ? 'ended'
      : 'down';
  };
  /** The nearest one above a lead that is up: each step is the record's own lead; a loop ends the walk. */
  const leadAbove = (lead: FerretId): FerretId | undefined => {
    const seen = new Set<FerretId>([lead]);
    let next = registry.get(lead)?.parent;
    while (next !== undefined && !seen.has(next)) {
      if (leadState(next) === 'alive') return next;
      seen.add(next);
      next = registry.get(next)?.parent;
    }
    return undefined;
  };
  const tellLead = async (lead: FerretId, ferret: FerretId, text: string): Promise<void> => {
    const mailbox = f.hooks.provider(FerretWake, FERRET_WAKE_KEY);
    if (mailbox === 'unavailable') return;
    await mailbox.wake(lead, { key: `start-line-${ferret}`, text });
  };
  const line = new StartLine({
    save: async (ferret, queued) => await kernel.state.write(FerretStartQueueFile, queued, ferret),
    read: async ferret => {
      const read = await kernel.state.read(FerretStartQueueFile, ferret);
      // A damaged file throws (the line stops that ferret); an absent one is just not waiting.
      if (!read.ok) throw new Error('the waiting request could not be read');
      return read.value;
    },
    remove: async ferret => await kernel.state.remove(FerretStartQueueFile, ferret),
    show: (ferret, waiting) => registry.putQueued(ferret, waiting),
    now: () => kernel.clock.now(),
    // A stop took it out of the line: its lead (when still up) hears it never started.
    cancelled: (ferret, left) => {
      const lead = left.parent;
      if (lead === undefined || leadState(lead) !== 'alive') return;
      const name = registry.get(ferret)?.name ?? ferret;
      void tellLead(lead, ferret, cancelledNotice(name, left, kernel.clock.nowMs())).catch(() => undefined);
    },
  });
  service.bindStartLine(line);
  f.late.startLine = line;

  const tick = new StartQueueTick({
    line,
    // The ferrets that may be in the line after a restart: recorded `starting`. Their queue files decide which are.
    candidates: () =>
      registry
        .list()
        .filter(summary => summary.state === 'starting')
        .map(summary => summary.id),
    hold: () => kernel.loop?.machineHold?.(),
    leadState,
    leadAbove,
    leadBy: async (ferret, lead) => await service.leadQueuedBy(ferret, lead),
    release: async ferret => await service.releaseQueued(ferret),
    stop: async (ferret, reason) => await service.stop(ferret, 'now', reason),
    tell: tellLead,
    nameOf: ferret => registry.get(ferret as FerretId)?.name,
    nowMs: () => kernel.clock.nowMs(),
    log,
  });
  kernel.jobs.add({
    id: START_QUEUE_JOB,
    schedule: { every: milliseconds(START_QUEUE_EVERY_MS) },
    run: async signal => {
      await ready();
      await storeLoaded.catch(() => undefined);
      if (signal.aborted) return;
      await tick.run(signal);
    },
  });
  return undefined;
}

export default { id: 'start-queue', register } satisfies FerretsFeature;
