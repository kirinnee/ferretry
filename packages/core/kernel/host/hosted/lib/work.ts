import type { ProcessInstance } from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { DoctorLine } from '../../host.ts';
import { PARKED_RETRY_MS } from './budget.ts';
import type { OwnerDeclaration } from './grants.ts';
import { hostedKindForWord } from './kinds.ts';
import type { HostedAdapters } from './mount.ts';
import { OnDemandHost } from './on-demand.ts';
import { encodePlaces, READING_ENVIRONMENT, type ReadingPlaces } from './reading.ts';
import type { HostedRegistry } from './registry.ts';
import { HostedSupervisor } from './supervisor.ts';

/** What a person loses while the Work host is down. */
const WORK_DOWN = 'a project shows only part of its files';

export interface MountedWork {
  /** The owner is serving: a call may start the process. Nothing is started here. */
  allow(): void;
  /** Ends it, and no call starts it until {@link allow}. */
  stop(): Promise<void>;
  /** The doctor's row while it is parked or being started again; one that is up, or simply not needed, has none. */
  lines(): readonly DoctorLine[];
}

/**
 * Mounts the Work host (`fyd work`): long work a plugin hands out of the daemon, so that the daemon's own memory stays small
 * and it never stands still for it. It keeps nothing on disk and runs only while it is used ({@link OnDemandHost}).
 */
export function mountWork(options: {
  readonly adapters: HostedAdapters;
  readonly clock: Clock;
  readonly owner: PluginId;
  readonly declaration: () => OwnerDeclaration;
  readonly registry: HostedRegistry;
  /** The places it judges folders by; absent, it reads none. */
  readonly places?: ReadingPlaces;
  readonly warn: (sentence: string) => void;
}): MountedWork | undefined {
  const kind = hostedKindForWord('work');
  if (kind?.onDemand === undefined) return undefined;
  const supervisor = new HostedSupervisor({
    kind,
    owner: options.owner,
    instance: 'main' as ProcessInstance,
    build: options.adapters.build,
    clock: options.clock,
    spawn: options.adapters.spawn,
    planFor: options.adapters.planner(
      kind,
      options.places === undefined
        ? {}
        : { ...options.adapters.tools, [READING_ENVIRONMENT]: encodePlaces(options.places) },
    ),
    declaration: options.declaration,
    onState: state => {
      const why = supervisor.status().lastExit?.sentence ?? '';
      if (state === 'restarting')
        options.warn(`the Work host (fyd ${kind.word}) ended and is started again. ${why}`.trim());
      if (state === 'parked')
        options.warn(
          `the Work host (fyd ${kind.word}) keeps ending, so ${WORK_DOWN}; it is tried again in ${PARKED_RETRY_MS / 60_000} minutes. ${why}`.trim(),
        );
      options.registry.notify(kind.kind, state);
      host.moved(state);
    },
  });
  const host = new OnDemandHost(supervisor, options.clock, kind.onDemand, error =>
    options.warn(`the Work host could not stop cleanly: ${String(error)}`),
  );
  options.registry.register(kind.kind, options.owner, host);
  return {
    allow: () => host.allow(),
    stop: () => host.stop(),
    lines: () => {
      const { state, lastExit } = host.status();
      if (state !== 'parked' && state !== 'restarting') return [];
      return [
        {
          plugin: options.owner,
          state: state === 'parked' ? 'fail' : 'warn',
          name: 'long work beside the daemon (fyd work)',
          detail: `It is not running, so ${WORK_DOWN}. ${lastExit?.sentence ?? ''}`.trim(),
          fix: 'It is tried again by itself every few minutes. Chats are not touched by it.',
        },
      ];
    },
  };
}
