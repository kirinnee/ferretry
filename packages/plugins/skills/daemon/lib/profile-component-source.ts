/**
 * Skills' answer to Runtimes' profile component source (`@ferretry/plugin-runtimes/contract`): the `skills` components a
 * profile layer names are this plugin's `config/skills/<name>.yaml` items (a selection of skill item names), read live from
 * the kernel's configuration.
 *
 * A projection of the item as it is in effect: plain parsed data, names only. Nothing is kept between reads. A folder's text is
 * read only by {@link installedFolder}, for a copy of this machine's setup to another.
 */
import {
  type ComponentFolder,
  type ProfileComponentSource,
  projectComponent,
} from '@ferretry/plugin-runtimes/contract';
import type { SkillsItem } from '../../contract/index.ts';
import type { SkillStore } from './skill-store.ts';

/** One installed skill's folder as text; a link, a folder that cannot be entered and a file that is not text are named, not sent. */
export async function installedFolder(
  store: Pick<SkillStore, 'holds' | 'walk' | 'read'>,
  item: string,
): Promise<ComponentFolder | undefined> {
  if (!(await store.holds(item))) return undefined;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const files: { path: string; content: string }[] = [];
  const skipped: { path: string; reason: string }[] = [];
  for (const entry of await store.walk(item)) {
    const bytes = entry.kind === 'file' ? await store.read(item, entry.path) : undefined;
    if (bytes === undefined) {
      skipped.push({
        path: entry.path,
        reason: entry.kind === 'file' ? 'it could not be read' : 'it is not a plain file',
      });
      continue;
    }
    try {
      files.push({ path: entry.path, content: decoder.decode(bytes) });
    } catch {
      skipped.push({ path: entry.path, reason: 'it is not text' });
    }
  }
  return { files, skipped };
}

export function skillsComponentSource(
  items: () => ReadonlyMap<string, SkillsItem>,
  watch?: ProfileComponentSource['watch'],
): ProfileComponentSource {
  return {
    ...(watch === undefined ? {} : { watch }),
    list: async () => [...items().keys()].toSorted((left, right) => left.localeCompare(right)),
    read: async name => {
      const item = items().get(name);
      return item === undefined ? undefined : projectComponent('skills', item);
    },
  };
}
