import { isSharedSecretRoot, type SessionFileIndexEntry } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, SpawnBudget } from '@ferretry/kernel/contract';
import type { SecretPathBase } from '@ferretry/std';
import { kernelBrowser, type ReadingKernel } from '../folders/adapter.ts';
import { visibilityOf } from '../folders/fence.ts';
import { deviceOf, ProjectFolderRefused } from './build.ts';
import { IndexCacheBusy } from './cache.ts';
import { answeredByLooks, Judge, parentOf } from './judge.ts';
import { type FolderPins, kernelPins } from './pins.ts';

/** How long the look at the names of one answer, or at the folders on the way to one file, may take. */
const LOOK_MS = 5_000;

/** Git's own folder, which no list names: the daemon does not show it either, whoever names it. */
const inGitFolder = (path: string): boolean => path.split('/').some(part => part.toLowerCase() === '.git');

/** The names one answer wants to show. */
interface Named {
  readonly paths: readonly string[];
  /** Folders the answer names beside them (the largest ones, the nested worktrees). */
  readonly folders: readonly string[];
  readonly showHidden: boolean;
  /** How many files are wanted: once so many have passed, the rest of `paths` is not looked at. */
  readonly atMost: number;
}

/** What of them may be shown, in the same order. */
interface Shown {
  readonly files: readonly SessionFileIndexEntry[];
  readonly folders: ReadonlySet<string>;
}

/** The look at every name an answer carries, whoever listed them. */
export type LookAtNames = (project: string, named: Named) => Promise<Shown>;

/** A budget of {@link LOOK_MS} that starts now. */
export function lookBudget(clock: Pick<KernelPorts['clock'], 'nowMs'>): SpawnBudget {
  const end = clock.nowMs() + LOOK_MS;
  return { expired: () => clock.nowMs() >= end, remainingMs: () => Math.max(0, end - clock.nowMs()) };
}

async function shownIn(pins: FolderPins, budget: SpawnBudget, project: string, named: Named): Promise<Shown> {
  const held = await pins.project(project);
  if (!held.ok && held.reason === 'spent') throw new IndexCacheBusy();
  if (!held.ok) throw new ProjectFolderRefused(held.reason === 'private' ? 'private' : 'unavailable');
  const { root } = held;
  try {
    if (isSharedSecretRoot(root.rootReal.split('/').filter(Boolean).join('/')))
      throw new ProjectFolderRefused('private');
    const device = await deviceOf(root, '');
    if (device === undefined) throw new ProjectFolderRefused('unavailable');
    const base: SecretPathBase | undefined =
      pins.home === undefined ? undefined : { root: root.rootReal, home: pins.home };
    const judge = new Judge(pins, device, budget);
    const wanted = named.paths.filter(path => {
      if (inGitFolder(path)) return false;
      const visibility = visibilityOf(path, base);
      return visibility === 'plain' || (visibility === 'hidden' && named.showHidden);
    });
    /** What the time did not reach was not judged: the answer is "busy, try again", never a list that keeps quiet about it. */
    const passes = async (folder: string): Promise<boolean> => {
      const verdict = await judge.dir(root, folder);
      if (verdict === 'spent') throw new IndexCacheBusy();
      return verdict === 'ok';
    };
    const files: SessionFileIndexEntry[] = [];
    const probe = answeredByLooks(root, judge).probe();
    try {
      for (let from = 0; from < wanted.length && files.length < named.atMost; from += named.atMost) {
        const names = wanted.slice(from, from + named.atMost);
        // Together: the folders are looked at several at once, and a name no folder's look settled is asked of the disk.
        const kinds = await probe.classify(names, budget);
        if (kinds.length < names.length) throw new IndexCacheBusy();
        for (const [at, path] of names.entries())
          if (kinds[at] === 'file' && (await passes(parentOf(path))))
            files.push({ path, name: path.split('/').at(-1) ?? '' });
      }
    } finally {
      await probe.close();
    }
    const folders = new Set<string>();
    for (const folder of named.folders)
      if (!inGitFolder(folder) && visibilityOf(folder, base) !== 'secret' && (await passes(folder)))
        folders.add(folder);
    return { files: files.slice(0, named.atMost), folders };
  } finally {
    await root.close().catch(() => undefined);
  }
}

/**
 * THE DAEMON'S OWN LOOK at the names of one answer, on the disk as it is NOW and through a folder it holds itself: every
 * folder on the way is judged by the one privacy policy, every name by the one secret-name rule, and a name that is no plain
 * file there any more is left out. The list may be a minute old and another program's, so nothing of it is shown, and nothing
 * of a search is counted, that has not passed here. A name left out is not mentioned.
 */
export const lookAtNames =
  (kernel: ReadingKernel & Pick<KernelPorts, 'clock'>): LookAtNames =>
  async (project, named) => {
    const budget = lookBudget(kernel.clock);
    const pins = await kernelPins(kernel, kernelBrowser(kernel))(budget);
    return await shownIn(pins, budget, project, named);
  };
