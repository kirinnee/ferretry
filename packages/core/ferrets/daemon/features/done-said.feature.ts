import { milliseconds } from '@ferretry/std';
import { DoneSaidFiles, FERRET_WAKE_KEY, type FerretId, FerretWake } from '../../contract/index.ts';
import { DoneSaidService } from '../lib/done-said/service.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** The kernel job that looks at the dones whose turn's end nobody reported, and at the last limit. */
export const DONE_SAID_JOB = 'ferrets.done-said';
const DONE_SAID_EVERY_MS = 5_000;

/**
 * A ferret's own `signal done` is kept until its turn is over (`lib/done-said/service.ts` decides). The signals feature hands
 * a done in and retires the ferret, the hook feature reports the turn's end, the over-without-done feature reads the pane.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, hooks, registry } = f;
  const asId = (ferret: string): FerretId => ferret as FerretId;
  const service = new DoneSaidService({
    nowMs: () => kernel.clock.nowMs(),
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    live: ferret => {
      const held = registry.get(asId(ferret));
      return held === undefined || held.state === 'stopped'
        ? undefined
        : { launch: held.launchCount ?? 0, idle: held.state === 'idle' };
    },
    watched: ferret =>
      registry.get(asId(ferret))?.handle !== undefined && f.runnerOf(asId(ferret))?.observe !== undefined,
    noteStarted: async ferret => await f.runnerOf(asId(ferret))?.noteStarted?.(asId(ferret)),
    everyLive: () =>
      registry
        .list()
        .filter(summary => summary.state !== 'stopped')
        .map(summary => summary.id),
    read: async ferret => {
      const read = await kernel.state.read(DoneSaidFiles, ferret);
      return read.ok ? read.value : undefined;
    },
    write: async (ferret, said) => {
      await kernel.state.write(DoneSaidFiles, said, ferret);
    },
    remove: async ferret => {
      await kernel.state.remove(DoneSaidFiles, ferret);
    },
    screen: async ferret => (await f.late.screenOf?.(asId(ferret))) ?? 'unknown',
    turnRuns: async ferret => (await (await f.service.harness(asId(ferret)))?.queueGate?.()) === 'after-turn',
    pending: async ferret => {
      const found = hooks.provider(FerretWake, FERRET_WAKE_KEY);
      // Nobody delivers messages here, so none can wait.
      if (found === 'unavailable') return { pending: 'none', owner: { waits: false } };
      return await found.pendingFor(asId(ferret)).catch(() => ({ pending: 'unknown' as const }));
    },
    finish: async (ferret, message, reason, stands) =>
      (await f.late.finishDone?.(asId(ferret), message, reason, stands)) ?? false,
    show: async (ferret, stands) => await f.late.showDone?.(asId(ferret), stands),
    history: async (ferret, type, data) => await f.appendHistory(asId(ferret), type, data),
    warn: message => f.log.warn(message),
  });
  f.late.doneSaid = service;
  kernel.jobs.add({
    id: DONE_SAID_JOB,
    schedule: { every: milliseconds(DONE_SAID_EVERY_MS) },
    run: async signal => {
      await f.ready();
      if (!signal.aborted) await service.tick();
    },
  });
  return undefined;
}

export default { id: 'done-said', register } satisfies FerretsFeature;
