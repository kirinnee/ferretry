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

/** The registry's per-package answers, as the host asks for them by id (`bootHost`'s options). */
export const pluginBuildFacts = (registry: GeneratedRegistry) => ({
  clientHash: (id: string): string | undefined => registry.clientHalfHashes?.[id],
  clientConsumes: (id: string): readonly string[] | undefined => registry.clientConsumes?.[id],
});
