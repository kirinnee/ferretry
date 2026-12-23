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
import { looksLikeRawSecret, rawTextHoldsSecret } from '@ferretry/std/credential-words';
import type { SkillsItem } from '../../contract/index.ts';
import { MAX_INSTALLED_BYTES, MAX_INSTALLED_FILE_BYTES, MAX_INSTALLED_FILES, type SkillStore } from './skill-store.ts';

/** Folders of other programs inside a skill: never the skill's own text. */
const NOT_THE_SKILL = new Set(['.git', '.system', 'node_modules']);

/** A name and what a script, a note or a settings file gives it: `API_KEY=…`, `token: …`, `"apiKey": "…"`. */
const GIVEN = /([\w.-]{1,80})["']?\s{0,4}[:=]\s{0,4}["']?([^\s"',;`]{8,512})/gu;

/** The text of a file, or nothing when its bytes are not text. */
function textOf(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

const holdsKey = (text: string): boolean =>
  rawTextHoldsSecret(text) ||
  [...text.matchAll(GIVEN)].some(([, name, value]) => looksLikeRawSecret(name, value ?? ''));

/**
 * One installed skill's folder as text, within the bounds the store installs with. What cannot go along is named with its
 * reason, never sent and never cut short: a link, a file that is not text or is too large, and a file that looks like it holds
 * a key (a skill is copied to another machine as it is, and a key never travels).
 */
export async function installedFolder(
  store: Pick<SkillStore, 'holds' | 'walk' | 'read'>,
  item: string,
): Promise<ComponentFolder | undefined> {
  if (!(await store.holds(item))) return undefined;
  const files: { path: string; content: string }[] = [];
  const skipped: { path: string; reason: string }[] = [];
  let total = 0;
  for (const { path, kind } of await store.walk(item)) {
    if (path.split('/').some(part => NOT_THE_SKILL.has(part))) continue;
    const leave = (reason: string) => void skipped.push({ path, reason });
    if (kind !== 'file') {
      leave('it is not a plain file');
      continue;
    }
    if (files.length >= MAX_INSTALLED_FILES) {
      leave('the skill has too many files');
      continue;
    }
    const bytes = await store.read(item, path);
    const size = bytes?.length ?? 0;
    if (bytes === undefined) leave('it could not be read');
    else if (size > MAX_INSTALLED_FILE_BYTES) leave('it is too large');
    else if (total + size > MAX_INSTALLED_BYTES) leave('the skill is larger than a copy takes');
    else {
      const content = textOf(bytes);
      if (content === undefined) leave('it is not text');
      else if (holdsKey(content)) leave('it looks like it holds a key, and a key never travels');
      else {
        total += size;
        files.push({ path, content });
      }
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
