import { lazyModule } from './lazy-module.ts';

/**
 * THE READING OF A LINK INSIDE A FILE (`file-link.ts`), fetched only for a text that IS a file's. A message never has a link to
 * "the file next to this one", so its first load does not carry the reading; a file's text is drawn at once and its relative
 * links turn into links a moment later, when the reading is here (until then they are their words, as they are before the
 * folder listing proves them).
 */
export type FileLinks = typeof import('./file-link.ts');

/** The reading, or `null` while it is not needed or not here yet. */
export const useFileLinks = lazyModule<FileLinks>(() => import('./file-link.ts'), 'the reading of links inside a file');
