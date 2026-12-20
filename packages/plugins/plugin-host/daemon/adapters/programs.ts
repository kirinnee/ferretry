import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import { CHILD_PROGRAM } from '../programs/child-main.ts';
import { fenced } from './roots.ts';

export interface ProgramPaths {
  /** Embedded source passed as an argv value, never a mutable runner file. */
  readonly child: string;
  readonly cwd: FencedPath;
}

/**
 * The host runner comes from the daemon's embedded program, never from disk. Its empty working folder belongs to the
 * daemon; explicit null runtime configs also prevent files in that folder or any ancestor from influencing startup.
 */
export class RuntimePrograms {
  #written: Promise<ProgramPaths> | undefined;
  constructor(private readonly root: RootHandle) {}

  async paths(): Promise<ProgramPaths> {
    this.#written ??= this.#write();
    const program = await this.#written;
    if ((await this.root.entries(program.cwd, { strict: true })).length !== 0)
      throw new Error('the plugin host working folder must be empty');
    return program;
  }

  async #write(): Promise<ProgramPaths> {
    const cwd = fenced(this.root, 'runtime/empty');
    await this.root.makeDirectory(cwd);
    return { child: CHILD_PROGRAM, cwd };
  }
}
