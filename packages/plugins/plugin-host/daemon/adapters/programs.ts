import type { FencedPath, Log, RootHandle } from '@ferretry/kernel/contract';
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
  constructor(
    private readonly root: RootHandle,
    private readonly log: Pick<Log, 'warn'> = { warn: () => {} },
  ) {}

  prepare(): Promise<void> {
    // Cleanup is best effort. Cache a fulfilled preparation even when listing the stale leases fails.
    this.#prepared ??= this.#sweep().catch(error => this.#warn(error));
    return this.#prepared;
  }

  async #sweep(): Promise<void> {
    const base = fenced(this.root, 'runtime/launches');
    await this.root.makeDirectory(base);
    for (const entry of await this.root.entries(base, { strict: true }))
      await this.release(fenced(this.root, `runtime/launches/${entry.name}`));
  }

  async paths(): Promise<ProgramPaths> {
    await this.prepare();
    const cwd = fenced(this.root, `runtime/launches/${randomUUID()}`);
    await this.root.makeDirectory(cwd);
    return { child: CHILD_PROGRAM, cwd };
  }

  async release(cwd: FencedPath): Promise<void> {
    try {
      await this.root.remove(cwd);
    } catch {
      try {
        await this.#open(cwd);
        await this.root.remove(cwd);
      } catch (error) {
        this.#warn(error);
      }
    }
  }

  async #open(path: FencedPath): Promise<void> {
    if ((await this.root.lstat(path))?.kind !== 'directory') return;
    // setMode opens the leaf without following a link; entries also reports links as links.
    await this.root.setMode(path, 0o700);
    for (const entry of await this.root.entries(path, { strict: true }))
      if (entry.kind === 'directory') await this.#open(fenced(this.root, `${path}/${entry.name}`));
  }

  #warn(error: unknown): void {
    this.log.warn('plugin host working folder cleanup failed; continuing with fresh launch folders', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
