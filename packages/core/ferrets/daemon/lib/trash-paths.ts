import type { TrashPathsAnswer } from '../../contract/trash.ts';
import { selectedPath, trashRelative } from './safe-trash.ts';

export interface TrashPathsPorts {
  readonly folder: string;
  inspect(path: string): Promise<string>;
  move(path: string, batch: string, proof: string): Promise<void | 'missing' | 'uncertain'>;
  collect(): Promise<void>;
  prepare(batch: string): Promise<void>;
  batch(): string;
}

/** Preflight each whole selection before moving anything; a restart can only leave already-renamed entries in trash. */
export async function trashPaths(ports: TrashPathsPorts, given: readonly string[]): Promise<TrashPathsAnswer> {
  const moved: { path: string; trash: string }[] = [];
  const refused: { path: string; reason: string }[] = [];
  const uncertain: { path: string; trash: string; reason: string }[] = [];
  const selections: { given: string; path: string; proof: string }[] = [];
  const relative = given.map(path => trashRelative(ports.folder, path));
  for (const [index, path] of relative.entries()) {
    const original = given[index] ?? '';
    if (path === undefined) {
      refused.push({ path: original, reason: 'outside the work folder, or a protected path' });
      continue;
    }
    if (
      relative.some(
        (other, at) => at !== index && other !== undefined && (selectedPath(other, path) || selectedPath(path, other)),
      )
    ) {
      refused.push({ path: original, reason: 'overlapping or repeated selection; name each entry once' });
      continue;
    }
    try {
      selections.push({ given: original, path, proof: await ports.inspect(path) });
    } catch (error) {
      refused.push({ path: original, reason: sentence(error) });
    }
  }
  if (selections.length > 0) {
    const batch = ports.batch();
    await ports.prepare(batch);
    for (const selection of selections) {
      try {
        const outcome = await ports.move(selection.path, batch, selection.proof);
        const retained = { path: selection.given, trash: `${ports.folder}/.fy-trash/${batch}/${selection.path}` };
        if (outcome !== undefined)
          uncertain.push({
            ...retained,
            reason: `${outcome === 'missing' ? 'The selected source is gone and its retained entry could not be found.' : 'The move could not be confirmed.'} Check the batch at ${ports.folder}/.fy-trash/${batch}.`,
          });
        else moved.push(retained);
      } catch (error) {
        refused.push({ path: selection.given, reason: sentence(error) });
      }
    }
  }
  // Old trash can be unreadable or busy. Collection never prevents a fresh move or turns its success into a failure.
  try {
    await ports.collect();
  } catch {
    /* The adapter records each skipped batch. */
  }
  return { moved, refused, ...(uncertain.length === 0 ? {} : { uncertain }) };
}

function sentence(error: unknown): string {
  return error instanceof Error ? error.message : 'could not prove the path safe; nothing else moved';
}
