import { join } from 'node:path';
import { KEPT_TOOLS_FILE, KEPT_TOOLS_PREFIX } from '@ferretry/core-ferrets/contract';
import { readdir, removeMarkedFolder } from '../host/fs.ts';
import type { FerretChange } from './prune-ended-panes.ts';

/** How often what an ended ferret left behind is looked for: only what a stop this daemon did not see can be there. */
export const KEPT_TOOLS_EVERY_MS = 5 * 60_000;

/**
 * What a project's own tools left in memory for a ferret's next command (docs/project-tools.md) goes with the ferret. At once when it
 * stops, by whatever hand, or is deleted; and on a timer for one that ended while no daemon ran. Only a ferret THIS daemon knows to
 * be stopped, or was just told is gone: another daemon of the same person keeps its ferrets' folders beside ours. Taking it from a
 * ferret that is just starting again costs one load of the folder, nothing else.
 */
export class KeptTools {
  constructor(
    private readonly runtimeDirectory: () => string,
    private readonly summary: (ferret: string) => Promise<{ readonly state: string } | undefined>,
  ) {}

  /** `ferrets.changed`, as it came. */
  async changed(change: FerretChange): Promise<void> {
    if (change.gone === true || (change.state === 'stopped' && (await this.stopped(change.ferret))))
      await this.drop(change.ferret);
  }

  /** Every folder here whose ferret has stopped. */
  async sweep(): Promise<void> {
    const names = await readdir(this.runtimeDirectory()).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.startsWith(KEPT_TOOLS_PREFIX)) continue;
      const ferret = name.slice(KEPT_TOOLS_PREFIX.length);
      if (await this.stopped(ferret)) await this.drop(ferret);
    }
  }

  /** Asked afresh at the moment of acting; a ferret that cannot be read has not stopped. */
  private async stopped(ferret: string): Promise<boolean> {
    return (await this.summary(ferret).catch(() => undefined))?.state === 'stopped';
  }

  private async drop(ferret: string): Promise<void> {
    // The shell part keeps nothing for an id that is no plain name, so there is no folder to look for either.
    if (!/^[A-Za-z0-9_-]+$/u.test(ferret)) return;
    await removeMarkedFolder(join(this.runtimeDirectory(), `${KEPT_TOOLS_PREFIX}${ferret}`), KEPT_TOOLS_FILE);
  }
}
