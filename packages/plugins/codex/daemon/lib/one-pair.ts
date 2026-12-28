/**
 * ONE ADDRESS, ONE KEY, for Codex. A settings item is selected by a profile and becomes `config.toml` and launch flags, so a provider
 * or a base address there would take the login's key, or a person's sign-in, with it. Which keys of the profile do not count beside a
 * login is decided here, over all its items together; home and command line are then written without them. The item's own file is never
 * changed.
 *
 * MEASURED on Codex 0.170.0. Beside a sign-in: `openai_base_url`, `chatgpt_base_url` and a provider with `requires_openai_auth` get the
 * account; a chosen provider that reads a key of its own (`env_key`, `experimental_bearer_token`) does not. Pure: keys out, never a value.
 */
import {
  filledNames,
  type LoginPlace,
  type LoginPlaceRule,
  type LoginStanding,
} from '@ferretry/plugin-logins/contract';
import { configAssignments, configKeyOf, withoutAssignments } from '../../contract/launch-flags.ts';
import type { SettingsItem } from '../../contract/wire.ts';

type Item = Pick<SettingsItem, 'settings' | 'flags'>;

/** The variables Codex reads a key of its own from. */
const CODEX_KEY = /^(?:OPENAI|CODEX)_API_KEY$/u;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Below a named profile of Codex's own the same keys mean the same; its name may hold dots, so they count wherever they stand. */
const inProfile = (key: string): boolean => /^profiles(?:\.|$)/u.test(key);

/** A key that chooses or makes a provider, and a base address (`openai_base_url`, `chatgpt_base_url`). */
const isProviderKey = (key: string): boolean =>
  (inProfile(key) ? /\.model_providers?(?:$|\.)/u : /^model_providers?(?:$|\.)/u).test(key);
const isAddressKey = (key: string): boolean =>
  (inProfile(key) ? /\.[a-z_]*base_url$/u : /^[a-z_]*base_url$/u).test(key);

/** A whole table given to a flag (`-c 'profiles.p={openai_base_url=…}'`) cannot be walked: it counts by the words in it. */
const isTableWithPlace = (key: string, value: string): boolean =>
  inProfile(key) && value.trim().startsWith('{') && /model_provider|base_url|\\/u.test(value);

/** Every leaf of a settings document as its dotted key and its value. */
const leaves = (value: unknown, path: string): readonly (readonly [string, unknown])[] =>
  isRecord(value)
    ? Object.entries(value).flatMap(([name, child]) => leaves(child, path === '' ? name : `${path}.${name}`))
    : [[path, value]];

