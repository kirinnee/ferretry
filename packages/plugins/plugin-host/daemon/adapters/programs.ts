import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import { randomUUID } from 'node:crypto';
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
  #prepared: Promise<void> | undefined;
  constructor(private readonly root: RootHandle) {}

  prepare(): Promise<void> {
    this.#prepared ??= this.#sweep();
    return this.#prepared;
  }

  async #sweep(): Promise<void> {
    const base = fenced(this.root, 'runtime/launches');
    await this.root.makeDirectory(base);
    for (const entry of await this.root.entries(base, { strict: true }))
      await this.root.remove(fenced(this.root, `runtime/launches/${entry.name}`));
  }

  async paths(): Promise<ProgramPaths> {
    await this.prepare();
    const cwd = fenced(this.root, `runtime/launches/${randomUUID()}`);
    await this.root.makeDirectory(cwd);
    return { child: CHILD_PROGRAM, cwd };
  }

  async release(cwd: FencedPath): Promise<void> {
    await this.root.remove(cwd);
  }
}
