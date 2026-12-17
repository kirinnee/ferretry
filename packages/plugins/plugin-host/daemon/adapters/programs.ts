import type { RootHandle } from '@ferretry/kernel/contract';
import { CHILD_PROGRAM } from '../programs/child-main.ts';
import { EVAL_PROGRAM } from '../programs/eval-manifest.ts';
import { fenced } from './roots.ts';

export interface ProgramPaths {
  readonly evaluate: string;
  readonly child: string;
}

/**
 * The two small programs Bun runs for plugins (reading a manifest, hosting a daemon half). A compiled daemon has no source
 * to run, so it writes their text into its own private state folder, once per start, and names the files to Bun. They are
 * this plugin's own code, never a plugin's: nothing a plugin wrote is ever written here.
 */
export class RuntimePrograms {
  #written: Promise<ProgramPaths> | undefined;
  constructor(private readonly root: RootHandle) {}

  paths(): Promise<ProgramPaths> {
    this.#written ??= this.#write();
    return this.#written;
  }

  async #write(): Promise<ProgramPaths> {
    const evaluate = fenced(this.root, 'runtime/eval-manifest.mjs');
    const child = fenced(this.root, 'runtime/child-main.mjs');
    await this.root.writeText(evaluate, EVAL_PROGRAM);
    await this.root.writeText(child, CHILD_PROGRAM);
    return { evaluate, child };
  }
}
