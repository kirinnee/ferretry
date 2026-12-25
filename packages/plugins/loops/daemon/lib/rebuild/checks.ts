/**
 * WHERE THE CHECKS RUN: a clean checkout of exactly the built commit, in `.fy-checks` INSIDE the try folder, so what the project has
 * installed above it is found and nothing appears in the lead's own folder. How a command is run (as the lead, inside its limits, with a
 * time limit) is today's own adapter; only its place is different.
 */
import type { RootHandle } from '@ferretry/kernel/contract';
import { err } from '@ferretry/std';
import { type HostDeps, commandsAdapter } from '../rounds/adapters.ts';
import type { RoundCommands } from '../rounds/ports.ts';

export const CHECKS_FOLDER = '.fy-checks';

export interface ChecksHost extends Omit<HostDeps, 'work'> {
  /** Ferretry's own worktrees root: every try folder is inside it. */
  readonly worktrees: () => RootHandle;
}

export function checksIn(host: ChecksHost): RoundCommands {
  return {
    reaches: () => true,
    /** `folder` is the try folder. A copy a crash left behind is removed first: one build is checked at a time. */
    open: async (lead, folder, sha) => {
      const root = host.worktrees();
      const base = root.resolve('');
      if (!base.ok || !folder.startsWith(`${base.value}/`)) return err('the loop’s folder is outside its own place');
      const place = `${folder.slice(base.value.length + 1)}/${CHECKS_FOLDER}`;
      const mine = root.resolve(folder.slice(base.value.length + 1));
      const at = root.resolve(place);
      const ignore = root.resolve(`${place}/.gitignore`);
      if (!mine.ok || !at.ok || !ignore.ok) return err('the loop’s folder has no place for its checks');
      try {
        if ((await root.lstat(at.value)) !== undefined) {
          await root.remove(at.value);
          await host.spawn.run('git', ['worktree', 'prune'], { cwd: mine.value, sealed: true });
        }
        // It hides itself too: no builder's `git add -A` and no `git status` ever sees the copy.
        await root.writeText(ignore.value, '*\n');
      } catch (error) {
        return err(`the place for the checks could not be made: ${String(error).slice(0, 200)}`);
      }
      const inside = { resolve: (name: string) => root.resolve(name === '' ? place : `${place}/${name}`) };
      return await commandsAdapter({ ...host, work: () => inside as RootHandle }).open(lead, at.value, sha);
    },
  };
}
