/**
 * WHERE A CLAUDE CODE SETTINGS ITEM SENDS A KEY. A settings item is selected by a profile, so its `env` block reaches EVERY login's
 * key: a variable that is an address (by its NAME or by its VALUE, whatever it is called), a connection setting that moves a key
 * without being an address (one name list, in `@ferretry/std`) and a variable made to hold a key all pick where a key goes and which
 * one. Places are compared VARIABLE by variable, by what an address parses to and never by its text. Pure; a sentence says the host
 * or the variable's name, never a value.
 */
import {
  isBaseAddressName,
  isKeyVariableName,
  isRemovalHeldVariableName,
  keyAddressesIn,
  UNREADABLE_ADDRESS,
} from '@ferretry/std';
import type { SettingsItem } from './wire.ts';

type Item = Pick<SettingsItem, 'settings'>;

/** The `env` block of the settings document, plain values only. */
function envOf(item: Item | undefined): Readonly<Record<string, string>> {
  const env = item?.settings.env;
  if (env === null || typeof env !== 'object' || Array.isArray(env)) return {};
  return Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value]] : [])),
  );
}

/** Variables that pick a key: name → value, compared as written (never said). */
const keyVariables = (env: Readonly<Record<string, string>>): ReadonlyMap<string, string> =>
  new Map(Object.entries(env).filter(([name]) => isKeyVariableName(name)));

/** What an edit sends a key to that the item did not before: a new or moved address, a new or changed key variable. */
export function settingsAddressSentences(before: Item | undefined, after: Item): readonly string[] {
  const was = envOf(before);
  const now = envOf(after);
  const had = new Map(keyAddressesIn(was).map(place => [place.slot, place.identity]));
  const addresses = keyAddressesIn(now)
    .filter(place => had.get(place.slot) !== place.identity)
    .map(place =>
      place.setting === undefined
        ? `a Claude Code setting would send a login's key to ${place.host ?? UNREADABLE_ADDRESS}`
        : `a Claude Code setting sets the connection setting ${place.setting}, which can send a login's key somewhere else (the value is not said)`,
    );
  const oldKeys = keyVariables(was);
  const keys = [...keyVariables(now)]
    .filter(([name, value]) => oldKeys.get(name) !== value)
    .map(([name]) => `a Claude Code setting sets the key variable ${name}, so another key reaches the login's address`);
  const nowSlots = new Set(keyAddressesIn(now).map(place => place.slot));
  const removed = [...had.keys()]
    .filter(slot => !nowSlots.has(slot))
    .flatMap(slot =>
      isBaseAddressName(slot)
        ? [`a Claude Code setting removes ${slot}, so a login's key goes to the program's own address`]
        : isRemovalHeldVariableName(slot)
          ? [`a Claude Code setting removes ${slot}, so a login's key may go another way than before`]
          : [],
    );
  return [...new Set([...addresses, ...keys, ...removed])];
}
