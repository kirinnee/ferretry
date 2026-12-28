/**
 * ONE ADDRESS, ONE KEY, for Claude Code. A settings item is selected by a profile and its `env` goes over what the login gives the
 * process, so an address there would take the login's key with it. Which names of the profile do not count beside a login is decided
 * here, over all its items together; the files of the home are then written without them. The item's own file is never changed.
 *
 * MEASURED on Claude Code 2.1.358. Beside a sign-in an address counts only with a key that always takes the sign-in's place:
 * `ANTHROPIC_AUTH_TOKEN`, filled, or a helper: one that fails, prints nothing or is refused sends no key at all, and never the sign-in.
 * `ANTHROPIC_API_KEY` is asked about in the chat, and after a No the sign-in goes out; an empty token, a custom header or a cloud's key
 * without its switch take nobody's place. Pure: names out, never a value.
 */
import { isClaudeAddressName, isClaudeCloudSwitchName, isClaudeKeyName } from '@ferretry/std';
import {
  filledNames,
  type LoginPlace,
  type LoginPlaceRule,
  type LoginStanding,
} from '@ferretry/plugin-logins/contract';
import type { SettingsItem } from '../../contract/wire.ts';

type Item = Pick<SettingsItem, 'settings' | 'flags'>;

/** The setting beside `env` that names a command which prints a key. */
const KEY_HELPER = 'apiKeyHelper';

/** The flag that brings a whole settings document, or the path of one: it goes over the home, and nobody reads it here. */
const SETTINGS_FLAG = '--settings';
const isSettingsWord = (word: string): boolean => word === SETTINGS_FLAG || word.startsWith(`${SETTINGS_FLAG}=`);

/** The flags without that one and its value, which Claude Code takes from the next word, whatever it is. */
const withoutSettingsFlag = (words: readonly string[]): string[] =>
  words.filter((word, at) => !isSettingsWord(word) && words[at - 1] !== SETTINGS_FLAG);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** The `env` of the items, the last one's value for a name. */
const envOf = (items: readonly Item[]): ReadonlyMap<string, string> =>
  new Map(
    items.flatMap(({ settings: { env } }) =>
      isRecord(env) ? Object.entries(env).map(([name, value]) => [name, String(value ?? '').trim()] as const) : [],
    ),
  );

const switchedOff = (value: string): boolean => /^(?:0|false|no|off)?$/iu.test(value);

/**
 * Where a login sends its key by itself: its address is among its variables. A one-year token is a person's sign-in, and a login that
 * gives Claude Code no key leaves it on the one it finds.
 */
export const claudePlaceRule: LoginPlaceRule = {
  half: template => template.claude,
  place: ({ env }) => {
    const names = filledNames(env);
    if (names.some(isClaudeAddressName)) return 'own-address';
    const ownKey = (name: string): boolean =>
      isClaudeCloudSwitchName(name) || (isClaudeKeyName(name) && name !== 'CLAUDE_CODE_OAUTH_TOKEN');
    return names.some(ownKey) ? 'open' : 'signed-in';
  },
};

/** A value that is there and is no reference still to be filled. */
const isFilled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '' && !value.includes('${');

/** Whether these items count beside a store with nothing in it and not, or not all, beside an account. */
export const dependsOnStore = (items: readonly Item[]): boolean =>
  leftOutBeside(items, 'signed-in').length !== leftOutBeside(items, 'nobody').length;

/** The names of the profile's items that do not count beside a login of this place, in name order. */
export function leftOutBeside(items: readonly Item[], place: LoginPlace): readonly string[] {
  if (place === 'open') return [];
  // A store nobody can read: nothing is started then where it matters, so nothing is taken out either.
  if (place === 'unclear') return dependsOnStore(items) ? [] : leftOutBeside(items, 'signed-in');
  const flags = items.some(item => item.flags?.some(isSettingsWord) === true) ? [SETTINGS_FLAG] : [];
  const env = envOf(items);
  const names = [...env.keys()];
  const addresses = names.filter(isClaudeAddressName);
  const keys = [
    ...names.filter(isClaudeKeyName),
    ...(items.some(({ settings }) => typeof settings[KEY_HELPER] === 'string') ? [KEY_HELPER] : []),
  ];
  // A blank one leaves, too: it would put the login's key back on the tool's own address.
  if (place === 'own-address')
    return [...flags, ...addresses, ...names.filter(isClaudeCloudSwitchName), ...keys].toSorted();
  // Signed in, or nobody is. On a cloud Claude signs in there, and the account stays home.
  const cloud = [...env].some(([name, value]) => isClaudeCloudSwitchName(name) && !switchedOff(value));
  const asked = isFilled(env.get('ANTHROPIC_API_KEY'));
  // Only with no key Claude asks about beside it: which of the two goes out after a No is not measured.
  const helper =
    !asked && isFilled(items.map(({ settings }) => settings[KEY_HELPER]).findLast(one => one !== undefined));
  const ownKey = isFilled(env.get('ANTHROPIC_AUTH_TOKEN')) || helper || (asked && place === 'nobody');
  if (addresses.every(name => env.get(name) === '') || cloud || ownKey) return flags;
  return [...flags, ...addresses, ...keys].toSorted();
}

/** The item without those names. */
export function withoutNames<I extends Item>(item: I, names: readonly string[]): I {
  const left = new Set(names);
  if (left.size === 0) return item;
  const kept = left.has(SETTINGS_FLAG) && item.flags !== undefined ? { flags: withoutSettingsFlag(item.flags) } : {};
  const { env, ...rest } = item.settings;
  const settings = Object.fromEntries(Object.entries(rest).filter(([name]) => !left.has(name)));
  if (!isRecord(env)) return { ...item, ...kept, settings: env === undefined ? settings : { ...settings, env } };
  return {
    ...item,
    ...kept,
    settings: { ...settings, env: Object.fromEntries(Object.entries(env).filter(([name]) => !left.has(name))) },
  };
}

/** The lines of a settings document that name a place or bring a key, by name. */
export function pairLines(settings: Item['settings']): Readonly<Record<string, unknown>> {
  const env = isRecord(settings.env) ? settings.env : {};
  const named = (name: string): boolean =>
    isClaudeAddressName(name) || isClaudeCloudSwitchName(name) || isClaudeKeyName(name);
  return {
    ...Object.fromEntries(Object.entries(env).filter(([name]) => named(name))),
    ...(settings[KEY_HELPER] === undefined ? {} : { [KEY_HELPER]: settings[KEY_HELPER] }),
  };
}

/** The settings that send a signed-in login to an address it names itself. */
export const settingsGoingTo = (address: string): Item['settings'] => ({ env: { ANTHROPIC_BASE_URL: address } });

/** The items as a launch on this login takes them: without what does not count beside it, and with the address it names itself. */
export function itemsBeside(
  items: ReadonlyMap<string, SettingsItem>,
  { place, address }: LoginStanding,
): ReadonlyMap<string, SettingsItem> {
  const left = leftOutBeside([...items.values()], place);
  return new Map([
    ...[...items].map(([name, item]) => [name, withoutNames(item, left)] as const),
    // No item has this name (a component's has no space), and no line of theirs stands against it: they are left out above.
    ...(address === undefined ? [] : [['the login', { settings: settingsGoingTo(address) }] as const]),
  ]);
}
