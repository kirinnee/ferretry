import type { TrashPathsAnswer } from '../../contract/trash.ts';
import { selectedPath, trashRelative } from './safe-trash.ts';

export interface TrashPathsPorts {
  readonly folder: string;
  inspect(path: string): Promise<string>;
  move(path: string, batch: string, proof: string): Promise<void>;
  collect(): Promise<void>;
  prepare(batch: string): Promise<void>;
  batch(): string;
}

/** Preflight each whole selection before moving anything; a restart can only leave already-renamed entries in trash. */
export async function trashPaths(ports: TrashPathsPorts, given: readonly string[]): Promise<TrashPathsAnswer> {
  const moved: { path: string; trash: string }[] = [];
  const refused: { path: string; reason: string }[] = [];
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
  await ports.collect();
  if (selections.length === 0) return { moved, refused };
  const batch = ports.batch();
  await ports.prepare(batch);
  for (const selection of selections) {
    try {
      await ports.move(selection.path, batch, selection.proof);
      moved.push({ path: selection.given, trash: `${ports.folder}/.fy-trash/${batch}/${selection.path}` });
    } catch (error) {
      refused.push({ path: selection.given, reason: sentence(error) });
    }
  }
  return { moved, refused };
}

function sentence(error: unknown): string {
  return error instanceof Error ? error.message : 'could not prove the path safe; nothing else moved';
}
