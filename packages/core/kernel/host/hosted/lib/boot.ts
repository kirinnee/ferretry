import type { Redaction } from '../../../contract/bound.ts';
import type { Manifest } from '../../../manifest/types.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { DoctorLine } from '../../host.ts';
import type { OwnerDeclaration } from './grants.ts';
import { type HostedAdapters, mountTails, type MountedTails, TAILS_DOWN } from './mount.ts';
import { mayRead, type ReadingPlaces } from './reading.ts';
import { HostedRegistry } from './registry.ts';
import { mountWork } from './work.ts';

/** What the host's boot holds of the hosted processes: who may reach which, and the two moments it starts and ends them. */
export interface HostedAtBoot {
  readonly registry: HostedRegistry;
  /** Boot is done: starts the process if its owner is serving. */
  start(): void;
  /** The owner's standing may have changed: starts the process when it serves and has none, stops it when it no longer serves. */
  reconcile(): void;
  stop(): Promise<void>;
  /** The doctor's row while the process is parked (failing) or being started again (a warning); a healthy one has none. */
  lines(): readonly DoctorLine[];
}

/** What the owner's manifest allows its hosted process: the host methods its `tail` half names, and only the permissions they need. */
export function declarationOf(manifest: Manifest): OwnerDeclaration {
  const { permissions, tail } = manifest;
  return {
    ...(tail?.hostMethods === undefined ? {} : { hostMethods: tail.hostMethods }),
    permissions: {
      ...(permissions?.network === undefined ? {} : { network: permissions.network }),
      ...(permissions?.spawn === undefined ? {} : { spawn: permissions.spawn }),
    },
  };
}

/**
 * The Tail host at boot: the plugin whose manifest says `tail.hosts: 'tails'` owns it. With no adapters (a suite that runs no
 * hosted process), no owner, or a second owner of the one word, nothing starts and the registry stays empty, so a port
 * asked for the kind answers `undefined`.
 */
export function hostedAtBoot(
  adapters: HostedAdapters | undefined,
  manifests: readonly Manifest[],
  home: string,
  clock: Clock,
  log: { warn(sentence: string): void },
  redaction: Pick<Redaction, 'read'>,
  /** Whether a plugin is serving NOW (accepted into the graph and running): a plugin that is off, refused or left out owns nothing. */
  serving: (plugin: string) => boolean = () => true,
  /** Where the folders of this machine are that a hosted process must judge as the daemon does. */
  places?: Omit<ReadingPlaces, 'plugin' | 'home'>,
): HostedAtBoot {
  const options = { adapters, manifests, home, clock, warn: (sentence: string) => log.warn(sentence) };
  const registry = new HostedRegistry();
  /** The one plugin whose manifest says it owns `fyd <word>`; none, and a warning, when several do. */
  const ownerOf = (word: string): Manifest | undefined => {
    const owners = options.manifests.filter(manifest => manifest.tail?.hosts === word);
    if (owners.length <= 1) return owners[0];
    options.warn(
      `more than one plugin declares it owns \`fyd ${word}\` (${owners.map(m => m.id).join(', ')}); none starts it`,
    );
    return undefined;
  };
  const owner = ownerOf('tails');
  let mounted: MountedTails | undefined;
  if (options.adapters !== undefined && owner !== undefined)
    mounted = mountTails({
      adapters: options.adapters,
      clock: options.clock,
      owner: owner.id as PluginId,
      declaration: () => declarationOf(owner),
      registry,
      redaction,
      warn: options.warn,
      stateFolder: `${options.home}/state/tails`,
    });
  const worker = ownerOf('work');
  const work =
    options.adapters === undefined || worker === undefined
      ? undefined
      : mountWork({
          adapters: options.adapters,
          clock: options.clock,
          owner: worker.id as PluginId,
          declaration: () => declarationOf(worker),
          registry,
          warn: options.warn,
          ...(places === undefined || !mayRead(worker)
            ? {}
            : { places: { ...places, plugin: worker.id, home: options.home } }),
        });
  let booted = false;
  let running = false;
  const failed = (error: unknown): void =>
    options.warn(`the Tail host could not start or stop cleanly: ${String(error)}`);
  // The Work host is started by a call, never here: this only says whether one may start it.
  const reconcileWork = (): void => {
    if (work === undefined || worker === undefined || !booted) return;
    if (serving(worker.id)) work.allow();
    else
      void work
        .stop()
        .catch((error: unknown) => options.warn(`the Work host could not stop cleanly: ${String(error)}`));
  };
  const reconcile = (): void => {
    reconcileWork();
    if (mounted === undefined || owner === undefined || !booted) return;
    const should = serving(owner.id);
    if (should && !running) {
      running = true;
      void mounted.start().catch(failed);
    } else if (!should && running) {
      running = false;
      void mounted.stop().catch(failed);
    }
  };
  return {
    registry,
    start: () => {
      booted = true;
      reconcile();
    },
    reconcile,
    stop: async () => {
      booted = false;
      running = false;
      await Promise.all([mounted?.stop(), work?.stop()]);
    },
    lines: () => {
      const status = mounted?.status();
      const beside = work?.lines() ?? [];
      if (owner === undefined || (status?.state !== 'parked' && status?.state !== 'restarting')) return beside;
      return [
        ...beside,
        {
          plugin: owner.id,
          state: status.state === 'parked' ? 'fail' : 'warn',
          name: 'replies reader (fyd tails)',
          detail: `It is not running, so ${TAILS_DOWN}. ${status.lastExit?.sentence ?? ''}`.trim(),
          fix: 'It is tried again by itself every few minutes. The terminal of a ferret still shows its replies.',
        },
      ];
    },
  };
}
