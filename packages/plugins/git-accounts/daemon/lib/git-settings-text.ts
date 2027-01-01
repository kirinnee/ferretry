/**
 * Git settings as the text of a settings FILE. A value in the environment needs nothing; in a file a quote, a backslash, `#`, `;`
 * and a line break mean something, and the same file can name a program to run. A display name comes from GitHub and a nickname
 * from a repository's remote, so both are words of strangers: everything that goes into a file for Git is written HERE.
 */

/** A setting by its full name, as `git config --list` prints it: `user.name`, `url.ssh://git@host/.insteadOf`. */
export type GitSetting = readonly [key: string, value: string];

const PLAIN = /^[A-Za-z][A-Za-z0-9-]*$/u;
/** Control signs out, then quoted: between quotes only `"` and `\` mean anything to Git. */
export const quotedForGit = (text: string): string => `"${text.replace(/\p{Cc}/gu, ' ').replace(/[\\"]/gu, '\\$&')}"`;

/** One setting under its own heading. The names around the middle part are ours: another shape is a fault in this program, never a value. */
function entry([key, value]: GitSetting): string {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  const section = key.slice(0, Math.max(first, 0));
  const name = key.slice(last + 1);
  if (!PLAIN.test(section) || !PLAIN.test(name)) throw new Error('git-accounts: not the name of a Git setting');
  const heading = first === last ? section : `${section} ${quotedForGit(key.slice(first + 1, last))}`;
  return `[${heading}]\n\t${name} = ${quotedForGit(value)}\n`;
}

export const gitSettingsText = (settings: readonly GitSetting[]): string => settings.map(entry).join('');

/** The name and address a file written here carries, for the one that replaces it. Only this file's own writing is understood. */
export function identityIn(text: string): readonly GitSetting[] {
  const found: GitSetting[] = [];
  for (const name of ['name', 'email'] as const) {
    const value = new RegExp(`^\\[user\\]\\n\\t${name} = "((?:[^"\\\\\\n]|\\\\["\\\\])*)"$`, 'mu').exec(text)?.[1];
    if (value !== undefined) found.push([`user.${name}`, value.replace(/\\(["\\])/gu, '$1')]);
  }
  return found;
}

/**
 * One setting as a word of `GIT_CONFIG_PARAMETERS`, key and value in ONE pair of quotes. Git before 2.31 stops at EVERY command on the newer
 * spelling with two pairs; every Git reads this one, also behind words in the newer spelling. No key of ours holds an equals sign.
 */
const gitParameter = (key: string, value: string): string => `'${`${key}=${value}`.replaceAll("'", "'\\''")}'`;

/** Settings as `GIT_CONFIG_COUNT` and its numbered pairs, which a Git before 2.31 does not know. */
const numberedSettings = (settings: readonly GitSetting[]): Record<string, string> =>
  Object.fromEntries([
    ['GIT_CONFIG_COUNT', String(settings.length)],
    ...settings.flatMap(([key, value], at) => [
      [`GIT_CONFIG_KEY_${String(at)}`, key],
      [`GIT_CONFIG_VALUE_${String(at)}`, value],
    ]),
  ]);

/**
 * The same settings BOTH ways. `GIT_CONFIG_PARAMETERS` is the one every Git reads, and a sandbox of a harness may put its own in its place (Claude's
 * does, for its proxy) and keep the numbered ones. Git reads the numbered ones first, so with both there the answer is the same.
 * A harness whose sandbox does not do that is given the first alone: {@link withoutNumbered}.
 */
export const settingsBothWays = (settings: readonly GitSetting[]): Record<string, string> => ({
  GIT_CONFIG_PARAMETERS: settings.map(([key, value]) => gitParameter(key, value)).join(' '),
  ...numberedSettings(settings),
});

/**
 * The same environment with `GIT_CONFIG_PARAMETERS` alone. Some shells take every variable away that has KEY in its name (dsh always, Codex when its
 * person asked for it); Git then finds a count without its names and stops at EVERY command, `git status` too.
 */
export const withoutNumbered = (env: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/u.test(name)));
