/**
 * The pane's own `PATH`, pinned for the commands a Codex ferret runs.
 *
 * WHY. Codex writes `shell_snapshots/<id>.sh` in the ferret's `CODEX_HOME` and sources it before a login command (the model's
 * default, and `login: true`). That file holds what the person's INTERACTIVE shell file (`.zshrc`) set up, `PATH` included, so
 * an `fy` or `gh` that file puts first (version 4's, the person's own) wins over the ones the pane was started with, and
 * `fy signal done` reached another daemon. `allow_login_shell=false` and `features.shell_snapshot=false` cure it by dropping
 * the whole snapshot (the person's keys and shortcuts with it). Codex replays `shell_environment_policy.set` AFTER the
 * snapshot (`codex-rs/core/src/tools/runtimes/mod.rs`, 0.170.0), so setting `PATH` there puts the pane's folders back in
 * front and keeps everything else the snapshot holds. Measured on 0.170.0 with a real zsh and a `.zshrc`.
 *
 * THE VALUE IS LITERAL. Codex does not expand `$PATH` in it, and the plugin cannot read the pane's `PATH` (the Vault's
 * environment is an opaque handle), so the value is read by `sh` where the pane starts, from the `PATH` the pane really has.
 *
 * ITS PRICE, AND THE ANSWER. An explicit `PATH` also stops Codex from putting its OWN folder in front again (a folder with a
 * random name it makes at every start, holding `apply_patch`, `applypatch` and `codex-linux-sandbox`), so a command that names
 * `apply_patch` would no longer be found. The value therefore starts with a folder Ferretry keeps in the ferret's home, holding
 * two small `sh` files, `apply_patch` and `applypatch`, that run THE CODEX THE LAUNCH STARTS, by its absolute path, with Codex's
 * own `--codex-run-as-apply-patch` argument. That works whatever the program is (a plain binary, a nix wrapper script, an npm
 * script) and links to nothing. `codex-linux-sandbox` and `bwrap` are not shimmed: Codex finds them by its own path, not by
 * the command's `PATH` (measured with a workspace-write ferret). `rg` is still put back by Codex itself (measured). A patch
 * larger than one command argument can hold (128 KiB on Linux) is refused with a sentence, never cut.
 *
 * ONLY WHERE IT HELPS. The pin also drops the folders a person's `.zshrc` adds (a version manager's), so it is made only where
 * `adapters/another-fy.ts` found another `fy` in a usual place; everywhere else the launch is byte for byte what it was, and a
 * `shell_environment_policy.set.PATH` the chosen settings name is the person's (`settingsNamePath`).
 *
 * NEVER SILENT. The launch says in one log line whether it pinned and, when it did not, why. What only the pane knows (a `PATH`
 * holding a quote, a backslash or a line break cannot be one TOML literal) is said by the pane itself, on its own error output.
 */

/** The folder, inside the ferret's Codex home, that holds the shims. */
const PANE_PATH_FOLDER = 'fy-path';

/** The shims' names: what a command types to apply a patch. */
export const APPLY_PATCH_SHIMS = ['apply_patch', 'applypatch'] as const;

/**
 * The three names Codex puts in its own arg0 folder. Two are shimmed above; `codex-linux-sandbox` is found by Codex's own path.
 * The SIT with the real pinned Codex compares this list with what Codex really makes, so a name it renames or adds turns red.
 */
export const CODEX_ARG0_NAMES = ['apply_patch', 'applypatch', 'codex-linux-sandbox'] as const;

/** Where the shims go, for a ferret's Codex home. */
export const panePathFolder = (home: string): string => `${home}/${PANE_PATH_FOLDER}`;

/** The name of the folder inside the home (for the writer, which resolves names inside a root). */
export const PANE_PATH_FOLDER_NAME = PANE_PATH_FOLDER;

