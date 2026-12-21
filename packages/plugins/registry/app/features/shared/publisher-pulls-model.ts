/**
 * What the person reads and what happens when they remove everything a publisher gave them, or block that publisher.
 * Plain sentences; the removal itself is always the ordinary uninstall, one install at a time.
 */
import { type RegistryInstall, type RegistryInstallRemoved, revealHidden } from '../../../contract/wire/index.ts';
import { registryItemKindLabel } from '../../../contract/words.ts';

export const REMOVE_EVERYTHING = 'Remove everything from it';
export const BLOCK_PUBLISHER = 'Block this publisher';
export const UNBLOCK_PUBLISHER = 'Unblock this publisher';
export const NOTHING_TO_REMOVE = 'You have nothing installed from this publisher.';
export const REMOVE_EVERYTHING_NOTE =
  'Each one is removed the ordinary way: only the files it wrote, checked by hash. A file you edited is left alone and named. Secrets you mapped stay. No passkey is needed.';
export const BLOCK_NOTE =
  'Blocking stops this publisher’s code plugins at once and refuses new ones. Skills and tools are not affected. You can unblock any time.';

/** One thing a publisher gave this person, on one of their machines. */
export interface PulledInstall<M extends { readonly name: string } = { readonly name: string }> {
  readonly machine: M;
  readonly install: RegistryInstall;
}

const nameOf = (install: RegistryInstall): string => revealHidden(install.provenance.name);

/** "pdf-merge · Skill on this machine" (the machine is named when there are several). */
export function pulledLine(item: PulledInstall, several: boolean): string {
  const kind = registryItemKindLabel(item.install.provenance.kind);
  return `${nameOf(item.install)} · ${kind} on ${several ? revealHidden(item.machine.name) : 'this machine'}`;
}

export const removeEverythingQuestion = (label: string, count: number): string =>
  `Remove ${count} ${count === 1 ? 'item' : 'items'} from ${label}?`;

export interface RemovedEverything {
  readonly removed: number;
  /** What the ordinary uninstall said: for example, a file you edited that was left alone. */
  readonly notes: readonly string[];
  /** One sentence for each that did not go, and why. */
  readonly failures: readonly string[];
}

/** Removes each one the ordinary way, one after another, and goes on past one that fails. */
export async function removeEverything<M extends { readonly name: string }>(
  items: readonly PulledInstall<M>[],
  several: boolean,
  remove: (item: PulledInstall<M>) => Promise<RegistryInstallRemoved>,
  say: (error: unknown) => string,
): Promise<RemovedEverything> {
  let removed = 0;
  const notes: string[] = [];
  const failures: string[] = [];
  for (const item of items) {
    try {
      const done = await remove(item);
      removed += 1;
      for (const note of done.notes ?? []) notes.push(`${pulledLine(item, several)}: ${note}`);
    } catch (error) {
      failures.push(`${pulledLine(item, several)}: ${say(error)}`);
    }
  }
  return { removed, notes, failures };
}

export const removedEverythingSentence = (label: string, done: RemovedEverything): string =>
  done.removed === 0
    ? `Nothing was removed from ${label}.`
    : `Removed ${done.removed} ${done.removed === 1 ? 'item' : 'items'} from ${label}.`;

/** "Plugins from kirin-box are blocked on this machine." / "...on laptop and box." */
export function blockedLine(label: string, machineNames: readonly string[], several: boolean): string {
  if (machineNames.length === 0) return '';
  const where = several ? machineNames.map(revealHidden).join(' and ') : 'this machine';
  return `Plugins from ${label} are blocked on ${where}.`;
}
