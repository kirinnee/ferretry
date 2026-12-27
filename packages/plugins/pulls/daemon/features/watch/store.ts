import type { Log, StatePort } from '@ferretry/kernel/contract';
import { StoreDamagedError } from '@ferretry/kernel/worker-db';
import { WATCH_STATE, WatchProjectIdSchema, type WatchSnapshot } from '../../../contract/index.ts';

/**
 * `state/pulls/watch/<project>.json`: what the watch last saw, so a change is told once and a restart does not tell it
 * again. It holds PR titles of private repositories, so it goes with the project and with the account that read it.
 * A file that is damaged reads as "never looked": the next look is a silent baseline, never a burst of old news. A file too old for
 * the code to upgrade (a computer that skipped releases) is REPLACED at that next write, since it holds nothing but what GitHub will say again.
 */
export class WatchStore {
  constructor(
    private readonly state: StatePort,
    private readonly log: Log,
  ) {}

  async read(project: string): Promise<WatchSnapshot | undefined> {
    if (!WatchProjectIdSchema.safeParse(project).success) return undefined;
    const read = await this.state.read(WATCH_STATE, project);
    if (!read.ok) {
      this.log.warn('a watch snapshot could not be read; the next look is a baseline', { reason: read.error.reason });
      return undefined;
    }
    return read.value;
  }

  async write(project: string, snapshot: WatchSnapshot): Promise<void> {
    if (!WatchProjectIdSchema.safeParse(project).success) return;
    try {
      await this.state.write(WATCH_STATE, snapshot, project);
    } catch (cause) {
      // Only a file that is too old to upgrade is thrown away; any other refusal (a disk error, a file of a newer Ferretry) stands.
      if (!(cause instanceof StoreDamagedError) || cause.damage.reason !== 'too_old') throw cause;
      this.log.warn('a watch snapshot is too old to read; it is replaced by this look', { project });
      await this.state.remove(WATCH_STATE, project);
      await this.state.write(WATCH_STATE, snapshot, project);
    }
  }

  async remove(project: string): Promise<void> {
    if (!WatchProjectIdSchema.safeParse(project).success) return;
    await this.state.remove(WATCH_STATE, project);
  }

  /** Every project that has a snapshot. */
  async projects(): Promise<readonly string[]> {
    return (await this.state.list(WATCH_STATE)).map(name => name.replace(/\.json$/u, ''));
  }
}
