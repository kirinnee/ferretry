import type { RootHandle } from '@ferretry/kernel/contract';
import { CHILD_PROGRAM } from '../programs/child-main.ts';
import { fenced } from './roots.ts';

export interface ProgramPaths {
  readonly child: string;
}

/**
 * The one small program Bun runs for plugins (hosting a daemon half). A compiled daemon has no source to run, so it writes
 * the program's text into its own private state folder, once per start, and names the file to Bun. It is this plugin's own
 * code, never a plugin's: nothing a plugin wrote is ever written here. (A manifest is read by no program at all: see
 * `lib/manifest-source.ts`.)
 */
export class RuntimePrograms {
  #written: Promise<ProgramPaths> | undefined;
  constructor(private readonly root: RootHandle) {}

  paths(): Promise<ProgramPaths> {
    this.#written ??= this.#write();
    return this.#written;
  }

  async #write(): Promise<ProgramPaths> {
    const child = fenced(this.root, 'runtime/child-main.mjs');
    await this.root.writeText(child, CHILD_PROGRAM);
    return { child };
  }
}
