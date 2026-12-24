/** The Nix boundary used by the service; its process adapter implements this interface. */
import type { Result } from '@ferretry/std';
import type { NixFacts } from '../../contract/index.ts';
import type { FlakeFacts } from './source.ts';

export interface NixTool {
  facts(): Promise<NixFacts>;
  flakeMetadata(reference: string): Promise<Result<FlakeFacts, string>>;
  /**
   * The nixpkgs a package list builds against when none is named: the revision of the default `nixpkgs`, with the hash of the
   * `github:NixOS/nixpkgs/<rev>` tree the build fetches (never the hash of the channel tarball). Only for package lists.
   */
  defaultNixpkgs(): Promise<Result<FlakeFacts, string>>;
  /** Builds the shell and answers its environment. `args` are the arguments after `nix`. */
  devEnv(args: readonly string[]): Promise<Result<Readonly<Record<string, string>>, string>>;
}
