import { CONTEXT_WORD_LIMITS } from './limits.ts';

/** The file a word list lives in; one per area. */
export const UL_FILE_NAME = 'UL.yaml';

/**
 * Where a project's own docs keep area lists, relative to the project root.
 * A fixed list on purpose: the reader never crawls a repository.
 */
export const ROOT_DOC_PLACES: readonly string[] = ['docs', 'docs/standards', 'docs/domain'];

const segments = (path: string): string[] => path.split('/').filter(part => part !== '' && part !== '.');

/** `folder` is inside `root` (both absolute, forward slashes), `root` itself included. */
const within = (root: readonly string[], folder: readonly string[]): boolean =>
  root.length <= folder.length && root.every((part, index) => folder[index] === part);

/**
 * The files to look for, nearest first and no more than a bound: every folder
 * on the way up from the folder a ferret works in to the project root, then the
 * root's docs places. Pure path work; it opens nothing and a folder outside the
 * root gives nothing (a ferret there gets no words of this project).
 */
export function wordFilePlaces(workFolder: string, projectRoot: string): readonly string[] {
  const root = segments(projectRoot);
  const folder = segments(workFolder);
  if (root.length === 0 || !within(root, folder) || folder.includes('..')) return [];
  const places: string[] = [];
  for (let length = folder.length; length >= root.length; length -= 1) {
    if (places.length >= CONTEXT_WORD_LIMITS.depth) break;
    places.push(`/${[...folder.slice(0, length), UL_FILE_NAME].join('/')}`);
  }
  for (const doc of ROOT_DOC_PLACES) places.push(`/${[...root, ...segments(doc), UL_FILE_NAME].join('/')}`);
  return [...new Set(places)];
}
