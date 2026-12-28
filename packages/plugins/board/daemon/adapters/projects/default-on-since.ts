import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { DefaultOnFile } from '../../../contract/default-on-file.ts';
import type { DefaultOnMoment } from '../../lib/projects/ports.ts';

/**
 * Since when a board nobody switched is on, on this machine (`state/board/default-on.json`): the first start that knows the default
 * writes its own moment down, and every later one reads it. A file that cannot be read or written counts as "since this start": a ferret
 * that already ran is then told nothing, and the file is left as it is. Never rejects.
 */
export class DefaultOnSince implements DefaultOnMoment {
  private readonly thisStart: string;
  private known: Promise<string> | undefined;

  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, DefaultOnFile>,
    clock: { now(): string },
    private readonly diagnostics: { readonly warn: (message: string) => void },
  ) {
    this.thisStart = clock.now();
  }

  since(): Promise<string> {
    this.known ??= this.load();
    return this.known;
  }

  private async load(): Promise<string> {
    try {
      const held = await this.state.update(
        this.file,
        current => current ?? { format: 1 as const, since: this.thisStart as DefaultOnFile['since'] },
      );
      if (held.ok) return held.value.since;
      this.diagnostics.warn(`the file that says since when boards are on by default is damaged: ${held.error.reason}`);
    } catch (error) {
      this.diagnostics.warn(
        `the file that says since when boards are on by default cannot be written: ${String(error)}`,
      );
    }
    return this.thisStart;
  }
}
