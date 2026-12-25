import { describe, expect, test } from 'bun:test';
import {
  START_FILE_NAMES,
  START_FILE_WORDS,
  START_FILES_FOLDER_NAME,
  startFileLines,
  startFilePrefix,
  startFiles,
  startFilesFolder,
  startFilesRefusal,
} from '../../daemon/lib/start-files.ts';

const DIR = '/home/u/.ferretry/ferrets/f1/codex/fy-start';
const OWN = '/state/agent-homes/own-kill';

describe('the four start files', () => {
  test('are exactly the four names, each ending with the line that proves it whole', () => {
    const files = startFiles({ own: OWN, dir: DIR });
    expect(Object.keys(files).sort()).toEqual([...START_FILE_NAMES].sort());
    for (const text of Object.values(files)) expect(text.endsWith('# fy-end\n')).toBe(true);
  });

  test('.zshenv and bash-env prove themselves on their first line: a file that was cut gives everything back first', () => {
    const files = startFiles({ own: OWN, dir: DIR });
    expect(files['.zshenv']?.split('\n')[0]).toBe(
      `[[ "$(<'${DIR}/.zshenv')" == *'# fy-end' ]] || { if [ -n "\${FY_USER_ZDOTDIR-}" ]; then export ZDOTDIR="$FY_USER_ZDOTDIR"; else unset ZDOTDIR; fi; if [ -n "\${FY_USER_BASH_ENV-}" ]; then export BASH_ENV="$FY_USER_BASH_ENV"; else unset BASH_ENV; fi; unset FY_USER_BASH_ENV FY_USER_ZDOTDIR FY_START_UNTIL; [[ -r "\${ZDOTDIR:-$HOME}/.zshenv" ]] && builtin source "\${ZDOTDIR:-$HOME}/.zshenv"; return }`,
    );
    expect(
      files['bash-env']?.startsWith(
        `IFS= read -rd '' _fy_t < '${DIR}/bash-env'; case "$_fy_t" in *'# fy-end'?) unset _fy_t ;;`,
      ),
    ).toBe(true);
    // A cut bash-env still reads the person's own BASH_ENV file (given back first), as plain Codex would.
    expect(files['bash-env']?.split('\n')[0]).toContain(
      '; if [ -r "${BASH_ENV-}" ]; then . "$BASH_ENV"; fi; return 0 ;; esac',
    );
  });

  test('every file puts the folders in front through a PATH that may be read-only (the error goes nowhere) and only once', () => {
    for (const text of Object.values(startFiles({ own: OWN, dir: DIR })).filter(t => t.includes('export PATH='))) {
      expect(text).toContain(`case "$PATH" in '${OWN}':*) ;; *) { export PATH='${OWN}':"$PATH"; } 2>/dev/null ;; esac`);
    }
  });

  test('there is no .zshrc: an interactive zsh belongs to the person; and nothing of the person’s is written by these texts', () => {
    expect(START_FILE_NAMES).not.toContain('.zshrc');
    for (const text of Object.values(startFiles({ own: OWN, dir: DIR })))
      expect(text).not.toMatch(/>\s*["']?\$\{?(HOME|ZDOTDIR)/u);
  });

  test('a folder with a space and a quote stays one word', () => {
    const text = startFiles({ own: "/o w'n", dir: DIR })['.zshenv'] ?? '';
    expect(text).toContain(`'/o w'\\''n'`);
  });

  test('the names are taken away BEFORE the command, outside the snapshot’s outer shell', () => {
    const text = startFiles({ own: OWN, dir: DIR })['.zlogin'] ?? '';
    expect(text).toContain('__CODEX_SNAPSHOT_*) export ZDOTDIR="$_fy_z"');
    expect(text).toContain('unset FY_USER_BASH_ENV FY_USER_ZDOTDIR FY_START_UNTIL');
  });
});

describe('the folder and what may stand in it', () => {
  test('the folder is `fy-start` inside the ferret’s home', () => {
    expect(START_FILES_FOLDER_NAME).toBe('fy-start');
    expect(startFilesFolder('/h/f1/codex')).toBe('/h/f1/codex/fy-start');
  });

  test('a launch with no folder of our own, a relative one, a colon or a byte that is not printable ASCII is refused with a sentence', () => {
    expect(startFilesRefusal([OWN], DIR)).toBeUndefined();
    expect(startFilesRefusal([OWN, '/state/agent-homes/tools'], DIR)).toBeUndefined();
    expect(startFilesRefusal([], DIR)).toContain('no folder');
    for (const bad of ['own', './own', '/a:b', '/a\nb', '/é'])
      expect(startFilesRefusal([bad], DIR)).toContain('plain absolute path');
    expect(startFilesRefusal([OWN], 'fy-start')).toContain('plain absolute path');
  });
});

describe('the launch words', () => {
  test('the lines leave plain Codex when a file cannot be read, and hand over ZDOTDIR and BASH_ENV (and the person’s own) otherwise', () => {
    const text = startFileLines('"$1"').join('\n');
    expect(text).toContain('for fy_sf in .zshenv .zprofile .zlogin bash-env; do');
    expect(text).toContain('[ -f "$fy_sd/$fy_sf" ] && [ -r "$fy_sd/$fy_sf" ] && [ -s "$fy_sd/$fy_sf" ] || fy_ok=');
    expect(text).toContain("shell_environment_policy.set.ZDOTDIR='$fy_sd'");
    expect(text).toContain("shell_environment_policy.set.BASH_ENV='$fy_sd/bash-env'");
    expect(text).toContain("shell_environment_policy.set.FY_USER_ZDOTDIR='$ZDOTDIR'");
    expect(text).toContain("shell_environment_policy.set.FY_USER_BASH_ENV='$BASH_ENV'");
  });

  test('the words stand at the END as optional `-c` pairs, and there is no bare `--` anywhere in them', () => {
    expect(START_FILE_WORDS).toBe(
      '${fy_s1:+-c "$fy_s1"} ${fy_s2:+-c "$fy_s2"} ${fy_s4:+-c "$fy_s4"} ${fy_s5:+-c "$fy_s5"}',
    );
    const prefix = startFilePrefix(DIR);
    expect(prefix.slice(0, 2)).toEqual(['sh', '-c']);
    expect(prefix.at(-1)).toBe(DIR);
    expect(prefix[2]).toContain(`exec "$@" ${START_FILE_WORDS}`);
    expect(prefix[2]).not.toMatch(/(^|\s)--(\s|$)/u);
  });
});
