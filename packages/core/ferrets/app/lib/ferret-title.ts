import type { FerretSummary } from '../../contract/index.ts';
import { displayCallsign } from './callsign.ts';

/** The fields a ferret's two names are made from. */
export type TitledFerret = Pick<FerretSummary, 'id' | 'name' | 'folder' | 'machineFolder' | 'title' | 'titleSource'>;

/** The last segment of a folder path, whichever separator it uses. */
const baseName = (path: string): string =>
  path
    .split(/[\\/]/u)
    .filter(part => part !== '')
    .at(-1) ?? '';

/** The placeholder a start with no task used to be named by: never a title, unless its owner chose it. */
const START_PLACEHOLDER = 'interactive';

/**
 * THE TASK A FERRET WAS GIVEN, or `''` when it has none. Ferrets keeps the task title beside the record (`title`, with
 * `titleSource` saying whether the owner or the conversation chose it); a ferret started without one has none, and its
 * callsign and the `interactive` start placeholder are not tasks — but an `interactive` the owner typed (`titleSource`
 * `owner`) is their title and is kept.
 */
export const ferretTask = (ferret: Pick<FerretSummary, 'title' | 'titleSource'>): string => {
  const task = (ferret.title ?? '').trim();
  return task.toLowerCase() === START_PLACEHOLDER && ferret.titleSource !== 'owner' ? '' : task;
};

/**
 * A ferret's two names. With a task: the task, over the ferret. With none: the folder it works in, the closest thing it
 * has to a subject, over the ferret, else the ferret alone.
 */
export const ferretTitles = (ferret: TitledFerret): { readonly title: string; readonly ferret: string | null } => {
  const callsign = displayCallsign(ferret.name);
  const task = ferretTask(ferret);
  if (task !== '' && task !== callsign) return { title: task, ferret: callsign === '' ? null : callsign };
  const folder = baseName(ferret.folder ?? ferret.machineFolder ?? '');
  if (folder !== '') return { title: folder, ferret: callsign === '' ? null : callsign };
  return { title: callsign || ferret.id, ferret: null };
};

/** The one-line name for a sentence or an accessible label: the title, nothing else. */
export const ferretLabel = (ferret: TitledFerret): string => ferretTitles(ferret).title;
