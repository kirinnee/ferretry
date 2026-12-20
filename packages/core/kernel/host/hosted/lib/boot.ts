import type { Redaction } from '../../../contract/bound.ts';
import type { Manifest } from '../../../manifest/types.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { OwnerDeclaration } from './grants.ts';
import { type HostedAdapters, mountTails, type MountedTails } from './mount.ts';
import { HostedRegistry } from './registry.ts';

/** What the host's boot holds of the hosted processes: who may reach which, and the two moments it starts and ends them. */
export interface HostedAtBoot {
  readonly registry: HostedRegistry;
  start(): void;
  stop(): Promise<void>;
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
      stateFolder: `${options.home}/state/tails`,
    });
  return {
    registry,
    start: () => {
      void mounted?.start().catch(error => options.warn(`the Tail host could not start: ${String(error)}`));
    },
    stop: async () => {
      await mounted?.stop();
    },
  };
}
