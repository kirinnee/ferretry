import { codeReferenceRelativePath } from '@ferretry/core-ferrets/contract';
import { refusalNudge } from './command-judge.ts';
import { deletionPaths } from './fy-rm-command.ts';
import { SerialQueue } from './serial-queue.ts';

/** The named hints remembered at once; the oldest is dropped. Never written to disk: a restart may name `fy rm` once more. */
export const FY_RM_HINT_KEEP = 500;
export const FY_RM_NUDGE =
  'Warden declined your last command prompt (it did not run). Use fy rm <paths> to move them to your own work folder’s seven-day trash. If it refuses, use mv <path> somewhere inside the work folder, or ask your lead.';

/** Only Ferrets supplies the folder's ownership; Warden never opens or guesses a work folder. */
export interface FyRmHintPorts {
  folder(ferret: string): Promise<string | undefined>;
  live(): Promise<readonly string[]>;
  fingerprint(command: string): Promise<string>;
}

/** One named hint per exact command and ferret, remembered in memory only (bounded), for a ferret this machine holds live. */
export class FyRmHints {
  private readonly queue = new SerialQueue();
  private readonly told = new Set<string>();
  constructor(private readonly ports: FyRmHintPorts) {}

  hint(ferret: string, command: string | undefined): Promise<string> {
    return this.queue.run(async () => {
      const generic = refusalNudge('delete');
      if (command === undefined) return generic;
      const paths = deletionPaths(command);
      if (paths === undefined) return generic;
      try {
        const folder = await this.ports.folder(ferret);
        if (folder === undefined || !paths.every(path => codeReferenceRelativePath(path, folder) !== null))
          return generic;
        const live = new Set(await this.ports.live());
        if (!live.has(ferret)) return generic;
        const key = `${ferret}\0${await this.ports.fingerprint(command)}`;
        if (this.told.has(key)) return generic;
        this.told.add(key);
        if (this.told.size > FY_RM_HINT_KEEP) this.told.delete(this.told.values().next().value as string);
        return FY_RM_NUDGE;
      } catch {
        // A failed read never invents availability.
        return generic;
      }
    });
  }
}
