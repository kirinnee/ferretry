import type { PathsPort } from '@ferretry/kernel/contract';
import { DOCKER_SIGN_IN_WORDS } from '../../../../contract/docker-sign-in.ts';
import type { RegistryProgram } from '../lib/service.ts';

/**
 * Which `npm` or `docker` runs with a token (W3-3a): the real one, never a file in the state home (a ferret can rewrite a
 * shim there). The daemon's `PATH` is searched without any state-home folder, the answer is bound to its file identity by
 * the kernel (`bindProgram`), and the same identity is checked again at the last moment before the program runs. Nothing
 * is executed to find out. Not found, in the state home or not provable: `undefined`, and the run says nothing ran.
 */
export type ProgramPorts = Pick<PathsPort, 'which' | 'bindProgram' | 'stateHomeHolding'> & {
  readonly daemonPath: () => string | undefined;
};

/** The kernel's lookup and binding as the program lookups take them, the daemon's own search path included. */
export function programPorts(kernel: {
  readonly paths: Pick<PathsPort, 'which' | 'bindProgram' | 'stateHomeHolding'>;
  readonly hostFacts: { launchGuard(): { readonly searchPath: string | undefined } };
}): ProgramPorts {
  return {
    daemonPath: () => kernel.hostFacts.launchGuard().searchPath,
    which: (name, options) => kernel.paths.which(name, options),
    stateHomeHolding: path => kernel.paths.stateHomeHolding(path),
    bindProgram: (path, options) => kernel.paths.bindProgram(path, options),
  };
}

/** The words when the plain docker client behind a Nix wrapper is there but cannot be trusted: no fallback to the wrapper. */
export const plainClientRefusal = (client: string): string =>
  `The plain docker client in this Nix package (${client}) is not a root-owned file in root-owned folders, so nothing ran, and Ferretry does not fall back to the package's wrapper. Install your system's docker client package (on Ubuntu: docker.io) and put it first on Ferretry’s path.`;

/** `/nix/store/<one package folder>/bin/docker`, the package folder being a Nix hash and a name: nothing else is a Nix wrapper's place. */
const NIX_WRAPPER = /^\/nix\/store\/([0-9a-df-np-sv-z]{32}-[A-Za-z0-9+._?=-]+)\/bin\/docker$/u;

/** The daemon's search path with every state-home folder left out. */
async function searchFolders(ports: ProgramPorts): Promise<string[]> {
  const folders: string[] = [];
  for (const folder of (ports.daemonPath() ?? '').split(':')) {
    if (!folder.startsWith('/') || folders.includes(folder)) continue;
    if ((await ports.stateHomeHolding(folder)) === undefined) folders.push(folder);
  }
  return folders;
}

/** What the docker lookup answers: a program, the sentence of a refusal (nothing ran, no fallback), or nothing found. */
export type DockerLookup = RegistryProgram | { readonly refusal: string } | undefined;

/**
 * Which `docker` runs with a login. Today's lookup (the first `docker` on the daemon's own search path, bound by identity,
 * outside the state home), with ONE addition decided by LOCATION alone, never by reading, guessing or running a wrapper: when
 * that docker's canonical file is exactly `/nix/store/<one package folder>/bin/docker` and the SAME folder holds
 * `libexec/docker/docker` as a regular file (no link anywhere on its way), the plain client is the program, bound by the same
 * rules (root-owned file and folders, identity re-checked). A client that is there but cannot be bound refuses; a missing
 * client, a link, another folder or a look-alike leaves today's lookup as it was.
 */
export async function locateDocker(ports: ProgramPorts): Promise<DockerLookup> {
  try {
    const found = await ports.which('docker', { directories: await searchFolders(ports) });
    if (found === undefined || !found.startsWith('/') || (await ports.stateHomeHolding(found)) !== undefined)
      return undefined;
    // A native executable (no npm entry point): its canonical file, bound by identity, outside the state home.
    const native = await ports.bindProgram(found);
    if (native === undefined || (await ports.stateHomeHolding(native.program)) !== undefined) return undefined;
    const wrapper = NIX_WRAPPER.exec(native.program);
    if (wrapper !== null) {
      const client = `/nix/store/${wrapper[1] as string}/libexec/docker/docker`;
      let plain: Awaited<ReturnType<ProgramPorts['bindProgram']>>;
      try {
        // Only a MISSING client answers nothing here; a client that fails the trust rules throws, and is refused.
        plain = await ports.bindProgram(client, { requireProof: true });
      } catch {
        return { refusal: plainClientRefusal(client) };
      }
      if (plain?.program === client && (await ports.stateHomeHolding(client)) === undefined)
        return { path: client, args: plain.args ?? [], searchPath: '', verify: async () => await plain.verify() };
    }
    return {
      path: native.program,
      args: native.args ?? [],
      searchPath: '',
      verify: async () => await native.verify(),
    };
  } catch {
    return undefined;
  }
}

/** What the screen says about the docker that would run, found without starting anything. */
export async function dockerProgramView(
  ports: ProgramPorts,
): Promise<{ readonly found: true; readonly path: string } | { readonly found: false; readonly why: string }> {
  const lookup = await locateDocker(ports);
  if (lookup === undefined) return { found: false, why: DOCKER_SIGN_IN_WORDS.noDocker };
  if ('refusal' in lookup) return { found: false, why: lookup.refusal };
  return { found: true, path: lookup.path };
}

export async function locateProgram(name: string, ports: ProgramPorts): Promise<RegistryProgram | undefined> {
  try {
    if (name === 'docker') {
      const lookup = await locateDocker(ports);
      return lookup === undefined || 'refusal' in lookup ? undefined : lookup;
    }
    const folders = await searchFolders(ports);
    const found = await ports.which(name, { directories: folders });
    if (found === undefined || !found.startsWith('/') || (await ports.stateHomeHolding(found)) !== undefined)
      return undefined;
    const bound = await ports.bindProgram(found, { npmScript: true });
    if (
      bound === undefined ||
      !bound.program.endsWith('/node') ||
      bound.args?.length !== 1 ||
      (await ports.stateHomeHolding(bound.program)) !== undefined
    )
      return undefined;
    for (const arg of bound.args) {
      if (!arg.startsWith('/') || (await ports.stateHomeHolding(arg)) !== undefined) return undefined;
    }
    const home = bound.program.slice(0, bound.program.lastIndexOf('/')) || '/';
    return {
      path: bound.program,
      args: bound.args,
      searchPath: (folders.includes(home) ? folders : [home, ...folders]).join(':'),
      verify: async () => await bound.verify(),
    };
  } catch {
    return undefined;
  }
}
