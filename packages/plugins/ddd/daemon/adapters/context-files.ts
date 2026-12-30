import type { FerretId, RootsPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { CONTEXT_LIMITS } from '../../contract/index.ts';
import { type ContextsRead, readContextsFile } from '../lib/contexts-file.ts';
import type { ContextFiles } from '../lib/place-source.ts';
import { CONTEXTS_FILE, CONTEXTS_PLACES } from '../lib/places.ts';

const NO_FILE = `This project names no contexts: it has no ${CONTEXTS_FILE}. When a task touches several parts of it, propose one as ordinary work.`;

/** Reads the contexts of a project through the `work` root of the ferret that works in it: never outside its folder, never written. */
export class WorkFolderContexts implements ContextFiles {
  constructor(private readonly roots: Pick<RootsPort, 'root'>) {}

  async read(ferret: FerretId): Promise<ContextsRead & { readonly file?: string }> {
    const root = this.roots.root('work', { ferret });
    for (const file of CONTEXTS_PLACES) {
      const path = root.resolve(file);
      if (!path.ok) continue;
      try {
        if ((await root.stat(path.value))?.kind !== 'file') continue;
        // One byte more than may be read, so that a file over the limit is told as such and not cut.
        const text = await root.readText(path.value, CONTEXT_LIMITS.fileBytes + 1, {
          allowTruncated: true,
          timeout: milliseconds(1_000),
        });
        return { file, ...readContextsFile(text) };
      } catch {
        return { file, contexts: [], notes: [`${file} could not be opened, so no context is known here.`] };
      }
    }
    // No file: but a folder that is gone (work folders are cleared away after the work) says nothing of the project.
    const folder = root.resolve('.');
    const here = folder.ok ? await root.stat(folder.value).catch(() => undefined) : undefined;
    return { contexts: [], notes: [NO_FILE], ...(here?.kind === 'directory' ? {} : { folderGone: true as const }) };
  }
}
