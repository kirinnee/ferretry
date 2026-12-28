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
export class ProgramNotThere extends ApiError {
  constructor(
    readonly program: Program,
    message: string,
    /** The folder of one that IS there and is not used: "missing" alone would not be believed. */
    readonly elsewhere?: string,
  ) {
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
      const folders = await trustedFolders(ports, userInfo().username);
      const found = await ports.which(name, { directories: folders.all });
      if (found === undefined)
        throw new ProgramNotThere(
          name,
          `Ferretry's ${name} cannot run: no ${name} program was found outside Ferretry's own folders in a trusted installation. Settings, Computer tools installs ${name}.`,
        );
      if ((await ports.stateHomeHolding(found)) !== undefined)
        throw new ProgramNotThere(name, `Ferretry's ${name} cannot run: the program is inside Ferretry's own folders.`);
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
        throw new ProgramNotThere(name, `GitHub client unavailable: ${name} is not in a trusted installation.`, folder);
      return pinned;
    } catch (error) {
      throw error instanceof ApiError
        ? error
        : new ApiError(403, `Ferretry could not check where the ${name} program is.`, GIT_ACCOUNT_CODES.invalidRequest);
    }
  };

/** What a look for `gh` came to: here, not here (and where one is that Ferretry does not use), or `undefined` when it could not be told. */
export type GhSight = { readonly here: true } | { readonly here: false; readonly elsewhere?: string } | undefined;

/** The same look a run makes, without running anything. */
export const ghSight = (ports: GhLocatorPorts): (() => Promise<GhSight>) => {
  const locate = programsOf(ports);
  return async () => {
    try {
      await locate('gh');
      return { here: true };
    } catch (error) {
      if (!(error instanceof ProgramNotThere)) return undefined;
      return { here: false, ...(error.elsewhere === undefined ? {} : { elsewhere: error.elsewhere }) };
    }
  };
};

/** The `gh` to run and the `PATH` to run it with, or a refusal (a 403 `invalid_request` `ApiError`) saying why there is none. */
export function ghLocator(ports: GhLocatorPorts): () => Promise<GhLaunch> {
  const locate = programsOf(ports);
  return async () => {
    const pinned = await locate('gh');
    const git = await locate('git');
    // Bound git must win over any git beside gh. Never inherit pane/profile/PATH entries.
    const path = [...new Set([dirname(git.program), dirname(pinned.program), '/usr/bin', '/bin'])].join(':');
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
