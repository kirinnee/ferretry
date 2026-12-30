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

/** What one file holds: the words of the whole project, and of each part by its key. */
interface Layer {
  readonly words: readonly ContextWord[];
  readonly parts: ReadonlyMap<string, readonly ContextWord[]>;
}
const EMPTY: Layer = { words: [], parts: new Map() };

interface Kept extends Layer {
  readonly size: number;
  readonly mtimeMs: number;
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
  async read(place: string): Promise<readonly (Word & { readonly space?: string })[]> {
    const { project, repo, part } = projectPlaceOf(place);
    try {
      const projectFolder = await this.folderOf(project);
      if (projectFolder === undefined) return [];
      // A repository is a folder of the project: the reader is anchored at the project folder, so nothing outside it is ever opened.
      const folder = repo === undefined ? projectFolder : `${projectFolder}/${repo}`;
      const handle = this.roots.root('project-files', { subfolder: folder, within: projectFolder });
      const layers = await Promise.all(UL_PLACES.map(file => this.fileWords(handle, project, folder, file)));
      // The words of a part are those the files write under that part's key; with no part, those of the whole project.
      return mergeWordLayers(
        layers.map(layer => ({ words: part === undefined ? layer.words : (layer.parts.get(part) ?? []) })),
      ).map(({ term, aliases, meaning, space }) => ({
        term,
        ...(aliases === undefined ? {} : { aliases: [...aliases] }),
        meaning,
        ...(space === undefined ? {} : { space }),
      }));
    } catch (error) {
      this.say('the words of a project could not be read and are left out', {
        project: place,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async fileWords(handle: RootHandle, project: string, folder: string, place: string): Promise<Layer> {
    const key = `${folder}\u0000${place}`;
    try {
      const resolved = handle.resolve(place);
      if (!resolved.ok) return EMPTY;
      const opened = await handle.openBytes?.(resolved.value);
      if (opened === undefined) {
        this.kept.delete(key);
        return EMPTY;
      }
      try {
        const { size, mtimeMs } = await opened.stat();
        const held = this.kept.get(key);
        if (held !== undefined && held.size === size && held.mtimeMs === mtimeMs) return held;
        if (size > CONTEXT_WORD_LIMITS.fileBytes) {
          this.say('a word list of a project is too large and is left out', { project, place, size });
          this.kept.set(key, { size, mtimeMs, ...EMPTY });
          return EMPTY;
        }
        const bytes = await opened.read(0, size);
        const read = readUlFile(new TextDecoder().decode(bytes), 'project');
        if (read.line !== undefined) this.say(read.line, { project, place });
        const layer: Layer = { words: read.words, parts: new Map(read.parts.map(part => [part.key, part.words])) };
        this.kept.set(key, { size, mtimeMs, ...layer });
        return layer;
      } finally {
        await opened.close();
      }
    } catch (error) {
      this.say('a word list of a project could not be read and is left out', {
        project,
        place,
        error: error instanceof Error ? error.message : String(error),
      });
      return EMPTY;
    }
  }
}
