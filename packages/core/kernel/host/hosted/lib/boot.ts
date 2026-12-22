import type { Redaction } from '../../../contract/bound.ts';
import type { Manifest } from '../../../manifest/types.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { DoctorLine } from '../../host.ts';
import type { OwnerDeclaration } from './grants.ts';
import { type HostedAdapters, mountTails, type MountedTails, TAILS_DOWN } from './mount.ts';
import { HostedRegistry } from './registry.ts';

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
): HostedAtBoot {
  const options = { adapters, manifests, home, clock, warn: (sentence: string) => log.warn(sentence) };
  const registry = new HostedRegistry();
  const owners = options.manifests.filter(manifest => manifest.tail?.hosts === 'tails');
  const [owner] = owners;
  if (owners.length > 1)
    options.warn(
      `more than one plugin declares it owns \`fyd tails\` (${owners.map(m => m.id).join(', ')}); none starts it`,
    );
  let mounted: MountedTails | undefined;
  if (options.adapters !== undefined && owners.length === 1 && owner !== undefined)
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
  let booted = false;
  let running = false;
  const failed = (error: unknown): void =>
    options.warn(`the Tail host could not start or stop cleanly: ${String(error)}`);
  const reconcile = (): void => {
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
      await mounted?.stop();
    },
    lines: () => {
      const status = mounted?.status();
      if (owner === undefined || (status?.state !== 'parked' && status?.state !== 'restarting')) return [];
      return [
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
