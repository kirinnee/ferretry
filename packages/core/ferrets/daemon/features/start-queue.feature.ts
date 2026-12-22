import { milliseconds } from '@ferretry/std';
import { FERRET_WAKE_KEY, FerretWake, type FerretId } from '../../contract/index.ts';
import { FerretStartQueueFile } from '../../contract/state/start-queue.state.ts';
import { StartLine } from '../lib/ferrets/start-line.ts';
import { START_QUEUE_JOB, StartQueueTick } from '../lib/ferrets/start-queue-tick.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** How often the line looks at the machine: one bounded timer, one start per look. */
const START_QUEUE_EVERY_MS = 5_000;

function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, registry, service, log, ready, storeLoaded } = f;
  const line = new StartLine({
    save: async (ferret, queued) => await kernel.state.write(FerretStartQueueFile, queued, ferret),
    read: async ferret => {
      const read = await kernel.state.read(FerretStartQueueFile, ferret);
      return read.ok ? read.value : undefined;
    },
    remove: async ferret => await kernel.state.remove(FerretStartQueueFile, ferret),
    show: (ferret, waiting) => registry.putQueued(ferret, waiting),
    now: () => kernel.clock.now(),
  });
  service.bindStartLine(line);
  f.late.startLine = line;

  const tick = new StartQueueTick({
    line,
    // The ferrets that may be in the line after a restart: recorded `starting` with no pane. Their files decide.
    candidates: () =>
      registry
        .list()
        .filter(record => record.state === 'starting' && record.handle === undefined && record.machine === undefined)
        .map(record => record.id),
    hold: () => kernel.loop?.machineHold?.(),
    alive: ferret => registry.get(ferret)?.state !== undefined && registry.get(ferret)?.state !== 'stopped',
    release: async ferret => await service.releaseQueued(ferret),
    stop: async (ferret, reason) => await service.stop(ferret, 'now', reason),
    tell: async (lead, ferret, text) => {
      const mailbox = f.hooks.provider(FerretWake, FERRET_WAKE_KEY);
      if (mailbox === 'unavailable') return;
      await mailbox.wake(lead, { key: `start-line-${ferret}`, text });
    },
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
