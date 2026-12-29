/**
 * B9 resolves outside the state home, then binds gh to a canonical system installation and file identity.
 * Credential-bearing execution rechecks that binding and uses a fixed minimal child PATH.
 */
import {
  ApiError,
  type BoundProgram,
  isPackageProgramPath,
  type PathsPort,
  trustedFolders,
} from '@ferretry/kernel/contract';
import { dirname } from 'node:path';
import { userInfo } from 'node:os';
import { GIT_ACCOUNT_CODES } from '../../contract/index.ts';
import type { ProgramLocatorPorts, TrustedLaunch } from './program-locator.ts';

export type GhLocatorPorts = ProgramLocatorPorts & Pick<PathsPort, 'bindProgram' | 'home'>;
/** What a `gh` that gets a token is started with: the program, and the `PATH` its own children (`git`, a pager) search. */
export type GhLaunch = TrustedLaunch & { verify(): Promise<boolean>; formatter(): Promise<BoundProgram> };

type Program = 'gh' | 'git' | 'jq' | 'gojq';

/** This computer has no such program that Ferretry's `gh` may use. */
class ProgramNotThere extends ApiError {
  constructor(message: string) {
    super(403, message, GIT_ACCOUNT_CODES.invalidRequest);
  }
}

/** A formatter in the Nix store: `isPackageProgramPath` knows `gh` and `git` only. It counts only once the kernel has bound it. */
const NIX_FORMATTER = /^\/nix\/store\/[^/]+\/bin\/(?:jq|gojq)$/u;

/** One program of the fixed folders, bound to its file; a refusal says why there is none. */
const programsOf =
  (ports: GhLocatorPorts) =>
  async (name: Program): Promise<BoundProgram> => {
    try {
      // The kernel's fixed package and profile folders only. PATH must never select the set of trusted Nix-store packages.
      const real = await trustedFolders(ports, userInfo().username);
      const walk = (globalThis as never as { __walkGh?: string[] }).__walkGh ?? [];
      const folders = { ...real, all: [...walk, ...real.all], nix: [...walk, ...real.nix] };
      const found = await ports.which(name, { directories: folders.all });
      if (found === undefined)
        throw new ProgramNotThere(
          `Ferretry's ${name} cannot run: no ${name} program was found outside Ferretry's own folders in a trusted installation. Settings, Computer tools installs ${name}.`,
        );
      if ((await ports.stateHomeHolding(found)) !== undefined)
        throw new ProgramNotThere(`Ferretry's ${name} cannot run: the program is inside Ferretry's own folders.`);
      const folder = dirname(found);
      const pinned = folders.all.includes(folder) ? await ports.bindProgram(found) : undefined;
      if (
        pinned === undefined ||
        (folders.nix.includes(folder) && !pinned.program.startsWith('/nix/store/')) ||
        (!isPackageProgramPath(pinned.program) &&
          !NIX_FORMATTER.test(pinned.program) &&
          !['/usr/bin', '/bin'].includes(dirname(pinned.program))) ||
        (await ports.stateHomeHolding(pinned.program)) !== undefined
      )
        throw new ProgramNotThere(`GitHub client unavailable: ${name} is not in a trusted installation.`);
      return pinned;
    } catch (error) {
      throw error instanceof ApiError
        ? error
        : new ApiError(403, `Ferretry could not check where the ${name} program is.`, GIT_ACCOUNT_CODES.invalidRequest);
    }
  };

/** The computer's own `gh`, or `undefined` where there is none that is trusted; a look that could not be made throws. */
const hostGhOf = (ports: GhLocatorPorts): (() => Promise<BoundProgram | undefined>) => {
  const locate = programsOf(ports);
  return async () => {
    try {
      return await locate('gh');
    } catch (error) {
      if (error instanceof ProgramNotThere) return undefined;
      throw error;
    }
  };
};

/** Whether the computer has a `gh` of its own that a run would start. Nothing is started to find out. */
export const trustedGh = (ports: GhLocatorPorts): (() => Promise<boolean>) => {
  const host = hostGhOf(ports);
  return async () => (await host()) !== undefined;
};

/**
 * The `gh` to run and the `PATH` to run it with, or a refusal (a 403 `invalid_request` `ApiError`) saying why there is none: the computer's own
 * where it has one that is trusted, else the one Ferretry brings (`own`).
 */
export function ghLocator(
  ports: GhLocatorPorts,
  own: { program(): Promise<Pick<BoundProgram, 'program' | 'verify'>> },
): () => Promise<GhLaunch> {
  const locate = programsOf(ports);
  const host = hostGhOf(ports);
  return async () => {
    const installed = await host();
    const git = await locate('git');
    const pinned = installed ?? (await own.program());
    // Bound git must win over any git beside gh. Never inherit pane/profile/PATH entries. The folder of OUR `gh` is never searched: a ferret can
    // write there, and a `git` it put beside `gh` would be handed the token.
    const beside = installed === undefined ? [] : [dirname(installed.program)];
    const path = [...new Set([dirname(git.program), ...beside, '/usr/bin', '/bin'])].join(':');
    return {
      program: pinned.program,
      path,
      verify: async () => (await pinned.verify()) && (await git.verify()),
      formatter: async () => {
        for (const name of ['jq', 'gojq'] as const) {
          try {
            return await locate(name);
          } catch {
            /* Try the other fixed-prefix formatter. */
          }
        }
        throw new ApiError(
          403,
          'GitHub formatter unavailable: `gh --jq` needs jq, and this computer has none that Ferretry uses. Leave --jq out and read the JSON as it comes. Settings, Computer tools installs jq.',
          GIT_ACCOUNT_CODES.invalidRequest,
        );
      },
    };
  };
}
