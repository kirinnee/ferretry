/**
 * Our own shell start files for a Codex ferret: a command Codex starts is a NEW shell (`bash -lc "…"`, `zsh -lc "…"`) that
 * reads the person's start files, and they may put another `pkill` or `fy` in front of ours. Four small files of ours are read at
 * that point: each reads the person's own file first, then puts our folders in front of `PATH`, then takes away every trace of
 * itself (the names that carried it). They are handed over ONLY by Codex's setting `shell_environment_policy.set`
 * (`ZDOTDIR` for zsh, `BASH_ENV` for bash), as `-c` words at the launch ({@link startFileLines}, {@link START_FILE_WORDS}).
 *
 * Nothing of the person's is written, ever. The text of each file is measured, not tidy: every odd piece was red once (see
 * docs/ferret-limits.md and the pull request). Pure: no file is touched here.
 */
export const START_FILES_FOLDER_NAME = 'fy-start';
/** Where the four files go, for a ferret's Codex home. */
export const startFilesFolder = (home: string): string => `${home}/${START_FILES_FOLDER_NAME}`;

/** The four files of the folder, and nothing else. */
export const START_FILE_NAMES = ['.zshenv', '.zprofile', '.zlogin', 'bash-env'] as const;

/** What may stand in a PATH value we write: absolute, printable ASCII, no `:` (two entries), no line break. */
const SAFE_FOLDER = /^\/[ -~]*$/u;

/** The sentence that says why `own` folders or `dir` cannot be used, or `undefined` when they can. */
export function startFilesRefusal(own: readonly string[], dir: string): string | undefined {
  if (own.length === 0) return "the launch has no folder of Ferretry's own to put first";
  for (const folder of [...own, dir]) {
    if (!SAFE_FOLDER.test(folder) || folder.includes(':'))
      return 'a folder of the start files is not one plain absolute path (a relative one, a colon or a character that is not printable ASCII)';
  }
  return undefined;
}