const unquoted = (value: string): string => value.trim().replace(/^(["'])(.*)\1$/su, '$2');

/** The assignments of the items' flags. */
const flagged = (items: readonly Item[]): readonly string[] =>
  items.flatMap(item => configAssignments(item.flags ?? []));

/** What the items say, key by key; a flag goes over the document, as Codex reads them. */
const factsOf = (items: readonly Item[]): ReadonlyMap<string, string> =>
  new Map([
    ...items.flatMap(item => leaves(item.settings, '')).map(([key, value]) => [key, String(value)] as const),
    ...flagged(items).map(word => [configKeyOf(word), unquoted(word.slice(word.indexOf('=') + 1))] as const),
  ]);

/**
 * A flag that gives a whole provider, or all of them, as a table: Codex puts it in place of what the document says. A quoted name in a
 * flag's key is another name to Codex than the document's. Neither is read here, so nothing beside it counts as a pair.
 */
const isUnreadProvider = (word: string): boolean => {
  const key = configKeyOf(word);
  if (!isProviderKey(key) || key === 'model_provider') return false;
  return (
    /["']/u.test(word.slice(0, word.indexOf('='))) ||
    word
      .slice(word.indexOf('=') + 1)
      .trim()
      .startsWith('{')
  );
};

/** A plain word: a value that is blank, quoted twice or followed by a comment is in doubt. */
const isPlainWord = (value: string): boolean => /^[^\s"'#]+$/u.test(value);

/** Whether the provider the items choose always reads a key of its own, so nothing of a sign-in reaches it. */
function choosesKeyedProvider(items: readonly Item[], facts: ReadonlyMap<string, string>): boolean {
  const chosen = facts.get('model_provider');
  if (chosen === undefined || flagged(items).some(isUnreadProvider)) return false;
  if ([...facts.keys()].some(key => inProfile(key) && isProviderKey(key))) return false;
  const own = (name: string): string => facts.get(`model_providers.${chosen}.${name}`) ?? '';
  return (
    (isPlainWord(own('env_key')) || isPlainWord(own('experimental_bearer_token'))) &&
    ['', 'false'].includes(own('requires_openai_auth'))
  );
}

/** Where a login sends its key by itself: its provider is its address. A login that gives Codex no key leaves it on the sign-in it finds. */
export const codexPlaceRule: LoginPlaceRule = {
  half: template => template.codex,
  place: ({ env, hasProvider }) =>
    hasProvider ? 'own-address' : filledNames(env).some(name => CODEX_KEY.test(name)) ? 'open' : 'signed-in',
};

/** The keys of the profile's items that do not count beside a login of this place, in name order. */
export function leftOutBeside(items: readonly Item[], place: LoginPlace): readonly string[] {
  if (place === 'open') return [];
  const facts = factsOf(items);
  const keepsProvider = place === 'signed-in' && choosesKeyedProvider(items, facts);
  return [...facts]
    .filter(
      ([key, value]) => isAddressKey(key) || isTableWithPlace(key, value) || (!keepsProvider && isProviderKey(key)),
    )
    .map(([key]) => key)
    .toSorted();
}

/** A document without those leaves; a table that loses its last one goes, too. */
function withoutLeaves(
  table: Readonly<Record<string, unknown>>,
  left: ReadonlySet<string>,
  path: string,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(table).flatMap(([name, value]): (readonly [string, unknown])[] => {
      const at = path === '' ? name : `${path}.${name}`;
      if (!isRecord(value)) return left.has(at) ? [] : [[name, value]];
      const kept = withoutLeaves(value, left, at);
      return Object.keys(kept).length === 0 && Object.keys(value).length > 0 ? [] : [[name, kept]];
    }),
  );
}

/** The item without those keys, in its document and in its flags. */
export function withoutKeys<I extends Item>(item: I, keys: readonly string[]): I {
  const left = new Set(keys);
  if (left.size === 0) return item;
  const settings = withoutLeaves(item.settings, left, '');
  return item.flags === undefined
    ? { ...item, settings }
    : { ...item, settings, flags: [...withoutAssignments(item.flags, key => left.has(key))] };
}

/** The lines of a settings document that choose a provider or name a base address, by their dotted key. */
export const pairLines = (settings: Item['settings']): Readonly<Record<string, unknown>> =>
  Object.fromEntries(leaves(settings, '').filter(([key]) => isAddressKey(key) || isProviderKey(key)));

/** The settings that send a signed-in login to an address it names itself. */
export const settingsGoingTo = (address: string): Item['settings'] => ({ openai_base_url: address });

/** The items as a launch on this login takes them: without what does not count beside it, and with the address it names itself. */
export function itemsBeside(
  items: ReadonlyMap<string, SettingsItem>,
  { place, address }: LoginStanding,
): ReadonlyMap<string, SettingsItem> {
  const left = leftOutBeside([...items.values()], place);
  return new Map([
    ...[...items].map(([name, item]) => [name, withoutKeys(item, left)] as const),
    // No item has this name (a component's has no space), and no line of theirs stands against it: they are left out above.
    ...(address === undefined ? [] : [['the login', { settings: settingsGoingTo(address) }] as const]),
  ]);
}
