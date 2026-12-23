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
 * ITS PRICE, AND THE ANSWER. An explicit `PATH` also stops Codex from putting its OWN folders in front again: `apply_patch`,
 * `applypatch` and `codex-linux-sandbox` (a folder with a random name Codex makes at every start) are no longer found when a
 * command names them. So the value starts with a folder Ferretry keeps in the ferret's home, holding links with those names to
 * the Codex executable (Codex dispatches on the name it was started as, which is all its own folder is). `rg` is still put back
 * by Codex itself (measured). Only a real executable gets the links: a wrapper script would run the wrong program under those
 * names, and then the launch is left exactly as it was.
 *
 * ONLY WHERE IT HELPS. The pin also drops the folders a person's `.zshrc` adds (a version manager's), so it is made only where
 * `adapters/another-fy.ts` found another `fy` in a usual place; everywhere else the launch is byte for byte what it was, and a
 * `shell_environment_policy.set.PATH` the chosen settings name is the person's (`settingsNamePath`).
 *
 * NOTHING GUESSED. A `PATH` that is empty or holds a quote, a backslash or a line break (it could not be written as one TOML
 * literal), a folder that cannot be made, a link that cannot be made: no flag, the launch is today's.
 */
/** The folder, inside the ferret's Codex home, that holds the links. */
const PANE_PATH_FOLDER = 'fy-path';

/** The names Codex's own arg0 folder holds: each is the Codex executable started under that name. */
export const CODEX_ARG0_NAMES = ['apply_patch', 'applypatch', 'codex-linux-sandbox'] as const;

/** Where the links go, for a ferret's Codex home. */
export const panePathFolder = (home: string): string => `${home}/${PANE_PATH_FOLDER}`;

/** Whether `value` may sit unescaped in a `sh` single-quoted TOML literal: no quote, no backslash, no line break. */
const SAFE = "*\\'*|*\\\\*|*'\n'*|*'\r'*";

/**
 * The `sh` lines that leave `fy_pp` holding the `-c` value (or empty). `folder` and `executable` are `sh` words
 * (already quoted, or `"$1"`), so a path is never spliced into the script text by this function.
 */
export function panePathLines(folder: string, executable: string): readonly string[] {
  return [
    'fy_pp=',
    `fy_pd=${folder}; fy_px=${executable}`,
    // A script starts with `#!`: a wrapper (nix, a launcher) would run the wrong program under the arg0 names.
    `if [ "$(head -c 2 "$fy_px" 2>/dev/null)" != '#!' ] && mkdir -p "$fy_pd" 2>/dev/null; then`,
    '  fy_ok=1',
    `  for fy_n in ${CODEX_ARG0_NAMES.join(' ')}; do ln -sfn "$fy_px" "$fy_pd/$fy_n" 2>/dev/null || fy_ok=; done`,
    '  case "$PATH" in',
    `    ''|${SAFE}) fy_ok= ;;`,
    '  esac',
    `  [ -z "$fy_ok" ] || fy_pp="shell_environment_policy.set.PATH='$fy_pd:$PATH'"`,
    'fi',
  ];
}

/** The words that follow the program in a launch: the `-c` pair, only when {@link panePathLines} found it safe. */
export const PANE_PATH_WORDS = '${fy_pp:+-c "$fy_pp"}';

/**
 * The command words that run the rest with the pane's `PATH` pinned (see the file header), for a typed launch. Put AFTER the
 * words that set the pane's `PATH` (the pinned copy's `codex-path` prefix), so the value read is the one Codex's own children
 * would have had. `sh` takes the folder and the executable as its first two arguments, so no path is spliced into the script.
 */
export function panePathLaunchPrefix(home: string, executable: string): readonly string[] {
  const script = [...panePathLines('"$1"', '"$2"'), 'shift 2', `exec "$@" ${PANE_PATH_WORDS}`].join('\n');
  return ['sh', '-c', script, 'fy-codex', panePathFolder(home), executable];
}