/** What a folder in a PATH value may hold: printable ASCII, no quote, no backslash, no `:` (it would be two entries). */
const SAFE_FOLDER = /^\/[ -~]*$/u;
const UNSAFE_PATH_WORD = /['\\:]/u;

/** The sentence that says why `folder` and `executable` cannot be used, or `undefined` when they can. */
export function shimRefusal(folder: string, executable: string): string | undefined {
  if (!SAFE_FOLDER.test(folder) || UNSAFE_PATH_WORD.test(folder))
    return "the ferret's folder for the shims holds a character that cannot sit in a PATH value";
  if (!executable.startsWith('/') || /[\r\n]/u.test(executable))
    return 'the Codex program is not one plain absolute path';
  return undefined;
}

/** One `sh` word holding `value` whatever it holds (a single quote is closed and reopened around itself). */
const shellWord = (value: string): string => `'${value.split("'").join(`'\\''`)}'`;

/** The longest patch one command argument can hold on Linux (`MAX_ARG_STRLEN`), less a margin: bytes. */
const LARGEST_PATCH_BYTES = 131_000;

/**
 * The text of one shim (the file deisy tested byte for byte against Codex's own alias). The patch is the one argument or, with
 * none, standard input with its last newline kept (`$(...)` strips trailing newlines, so one character is added and taken off
 * again); more than one argument, or no patch at all, ends 2 as Codex's own does; a patch too long for one command argument
 * (about 128 KiB on Linux) gets a sentence and exit 1 instead of "Argument list too long". The Codex program is the one word
 * spliced in, quoted by {@link shellWord}.
 */
export function applyPatchShim(executable: string): string {
  return [
    '#!/bin/sh',
    "# Written by Ferretry for this ferret: Codex's own apply_patch for a command typed in a shell.",
    "case $# in 0) p=$(cat; printf x); p=${p%x} ;; 1) p=$1 ;; *) echo 'apply_patch: one patch at a time, as the argument or on standard input' >&2; exit 2 ;; esac",
    '[ -n "$p" ] || { echo \'apply_patch: no patch given\' >&2; exit 2; }',
    `[ "$(printf %s "$p" | wc -c)" -le ${LARGEST_PATCH_BYTES} ] || { echo 'apply_patch: this patch is longer than 128 KiB, send it in smaller parts' >&2; exit 1; }`,
    `exec ${shellWord(executable)} --codex-run-as-apply-patch "$p"`,
    '',
  ].join('\n');
}

/**
 * The `sh` lines that leave `fy_pp` holding the `-c` value (or empty, with a sentence on the error output when the pane's
 * `PATH` cannot be written as one literal). `folder` is a `sh` word (already quoted, or `"$1"`), so a path is never spliced
 * into the script text by this function.
 */
export function panePathLines(folder: string): readonly string[] {
  return [
    'fy_pp=',
    `fy_pd=${folder}`,
    // Printable ASCII only (a folder name that is not UTF-8 stopped a launch), no quote, no backslash, not empty: one TOML literal.
    `if [ -z "$PATH" ] || (LC_ALL=C; case "$PATH" in *[!' '-~]*|*\\'*|*\\\\*) exit 0 ;; esac; exit 1); then`,
    '  echo "Ferretry: this ferret\'s PATH was not pinned: the PATH is empty or holds a quote, a backslash, a line break or a byte that is not printable ASCII" >&2',
    'else',
    `  fy_pp="shell_environment_policy.set.PATH='$fy_pd:$PATH'"`,
    'fi',
  ];
}

/**
 * The words that follow the program in a launch: the `-c` pair, only when {@link panePathLines} found it safe. They stand at the
 * very END of the launch line, so no launch may ever put a bare `--` in it: Codex would read the pair as words of the task.
 */
export const PANE_PATH_WORDS = '${fy_pp:+-c "$fy_pp"}';

/**
 * The command words that run the rest with the pane's `PATH` pinned (see the file header), for a typed launch. Put AFTER the
 * words that set the pane's `PATH` (the pinned copy's `codex-path` prefix), so the value read is the one Codex's own children
 * would have had. `sh` takes the folder as its first argument, so no path is spliced into the script.
 */
export function panePathLaunchPrefix(home: string): readonly string[] {
  const script = [...panePathLines('"$1"'), 'shift', `exec "$@" ${PANE_PATH_WORDS}`].join('\n');
  return ['sh', '-c', script, 'fy-codex', panePathFolder(home)];
}
