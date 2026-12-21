import type { HostedProgramFactory } from '../contract/bus/index.ts';
import type { LinkedLaunchHalf, LinkedPanesFactory, LinkRelayDirectoryFactory } from '../contract/host-link.ts';
import type { TailImplementation } from '../contract/kernel.ts';
import type { DaemonImplementation } from '../manifest/implement.ts';

/** What `src/generated/plugins.ts` (written by `scripts/gen/registries.ts`, git-ignored) exports for the daemon entry. */
export interface GeneratedRegistry {
  readonly daemonImplementations: readonly DaemonImplementation[];
  readonly contractHashes?: Readonly<Record<string, { readonly effective: string; readonly member?: string }>>;
  /** The hash of each plugin's client half as this release compiled it (docs/code-plugins.md). */
  readonly clientHalfHashes?: Readonly<Record<string, string>>;
  /** The packages each package consumes. */
  readonly clientConsumes?: Readonly<Record<string, readonly string[]>>;
}

/**
 * What `src/generated/hosted.ts` (the same generator, git-ignored) exports for a hosted process: the program each
 * `<package>/tail/hosted.ts` declares and every plugin's `tail` half. Only a hosted word loads it, so the daemon never does.
 */
export interface GeneratedHosted {
  readonly hostedPrograms: readonly HostedProgramFactory[];
  readonly tailHalves: readonly TailImplementation[];
  /** Readers of the hosted relay directory, for a Tail host linking from another machine (at most one is used). */
  readonly linkRelayDirectories?: readonly LinkRelayDirectoryFactory[];
  /** How each harness builds a launch on a linked machine, and what runs it there (at most one is used). */
  readonly linkedLaunches?: readonly LinkedLaunchHalf[];
  readonly linkedPanes?: readonly LinkedPanesFactory[];
}

/** The registry's per-package answers, as the host asks for them by id (`bootHost`'s options). */
export const pluginBuildFacts = (registry: GeneratedRegistry) => ({
  clientHash: (id: string): string | undefined => registry.clientHalfHashes?.[id],
  clientConsumes: (id: string): readonly string[] | undefined => registry.clientConsumes?.[id],
});
