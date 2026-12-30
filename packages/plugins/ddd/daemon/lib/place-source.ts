import type { PlaceSource } from '@ferretry/core-asks/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { ContextsRead } from './contexts-file.ts';
import type { Things } from './things.ts';
import { agreedIn, askForMark, missingFrom, planLinesOf, reviewText, workText } from './words.ts';

/** The contexts of the project a ferret works in. */
export interface ContextFiles {
  /** `folderGone`: there is no file because the ferret's folder itself is not there (so nothing is known of the project). */
  read(ferret: FerretId): Promise<ContextsRead & { readonly file?: string; readonly folderGone?: true }>;
}

/** What ddd adds to a task's plan, to the start of its ferret and to the verbs. It says nothing of a thing nobody named a context for. */
export function dddPlaces(things: Things, files: ContextFiles, binary: string): PlaceSource {
  /** The projects whose missing or unreadable file was told: once each while the daemon runs, never after every verb. */
  const told = new Set<string>();
  return {
    async planLines({ task }) {
      const mark = await things.shown(task);
      return mark === undefined ? [] : planLinesOf(mark);
    },
    async border(thing, reader) {
      const mark = await things.shown(thing);
      if (mark === undefined) return undefined;
      if (reader === 'work') return workText(mark, thing.id, binary);
      // Only what stood in the plan at its yes is agreed: a crossing named later is a finding, and its ferret writes the plan again.
      const plan = await things.planOf(thing.id);
      return reviewText(agreedIn(mark, plan?.agreed === true ? plan.markdown : undefined), thing.id, binary);
    },
    async says({ verb, task, ferret }) {
      if ((verb !== 'triage' && verb !== 'spec') || ferret === undefined) return undefined;
      const mark = await things.shown(task);
      if (mark !== undefined) {
        const plan = verb === 'spec' ? await things.planOf(task.id) : undefined;
        return plan === undefined ? undefined : missingFrom(mark, plan.markdown, task.id, binary);
      }
      const { contexts, notes } = await files.read(ferret as FerretId);
      if (contexts.length > 0) return askForMark(contexts, task.id, verb, binary);
      const project = task.project ?? '';
      if (told.has(project)) return undefined;
      told.add(project);
      return notes[0];
    },
  };
}
