import { codeReferenceRelativePath } from '@ferretry/core-ferrets/contract';
import { refusalNudge } from './command-judge.ts';
import { deletionPaths } from './fy-rm-command.ts';
import type { MachineMembersStore } from './machine-notices.ts';
import { SerialQueue } from './serial-queue.ts';

export const FY_RM_HINT_REF = 'warden:fy-rm-hints';
export const FY_RM_NUDGE =
  'Warden declined your last command prompt (it did not run). Use fy rm <paths> to move them to your own work folder’s seven-day trash. If it refuses, use mv <path> somewhere inside the work folder, or ask your lead.';

/** Only Ferrets supplies the folder's ownership; Warden never opens or guesses a work folder. */
export interface FyRmHintPorts {
  folder(ferret: string): Promise<string | undefined>;
  live(): Promise<readonly string[]>;
  fingerprint(command: string): Promise<string>;
  readonly memory: MachineMembersStore;
}

/** One named hint per exact command and ferret. Persist the claim before returning a hint to the existing nudge path. */
export class FyRmHints {
  private readonly queue = new SerialQueue();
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
        const memory = await this.ports.memory.read();
        const fingerprint = await this.ports.fingerprint(command);
        if (memory[ferret]?.includes(fingerprint) === true) return generic;
        const next = Object.fromEntries(Object.entries(memory).filter(([id]) => live.has(id)));
        await this.ports.memory.write({ ...next, [ferret]: [...(memory[ferret] ?? []), fingerprint] });
        return FY_RM_NUDGE;
      } catch {
        // Failed reads and failed claims never invent availability or repeat the named hint after a restart.
        return generic;
      }
    });
  }
}
