import type { BuildHash, ProcessInstance } from '../../../contract/bus/index.ts';
import type { Redaction } from '../../../contract/bound.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { OwnerDeclaration } from './grants.ts';
import { type HostedKind, hostedKindForWord } from './kinds.ts';
import { MASK_METHOD, maskHandler } from './mask-handler.ts';
import type { HostedRegistry } from './registry.ts';
import { HostedSupervisor, type HostedSpawn, type SupervisorOptions } from './supervisor.ts';

/** The environment name the Tail host's state folder travels in (`FYD_HOSTED_` + `STATE`: the program reads `STATE`). */
export const TAILS_STATE_ENVIRONMENT = 'FYD_HOSTED_STATE';
/** The environment name the harness homes the Tail host may read travel in: a JSON list of absolute folders (the program reads `ROOTS`). */
export const TAILS_ROOTS_ENVIRONMENT = 'FYD_HOSTED_ROOTS';

/** What the host's composition supplies to run the hosted kinds: the real launcher and the facts of this program. */
export interface HostedAdapters {
  readonly spawn: HostedSpawn;
  /**
   * How a launch of `kind` is planned (the program to start, its slice and scope, the sealed base environment a hosted child gets,
   * never the daemon's own) with `environment` added to that base.
   */
  readonly planner: (kind: HostedKind, environment: Readonly<Record<string, string>>) => SupervisorOptions['planFor'];
  /** The hash of the program started: this build of `fyd`. */
  readonly build: BuildHash;
  /** The harness homes the Tail host may read transcripts from: a file beneath none of them is never opened. */
  readonly transcriptRoots: readonly string[];
  /** Makes the state folder `0700` (and its parents), or says why not. */
  readonly makeFolder: (path: string) => Promise<void>;
}

export interface MountedTails {
  /** Starts the process; a start that fails is the supervisor's to count and retry, never a boot failure. */
  start(): Promise<void>;
  /** Drains and ends it. */
  stop(): Promise<void>;
}

/**
 * Mounts the Tail host: the kernel starts `fyd tails` in its slice at boot and supervises it, and the plugin that
 * declared a `tail` half (its OWNER) reaches it through the read-only hosted port. The state folder is the host's own
 * (`<home>/state/tails`), made `0700` here, and named to the process by one environment variable.
 */
export function mountTails(options: {
  readonly adapters: HostedAdapters;
  readonly clock: Clock;
  readonly owner: PluginId;
  readonly declaration: () => OwnerDeclaration;
  readonly registry: HostedRegistry;
  readonly stateFolder: string;
  /** What the process asks the daemon to mask for it (`redaction.mask`). */
  readonly redaction: Pick<Redaction, 'read'>;
}): MountedTails | undefined {
  const kind = hostedKindForWord('tails');
  if (kind === undefined) return undefined;
  const { adapters } = options;
  const planFor = adapters.planner(kind, {
    [TAILS_STATE_ENVIRONMENT]: options.stateFolder,
    [TAILS_ROOTS_ENVIRONMENT]: JSON.stringify(adapters.transcriptRoots),
  });
  const supervisor = new HostedSupervisor({
    kind,
    owner: options.owner,
    instance: 'main' as ProcessInstance,
    build: adapters.build,
    clock: options.clock,
    spawn: adapters.spawn,
    planFor: async launched => {
      // Folder failures are launch failures too: the supervisor retries them with its crash budget and backoff.
      await adapters.makeFolder(options.stateFolder);
      return await planFor(launched);
    },
    declaration: options.declaration,
    methods: { 'redaction.mask': MASK_METHOD },
    handlers: { 'redaction.mask': maskHandler(options.redaction) },
    onState: state => options.registry.notify(kind.kind, state),
  });
  options.registry.register(kind.kind, options.owner, supervisor);
  return {
    start: () => supervisor.start(),
    stop: () => supervisor.stop(),
  };
}
