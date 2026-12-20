/**
 * The generated command registry, as the shell consumes it (§7.5).
 *
 * `src/generated/commands.ts` is written by `scripts/gen/registries.ts` and exports `registry`. The generator is
 * the only place that imports a plugin's `manifest.ts` or `cli/index.ts` by path (`context-imports`); the shell
 * sees only this shape, so a plugin added to the workspace adds a line to the generated file and edits nothing here.
 *
 * Every entry carries its manifest's {@link ManifestFacts} as data and its manifest only as a loader: routing, help,
 * `--version` and the client's guard run from the facts, and only the plugin whose verb runs is imported (`facts.ts`
 * says why).
 */
import type { CliImplementation, Manifest } from '@ferretry/kernel/manifest';
import type { ManifestFacts } from './facts.ts';

/**
 * A half built for one manifest. `CliImplementation<M>` is not assignable to `CliImplementation<Manifest>` (its `build`
 * takes a `CliContext<M>`), so the registry holds them as `any` and the shell reads only `skeleton` and `build`.
 */
// biome-ignore lint/suspicious/noExplicitAny: variance of the leaf's CliImplementation<M>
export type AnyCliImplementation = CliImplementation<any>;

export interface RegistryEntry {
  /** The plugin id (`board`), also the first word of its noun. */
  readonly id: string;
  /** What the shell reads from the manifest, as data: verbs, routes and words are known without loading anything. */
  readonly facts: ManifestFacts;
  /** The effective contract hash compiled into this `fy` (§9.6). Compared with the daemon's before every call. */
  readonly contract: string;
  /** Loads the manifest itself. Lazy: importing one evaluates every contract it names. */
  manifest(): Promise<Manifest>;
  /** Loads the `cli/` half. Lazy, so a verb loads only the plugin it runs. */
  load(): Promise<AnyCliImplementation>;
}

/**
 * The Kernel as this `fy` was built: its manifest's facts (its routes, `GET /v1/glossary` among them) and its effective
 * contract hash. It has no `cli/` half, so it is not a {@link RegistryEntry}; the guard still needs its hash, because a
 * core package that differs blocks everything (§9.6).
 */
export interface KernelEntry {
  readonly facts: ManifestFacts;
  readonly contract: string;
  /** Loads the Kernel's manifest itself, for the check that the facts are what it declares. */
  manifest(): Promise<Manifest>;
}

export interface CommandRegistry {
  readonly kernel: KernelEntry;
  readonly plugins: readonly RegistryEntry[];
  /**
   * The command words of Runtimes' own harnesses (`claude`, `codex`) this `fy` was built with: what `machine install` names.
   * Written by the generator from Runtimes' contract, because the shell imports no plugin by hand.
   */
  readonly harnessCommands: readonly string[];
}

/** Every plugin's manifest, for the few shell verbs that read more than the facts (`plugin show`). */
export const manifestsOf = async (registry: CommandRegistry): Promise<ReadonlyMap<string, Manifest>> =>
  new Map(await Promise.all(registry.plugins.map(async entry => [entry.id, await entry.manifest()] as const)));
