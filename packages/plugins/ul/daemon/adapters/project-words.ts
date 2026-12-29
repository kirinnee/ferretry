import type { RootHandle, RootsPort } from '@ferretry/kernel/contract';
import {
  CONTEXT_WORD_LIMITS,
  mergeWordLayers,
  readUlFile,
  UL_PLACES,
  type ContextWord,
} from '../lib/context-words/index.ts';
import type { ProjectWordSource, WordWarn } from '../lib/book.ts';
import { projectPlaceOf } from '../lib/project-place.ts';
import type { Word } from '../../contract/index.ts';

interface Kept {
  readonly size: number;
  readonly mtimeMs: number;
  readonly words: readonly ContextWord[];
}

/**
 * The words of a project, from the `UL.yaml` files in its repository, never written by Ferretry. Only the fixed places of
 * {@link UL_PLACES} are looked at, never a crawl. Each file is opened through the Kernel's `project-files` root scoped to the project's
 * own folder (no link at any step, nothing outside it), at most 64 KB, and read again only when its size or time moved.
 * Nothing here ever throws: a project that cannot be read has no words.
 */
export class ProjectWordFiles implements ProjectWordSource {
  private readonly kept = new Map<string, Kept>();

  constructor(
    private readonly roots: Pick<RootsPort, 'root'>,
    /** The folder of a project, or `undefined` when Projects is off or does not know it. */
    private readonly folderOf: (project: string) => Promise<string | undefined>,
    private readonly say: WordWarn = () => {},
  ) {}

  /** `place` is a project's id, or the project's id and one of its repositories (see `projectSpaces`). */
  async read(place: string): Promise<readonly Word[]> {
    const { project, repo } = projectPlaceOf(place);
    try {
      const projectFolder = await this.folderOf(project);
      if (projectFolder === undefined) return [];
      // A repository is a folder of the project: the reader is anchored at the project folder, so nothing outside it is ever opened.
      const folder = repo === undefined ? projectFolder : `${projectFolder}/${repo}`;
      const handle = this.roots.root('project-files', { subfolder: folder, within: projectFolder });
      const layers = await Promise.all(UL_PLACES.map(file => this.fileWords(handle, project, folder, file)));
      return mergeWordLayers(layers.map(words => ({ words }))).map(({ term, aliases, meaning }) => ({
        term,
        ...(aliases === undefined ? {} : { aliases: [...aliases] }),
        meaning,
      }));
    } catch (error) {
      this.say('the words of a project could not be read and are left out', {
        project: place,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async fileWords(
    handle: RootHandle,
    project: string,
    folder: string,
    place: string,
  ): Promise<readonly ContextWord[]> {
    const key = `${folder}\u0000${place}`;
    try {
      const resolved = handle.resolve(place);
      if (!resolved.ok) return [];
      const opened = await handle.openBytes?.(resolved.value);
      if (opened === undefined) {
        this.kept.delete(key);
        return [];
      }
      try {
        const { size, mtimeMs } = await opened.stat();
        const held = this.kept.get(key);
        if (held !== undefined && held.size === size && held.mtimeMs === mtimeMs) return held.words;
        if (size > CONTEXT_WORD_LIMITS.fileBytes) {
          this.say('a word list of a project is too large and is left out', { project, place, size });
          this.kept.set(key, { size, mtimeMs, words: [] });
          return [];
        }
        const bytes = await opened.read(0, size);
        const read = readUlFile(new TextDecoder().decode(bytes), 'project');
        if (read.line !== undefined) this.say(read.line, { project, place });
        this.kept.set(key, { size, mtimeMs, words: read.words });
        return read.words;
      } finally {
        await opened.close();
      }
    } catch (error) {
      this.say('a word list of a project could not be read and is left out', {
        project,
        place,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
}
