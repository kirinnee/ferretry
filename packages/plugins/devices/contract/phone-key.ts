import type { PhoneView } from './wire.ts';

type Named = Pick<PhoneView, 'id' | 'name' | 'worker'>;

/** A phone's name as a word of a text: "Pixel 8 Pro" is `pixel-8-pro`. */
const wordOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .slice(0, 64)
    .replace(/^-|-$/gu, '');

/**
 * THE PHONE A `%phone:<key>` MEANS (docs/reference-standard.md §2): the one whose name is that word, or the one with that id. A name or an id
 * two phones share means neither, so a press never opens the other one.
 */
export function phoneOfKey<Phone extends Named>(phones: readonly Phone[], key: string): Phone | undefined {
  const word = key.toLowerCase();
  const byName = phones.filter(phone => wordOf(phone.name) === word);
  const found = byName.length > 0 ? byName : phones.filter(phone => phone.id === key);
  return found.length === 1 ? found[0] : undefined;
}

/** How a phone is written: its name where that means it alone, else its id; `undefined` when neither can be written or names it alone. */
export function phoneKey<Phone extends Named>(phones: readonly Phone[], phone: Phone): string | undefined {
  return [wordOf(phone.name), phone.id].find(
    key => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(key) && phoneOfKey(phones, key) === phone,
  );
}