const q = (v: string): string => `'${v.split("'").join(`'\\''`)}'`;

/** The last line of every file: a file that does not end with it was cut, and is not used. */
const END = '# fy-end';

export function startFiles(input: { own: string; dir: string }): Record<string, string> {
  const own = q(input.own);
  const at = (f: string): string => q(`${input.dir}/${f}`);
  const front = `case "$PATH" in ${own}:*) ;; *) { export PATH=${own}:"$PATH"; } 2>/dev/null ;; esac`;
  const back = (name: string, mine: string): string =>
    `if [ -n "\${${mine}-}" ]; then export ${name}="$${mine}"; else unset ${name}; fi`;
  const names = 'unset FY_USER_BASH_ENV FY_USER_ZDOTDIR FY_START_UNTIL';
  // Codex starts a command twice when it has a snapshot: an outer shell reads the snapshot, then starts the command in an
  // inner one. The outer one must hand ours on, so only there ours stay set.
  const zshLast = [
    'case "${ZSH_EXECUTION_STRING-}" in',
    '__CODEX_SNAPSHOT_*) export ZDOTDIR="$_fy_z"; if [ -n "$_fy_u" ]; then export FY_USER_ZDOTDIR="$_fy_u"; fi ;;',
    `*) ${back('ZDOTDIR', '_fy_u')}; ${back('BASH_ENV', 'FY_USER_BASH_ENV')}; ${names} ;;`,
    'esac',
    'unset _fy_z _fy_u',
    front,
    '',
  ].join('\n');
  const read = (f: string): string =>
    [
      back('ZDOTDIR', '_fy_u'),
      `if [[ -r "\${ZDOTDIR:-$HOME}/${f}" ]]; then builtin source "\${ZDOTDIR:-$HOME}/${f}"; fi`,
      '_fy_u="${ZDOTDIR-}"',
    ].join('\n');
  const whole = (f: string): string => `"$(<${at(f)})" == *'${END}'`;
  const giveBack = `${back('ZDOTDIR', 'FY_USER_ZDOTDIR')}; ${back('BASH_ENV', 'FY_USER_BASH_ENV')}; ${names}`;
  const proveZsh = `[[ ${whole('.zshenv')} ]] || { ${giveBack}; [[ -r "\${ZDOTDIR:-$HOME}/.zshenv" ]] && builtin source "\${ZDOTDIR:-$HOME}/.zshenv"; return }\n`;
  const proveBash = `IFS= read -rd '' _fy_t < ${at('bash-env')}; case "$_fy_t" in *'${END}'?) unset _fy_t ;; *) unset _fy_t; ${giveBack}; if [ -r "\${BASH_ENV-}" ]; then . "$BASH_ENV"; fi; return 0 ;; esac\n`;
  return {
    '.zshenv': `${proveZsh}_fy_z="$ZDOTDIR"; _fy_u="\${FY_USER_ZDOTDIR-}"\n${read('.zshenv')}\nif [[ -o login && -o rcs && ! -o interactive ]] && { [[ ${whole('.zprofile')} && ${whole('.zlogin')} ]] } 2>/dev/null; then export ZDOTDIR="$_fy_z"; ${front}; else\n${zshLast}fi\n${END}\n`,
    '.zprofile': `${read('.zprofile')}\nexport ZDOTDIR="$_fy_z"\n${END}\n`,
    '.zlogin': `${read('.zlogin')}\n${zshLast}${END}\n`,
    'bash-env': [
      `${proveBash}if [ -r "\${FY_USER_BASH_ENV-}" ]; then . "$FY_USER_BASH_ENV"; fi`,
      'case "${BASH_EXECUTION_STRING-}" in',
      '__CODEX_SNAPSHOT_*) ;;',
      `*) ${back('BASH_ENV', 'FY_USER_BASH_ENV')}; ${back('ZDOTDIR', 'FY_USER_ZDOTDIR')}; ${names} ;;`,
      'esac',
      front,
      END,
      '',
    ].join('\n'),
  };
}

/** The `sh` lines that leave the `-c` values in fy_s1..fy_s5 (all empty = plain Codex). `folder` is one sh word, already quoted or "$1". */
export function startFileLines(folder: string): readonly string[] {
  const set = (name: string, value: string): string => `shell_environment_policy.set.${name}='${value}'`;
  return [
    'fy_s1= fy_s2= fy_s4= fy_s5= fy_ok=1',
    `fy_sd=${folder}`,
    'for fy_sf in .zshenv .zprofile .zlogin bash-env; do',
    '  [ -f "$fy_sd/$fy_sf" ] && [ -r "$fy_sd/$fy_sf" ] && [ -s "$fy_sd/$fy_sf" ] || fy_ok=',
    'done',
    'if [ -z "$fy_ok" ]; then',
    '  echo "Ferretry: this ferret starts as plain Codex: one of Ferretry\'s own shell start files cannot be read" >&2',
    // Each value becomes one TOML literal: printable ASCII, no quote, no backslash.
    `elif (LC_ALL=C; case "$fy_sd\${ZDOTDIR-}\${BASH_ENV-}" in *[!' '-~]*|*\\'*|*\\\\*) exit 0 ;; esac; exit 1); then`,
    '  echo "Ferretry: this ferret starts as plain Codex: a folder name holds a quote, a backslash or a byte that is not printable ASCII" >&2',
    'else',
    `  fy_s1="${set('ZDOTDIR', '$fy_sd')}"`,
    `  fy_s2="${set('BASH_ENV', '$fy_sd/bash-env')}"`,
    `  [ -z "\${ZDOTDIR-}" ] || fy_s4="${set('FY_USER_ZDOTDIR', '$ZDOTDIR')}"`,
    `  [ -z "\${BASH_ENV-}" ] || fy_s5="${set('FY_USER_BASH_ENV', '$BASH_ENV')}"`,
    'fi',
  ];
}
/** The words after the program, at the very END of the launch line. */
export const START_FILE_WORDS = [1, 2, 4, 5].map(n => `\${fy_s${n}:+-c "$fy_s${n}"}`).join(' ');
export function startFilePrefix(folder: string): readonly string[] {
  return [
    'sh',
    '-c',
    [...startFileLines('"$1"'), 'shift', `exec "$@" ${START_FILE_WORDS}`].join('\n'),
    'fy-codex',
    folder,
  ];
}
