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
export const FINISH_BLOCKING = 'Finish blocking';
export const BLOCK_NOTE =
  'Blocking stops this publisher’s code plugins at once and refuses new ones. That includes a tool that carries a code plugin. Skills and other tools are not affected. You can unblock any time.';

/** What a publisher-wide action covers: only the machines this browser is paired with. */
export function scopeLine(machineNames: readonly string[]): string {
  const names = machineNames.map(revealHidden);
  return names.length === 0
    ? 'This covers only the machines this browser is paired with, and there are none.'
    : `This covers only the machines this browser is paired with: ${names.join(' and ')}.`;
}

/** The machines that could not be read, so what they hold is not in the list. Empty when every one answered. */
export function uncheckedLine(machineNames: readonly string[]): string {
  if (machineNames.length === 0) return '';
  const names = machineNames.map(revealHidden).join(' and ');
  return `Could not check ${names}, so what ${machineNames.length === 1 ? 'it holds is' : 'they hold is'} not listed here.`;
}

/** How one machine fared when an act was done on each in turn. */
export interface MachineOutcome {
  readonly machine: string;
  readonly done: boolean;
  /** Why it did not, in a plain sentence. */
  readonly sentence?: string;
  /** It answered, but this many code plugins could not be stopped (or let go) there. */
  readonly incomplete?: number;
}

const plugins = (count: number): string => `${count} ${count === 1 ? 'plugin' : 'plugins'}`;

/** A machine that took a block but could not stop every plugin: not blocked yet, and what to do about it. */
export const incompleteLine = (machineName: string, count: number): string =>
  `Not fully blocked on ${revealHidden(machineName)}: ${plugins(count)} could not be stopped. Finish blocking asks it again, and it tries again when it starts.`;

/** Does `act` on each machine in turn and goes on past one that fails, so one machine never stops the rest. */
export async function actOnEach<M extends { readonly name: string }>(
  machines: readonly M[],
  act: (machine: M) => Promise<number | void>,
  say: (error: unknown) => string,
): Promise<readonly MachineOutcome[]> {
  const outcomes: MachineOutcome[] = [];
  for (const machine of machines) {
    try {
      const incomplete = await act(machine);
      outcomes.push({
        machine: machine.name,
        done: true,
        ...(typeof incomplete === 'number' && incomplete > 0 ? { incomplete } : {}),
      });
    } catch (error) {
      outcomes.push({ machine: machine.name, done: false, sentence: say(error) });
    }
  }
  return outcomes;
}

/** One line per machine: "Blocked on Laptop." or "Could not block on Box: …". */
export function outcomeLines(verb: 'block' | 'unblock', outcomes: readonly MachineOutcome[]): readonly string[] {
  return outcomes.map(outcome =>
    outcome.done && outcome.incomplete !== undefined
      ? verb === 'block'
        ? incompleteLine(outcome.machine, outcome.incomplete)
        : `Unblocked on ${revealHidden(outcome.machine)}, but ${plugins(outcome.incomplete)} could not be let go. It tries again when the machine starts.`
      : outcome.done
        ? `${verb === 'block' ? 'Blocked' : 'Unblocked'} on ${revealHidden(outcome.machine)}.`
        : `Could not ${verb} on ${revealHidden(outcome.machine)}: ${outcome.sentence ?? 'it did not answer'}`,
  );
}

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

/** "Plugins from studio-box are blocked on this machine." / "...on laptop and box." */
export function blockedLine(label: string, machineNames: readonly string[], several: boolean): string {
  if (machineNames.length === 0) return '';
  const where = several ? machineNames.map(revealHidden).join(' and ') : 'this machine';
  return `Plugins from ${label} are blocked on ${where}.`;
}
