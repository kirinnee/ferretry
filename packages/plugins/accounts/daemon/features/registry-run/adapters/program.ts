import type { PathsPort } from '@ferretry/kernel/contract';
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

export async function locateProgram(name: string, ports: ProgramPorts): Promise<RegistryProgram | undefined> {
  try {
    const folders: string[] = [];
    for (const folder of (ports.daemonPath() ?? '').split(':')) {
      if (!folder.startsWith('/') || folders.includes(folder)) continue;
      if ((await ports.stateHomeHolding(folder)) === undefined) folders.push(folder);
    }
    const found = await ports.which(name, { directories: folders });
    if (found === undefined || !found.startsWith('/') || (await ports.stateHomeHolding(found)) !== undefined)
      return undefined;
    if (name === 'docker') {
      // A native executable (no npm entry point): its canonical file, bound by identity, outside the state home.
      const native = await ports.bindProgram(found);
      if (native === undefined || (await ports.stateHomeHolding(native.program)) !== undefined) return undefined;
      return {
        path: native.program,
        args: native.args ?? [],
        searchPath: '',
        verify: async () => await native.verify(),
      };
    }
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
