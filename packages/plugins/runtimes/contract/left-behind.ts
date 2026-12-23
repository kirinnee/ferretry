/**
 * What an import leaves where it is, said to the person BEFORE they import: one note per thing, on the page and in the
 * terminal. The sentence is composed once here and read back once here, so the two never drift. It travels as an ordinary
 * scan note (`SetupScanSchema.notes`): an older page shows nothing new, an older terminal prints it as it is.
 */

/** One thing an import does not bring: what it is (with its count, when it could be counted) and why. Never its content. */
export interface LeftBehind {
  readonly what: string;
  readonly why: string;
}

const PREFIX = 'Not brought over: ';

export const leftBehindText = ({ what, why }: LeftBehind): string => `${PREFIX}${what}. ${why}`;

/** The thing a note is about, or `undefined` for a note that says something else. */
export function leftBehindOf(text: string): LeftBehind | undefined {
  if (!text.startsWith(PREFIX)) return undefined;
  const rest = text.slice(PREFIX.length);
  const end = rest.indexOf('. ');
  return end === -1 ? { what: rest, why: '' } : { what: rest.slice(0, end), why: rest.slice(end + 2) };
}

/** `Hooks (2)`; without a count (a folder that could not be looked into), just the thing. */
export const countedThing = (thing: string, count: number | undefined): string =>
  count === undefined ? thing : `${thing} (${String(count)})`;

/** Why hooks stay, and how to use them here. */
export const HOOKS_STAY =
  'They run commands, so Ferretry never copies them by itself. To use them, add a Hooks item: Settings, Profiles, Hooks.';

/** Why files the tool reads from its own folder stay there. */
export const staysIn = (folder: string): string => `Ferrets do not use them. They stay in ${folder}.`;

/** The person's own permission settings do not count here (the machine's permission mode does, for every ferret). */
export const permissionStays = (what: string, values: readonly string[]): LeftBehind => ({
  what: `${what} (${values.join(', ')})`,
  why: 'Ferretry’s own setting decides for every ferret, and it starts as “Let ferrets act without asking”. Change it in Settings, Agents.',
});

/** Settings that would run a program, by name. */
export const commandSettingsStay = (keys: readonly string[]): LeftBehind[] =>
  keys.length === 0
    ? []
    : [{ what: `Settings that run a command (${keys.join(', ')})`, why: 'Ferretry never copies a command by itself.' }];

/** A setting's value as a word that may be shown: a plain mode name, never free text. */
export const modeWord = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z][A-Za-z-]{0,39}$/u.test(value) ? value : undefined;
