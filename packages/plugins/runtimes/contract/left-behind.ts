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

/** The two permission modes a machine can be in, in the words of Settings, Agents. */
export const PERMISSION_MODE_TITLES = {
  auto: 'Ask me before risky actions',
  skip: 'Let ferrets act without asking',
} as const;

const PREFIX = 'Not brought over: ';

export const leftBehindText = ({ what, why }: LeftBehind): string => `${PREFIX}${what}. ${why}`;

/** The thing a note is about, or `undefined` for a note that says something else. */
export function leftBehindOf(text: string): LeftBehind | undefined {
  if (!text.startsWith(PREFIX)) return undefined;
  const rest = text.slice(PREFIX.length);
  const end = rest.indexOf('. ');
  return end === -1 ? { what: rest, why: '' } : { what: rest.slice(0, end), why: rest.slice(end + 2) };
}

/** `Hooks (2)`; without a count (it could not be established), just the thing. */
export const countedThing = (thing: string, count: number | undefined): string =>
  count === undefined ? thing : `${thing} (${String(count)})`;

/** Why hooks stay, and how to use them here. */
export const HOOKS_STAY =
  'They run commands, so Ferretry never copies them by itself. To use them, add a Hooks item: Settings, Profiles, Hooks.';

/**
 * The files a tool reads from a folder of its own (`folder` in `tool`'s home), or nothing when there are none. `count` is
 * `undefined` when it could not be established; then the line does not claim that there are any.
 */
export const filesStay = (what: string, count: number | undefined, tool: string, folder: string): LeftBehind[] =>
  count === 0
    ? []
    : [
        {
          what: countedThing(what, count),
          why:
            count === undefined
              ? `Ferretry could not count them. Any there are stay in ${tool}’s “${folder}” folder, and ferrets do not use them.`
              : `Ferrets do not use them. They stay in ${tool}’s “${folder}” folder.`,
        },
      ];

/** The person's own permission settings do not count here (the machine's permission mode does, for every ferret). */
export const permissionStays = (
  what: string,
  values: readonly string[],
  mode: keyof typeof PERMISSION_MODE_TITLES,
): LeftBehind => ({
  what: `${what} (${values.join(', ')})`,
  why: `Ferretry’s own setting decides for every ferret. Now it is “${PERMISSION_MODE_TITLES[mode]}”. Change it in Settings, Agents.`,
});

/** Settings that would run a program, by name. */
export const commandSettingsStay = (keys: readonly string[]): LeftBehind[] =>
  keys.length === 0
    ? []
    : [
        {
          what: `Settings that run a command (${keys.join(', ')})`,
          why: 'Ferretry never copies a setting like that by itself.',
        },
      ];
