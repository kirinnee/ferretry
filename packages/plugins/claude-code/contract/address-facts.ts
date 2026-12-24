/**
 * WHERE A CLAUDE CODE SETTINGS ITEM SENDS A KEY. A settings item is selected by a profile, so its `env` block reaches EVERY login's
 * key: a variable that is an address (by its NAME or by its VALUE, whatever it is called) and a variable made to hold a key both
 * pick where a key goes and which one. An address is compared by what it parses to, never by its text. Pure; a sentence says the host
 * or the variable's name, never a value.
 */
import { addressPlacesIn, isKeyVariableName } from '@ferretry/plugin-logins/contract';
import type { SettingsItem } from './wire.ts';

type Item = Pick<SettingsItem, 'settings'>;

/** The `env` block of the settings document, plain values only. */
function envOf(item: Item | undefined): Readonly<Record<string, string>> {
  const env = item?.settings.env;
  if (env === null || typeof env !== 'object' || Array.isArray(env)) return {};
  return Object.fromEntries(Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value]] : [])));
}

/** Variables that pick a key: name → value, compared as written (never said). */
const keyVariables = (env: Readonly<Record<string, string>>): ReadonlyMap<string, string> =>
  new Map(Object.entries(env).filter(([name]) => isKeyVariableName(name)));

/** What an edit sends a key to that the item did not before: a new or moved address, a new or changed key variable. */
export function settingsAddressSentences(before: Item | undefined, after: Item): readonly string[] {
  const was = envOf(before);
  const now = envOf(after);
  const had = new Set(addressPlacesIn(was).map(place => place.identity));
  const addresses = addressPlacesIn(now)
    .filter(place => !had.has(place.identity))
    .map(place => `a Claude Code setting would send a login's key to ${place.host ?? 'an address that cannot be read'}`);
  const oldKeys = keyVariables(was);
  const keys = [...keyVariables(now)]
    .filter(([name, value]) => oldKeys.get(name) !== value)
    .map(([name]) => `a Claude Code setting sets the key variable ${name}, so another key reaches the login's address`);
  return [...new Set([...addresses, ...keys])];
}
