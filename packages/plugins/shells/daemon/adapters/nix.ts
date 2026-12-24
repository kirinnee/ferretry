/** `nix`, reached only through the kernel's spawn port (`permissions.spawn: ['nix']`), by the absolute path the locator found. Every call turns on the two
 * experimental features itself, so no user configuration is needed. */
import { err, minutes, seconds } from '@ferretry/std';
import type { SpawnPort } from '@ferretry/kernel/contract';
import type { NixTool } from '../lib/nix-tool.ts';
import type { NixLocator } from '../lib/nix-locator.ts';
import type { Result } from '@ferretry/std';
import {
  lockedRevOf,
  parseDevEnv,
  parseFlakeMetadata,
  parseFlakeMetadataSource,
  type FlakeFacts,
} from '../lib/source.ts';

const FEATURES = ['--extra-experimental-features', 'nix-command flakes'] as const;

/** The last lines of a failure, bounded, for the sentence a person reads. */
const tail = (text: string): string => text.trim().split('\n').slice(-6).join('\n').slice(-600);

export function nixTool(spawn: SpawnPort, locate: NixLocator = async () => 'nix'): NixTool {
  /** One `nix flake metadata`, and the locked facts of its answer (the hash is prefetched when metadata omits it). */
  const ask = async (
    reference: string,
  ): Promise<Result<{ readonly facts: Result<FlakeFacts, string>; readonly stdout: string }, string>> => {
    const result = await spawn.run(await locate(), [...FEATURES, 'flake', 'metadata', '--json', reference], {
      timeout: minutes(2),
    });
    if (result.exitCode !== 0) return err(tail(result.stderr) || 'nix could not read it');
    const source = parseFlakeMetadataSource(result.stdout);
    if (!source.ok) return { ok: true, value: { facts: source, stdout: result.stdout } };
    if (source.value.narHash !== undefined)
      return { ok: true, value: { facts: parseFlakeMetadata(result.stdout), stdout: result.stdout } };
    // Fetch the revision metadata resolved, never the floating input a second time.
    const fetched = await spawn.run(await locate(), [...FEATURES, 'flake', 'prefetch', '--json', source.value.url], {
      timeout: minutes(2),
    });
    if (fetched.exitCode !== 0) return err(tail(fetched.stderr) || 'nix could not fetch it');
    let value: unknown;
    try {
      value = JSON.parse(fetched.stdout);
    } catch {
      return err('nix did not answer in JSON');
    }
    const hash = value !== null && typeof value === 'object' && 'hash' in value ? value.hash : undefined;
    return { ok: true, value: { facts: parseFlakeMetadata(result.stdout, hash), stdout: result.stdout } };
  };

  /**
   * The locked facts of a reference. For `nixpkgs` itself, when it is asked for a package list (`packageList`): its answer
   * names a revision but no address that is pinned by it (the channel tarball), so a SECOND answer is asked for
   * `github:NixOS/nixpkgs/<that revision>` and ITS revision and hash are taken, because that tree is what a build fetches.
   * The second answer must name the same revision, else it is refused. A flake somebody names by hand never takes this path.
   */
  const metadataOf = async (reference: string, packageList: boolean): Promise<Result<FlakeFacts, string>> => {
    try {
      const first = await ask(reference);
      if (!first.ok) return first;
      if (first.value.facts.ok || !packageList) return first.value.facts;
      const rev = lockedRevOf(first.value.stdout);
      if (rev === undefined) return first.value.facts;
      const second = await ask(`github:NixOS/nixpkgs/${rev}`);
      if (!second.ok) return second;
      if (!second.value.facts.ok) return second.value.facts;
      if (second.value.facts.value.rev !== rev)
        return err('nix named another revision the second time, so it cannot be pinned');
      return second.value.facts;
    } catch {
      return err('nix could not be run');
    }
  };

  return {
    async facts() {
      try {
        const path = await locate();
        const result = await spawn.run(path, ['--version'], { timeout: seconds(10) });
        const version = /(\d+\.\d+(?:\.\d+)?[^\s)]*)/u.exec(result.stdout)?.[1];
        if (result.exitCode === 0 && version !== undefined) return { present: true, version, path };
      } catch {
        // not installed: said below
      }
      return {
        present: false,
        consequence: 'ferrets use the tools already on this machine',
        remedy: 'install nix to give each ferret its own shell',
      };
    },

    flakeMetadata: reference => metadataOf(reference, false),

    defaultNixpkgs: () => metadataOf('nixpkgs', true),

    async devEnv(args) {
      try {
        const result = await spawn.run(await locate(), args, { timeout: minutes(30), maxBytes: 16 * 1024 * 1024 });
        if (result.exitCode !== 0) return err(tail(result.stderr) || 'the build failed');
        return parseDevEnv(result.stdout);
      } catch {
        return err('nix could not be run');
      }
    },
  };
}
