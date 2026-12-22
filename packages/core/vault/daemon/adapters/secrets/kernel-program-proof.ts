import type { PathsPort } from '@ferretry/kernel/contract';
import type { ProgramProof, ProvenProgram } from '../../lib/secrets/limits.ts';

/**
 * PROVING WHICH FILE A COMMAND IS, with the kernel's own program binding (`kernel.paths.bindProgram`): the file and every
 * canonical ancestor must be root-owned and not writable by this daemon's account, and its canonical name must keep the
 * name asked for. A bare name is looked up on the DAEMON's own PATH (never the caller's, which a caller may set), an
 * absolute path is bound as given; nothing is executed. A user-writable file, a link into one, a worktree or a temporary
 * folder is refused, so it is `undefined` here and a secret with a program limit is not handed to it.
 */
export class KernelProgramProof implements ProgramProof {
  constructor(private readonly paths: Pick<PathsPort, 'which' | 'bindProgram'>) {}

  async prove(program: string): Promise<ProvenProgram | undefined> {
    try {
      const absolute = program.startsWith('/') ? program : await this.paths.which(program);
      if (absolute === undefined || !absolute.startsWith('/')) return undefined;
      const bound = await this.paths.bindProgram(absolute);
      // A script's runtime is not the caller's program: never drop its fixed entry point into a plain Node proof.
      return bound === undefined || (bound.args?.length ?? 0) !== 0
        ? undefined
        : { path: bound.program, verify: () => bound.verify() };
    } catch {
      return undefined;
    }
  }
}
