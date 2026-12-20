import type { PathsPort } from '@ferretry/kernel/contract';

/** Resolve only; never launch a registry program to discover it. An explicit path never falls back to another copy. */
export async function registryAcpProgram(
  paths: Pick<PathsPort, 'which'>,
  program: string,
): Promise<string | undefined> {
  if (!program.startsWith('/')) return await paths.which(program);
  const slash = program.lastIndexOf('/');
  const found = await paths.which(program.slice(slash + 1), {
    directories: [program.slice(0, slash) || '/'],
  });
  return found === program ? found : undefined;
}
