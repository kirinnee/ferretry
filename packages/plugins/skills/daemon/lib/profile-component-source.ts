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
import {
  isPemBegin,
  knownShapeRanges,
  looksLikeRawSecret,
  netrcPasswordRanges,
  rawTextHoldsSecret,
  urlPasswordCuts,
} from '@ferretry/std/credential-words';
import type { SkillsItem } from '../../contract/index.ts';
import { MAX_INSTALLED_BYTES, MAX_INSTALLED_FILE_BYTES, MAX_INSTALLED_FILES, type SkillStore } from './skill-store.ts';

/** Folders of other programs inside a skill: never the skill's own text. */
const NOT_THE_SKILL = new Set(['.git', '.system', 'node_modules']);

/**
 * A name and the word a script or a note gives it, in the ways a key is written: bare (`API_KEY=…`), in quotes
 * (`"apiKey": "…"`, where a token may have dots) and as a flag (`--token …`). Only a word with a digit and nothing code is
 * made of, so `key = item.get(…)` is no key; the credential rule then judges name and word. Linear: one bounded class each.
 */
const GIVEN: readonly RegExp[] = [
  /([\w.-]{1,80})["']?\s{0,4}[:=]\s{0,4}([A-Za-z0-9+/_=-]{16,512})(?=["'`;,\s]|$)/gu,
  /([\w.-]{1,80})["']?\s{0,4}[:=]\s{0,4}["']([A-Za-z0-9+/_=.~-]{16,4096})["']/gu,
  /--([\w-]{1,80})\s{1,4}["']?([A-Za-z0-9+/_=.~-]{16,4096})(?=["'`;,\s]|$)/gu,
];

/** A signed web token, wherever it stands: two or three base64url parts, the first a JSON object. */
const WEB_TOKEN = /\beyJ[\w-]{8,4096}\.[\w-]{8,}/u;

/** A file of settings and not of prose or code: there the write rule's own reading of every line holds too. */
const SETTINGS_FILE =
  /(?:^|\/)(?:\.env[^/]*|\.[^/.]+rc|credentials|[^/]+\.(?:json|jsonc|ya?ml|toml|ini|env|conf|cfg|properties))$/iu;

/** The text of a file, or nothing when its bytes are not text. */
function textOf(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** What makes a text a `.netrc`: a host and a login. Only there is a word after `password` one, not prose. */
const NETRC = /\bmachine\s{1,20}\S{1,255}\s{1,20}login\s/u;

/**
 * Whether a file holds a key. Precise on purpose: what is found is left out of the copy, so the scanner that hides text on a
 * page, which stars a word too many rather than one too few, would leave out whole skills for a sentence about passwords.
 */
const holdsKey = (path: string, text: string): boolean =>
  (SETTINGS_FILE.test(path) && rawTextHoldsSecret(text)) ||
  WEB_TOKEN.test(text) ||
  knownShapeRanges(text).length > 0 ||
  urlPasswordCuts(text).length > 0 ||
  (NETRC.test(text) && netrcPasswordRanges(text).length > 0) ||
  text.split('\n').some(isPemBegin) ||
  GIVEN.some(given =>
    [...text.matchAll(given)].some(([, name, value = '']) => /\d/u.test(value) && looksLikeRawSecret(name, value)),
  );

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
      else if (holdsKey(path, content)) leave('it looks like it holds a key, and a key never travels');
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
