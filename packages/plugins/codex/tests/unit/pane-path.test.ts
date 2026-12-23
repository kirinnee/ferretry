import { describe, expect, test } from 'bun:test';
import {
  APPLY_PATCH_SHIMS,
  CODEX_ARG0_NAMES,
  PANE_PATH_FOLDER_NAME,
  PANE_PATH_WORDS,
  applyPatchShim,
  panePathFolder,
  panePathLaunchPrefix,
  panePathLines,
  shimRefusal,
} from '../../daemon/lib/pane-path.ts';

describe('the folder and the names', () => {
  test('the shims live in one folder of the ferret home, named for the two things a command types', () => {
    expect(PANE_PATH_FOLDER_NAME).toBe('fy-path');
    expect(panePathFolder('/h/f1')).toBe('/h/f1/fy-path');
    expect([...APPLY_PATCH_SHIMS]).toEqual(['apply_patch', 'applypatch']);
  });

  test("Codex's own arg0 names are the two shimmed ones and the sandbox helper it finds by its own path", () => {
    expect([...CODEX_ARG0_NAMES]).toEqual(['apply_patch', 'applypatch', 'codex-linux-sandbox']);
    for (const name of APPLY_PATCH_SHIMS) expect(CODEX_ARG0_NAMES).toContain(name);
  });
});

describe('what cannot be used', () => {
  test('a plain folder and a plain absolute program are fine, a space in a folder too', () => {
    expect(shimRefusal('/home/p/.ferretry/state/codex/agent-homes/f1/fy-path', '/opt/bin/codex')).toBeUndefined();
    expect(shimRefusal('/home/my name/fy-path', '/opt/bin/codex')).toBeUndefined();
    // A quote in the PROGRAM'S path is escaped when it is spliced in, so it is no reason to refuse.
    expect(shimRefusal('/h/fy-path', "/opt/it's/codex")).toBeUndefined();
  });

  test('a folder that cannot sit in a PATH value is refused with a sentence', () => {
    for (const folder of [
      'relative/fy-path',
      "/h/it's/fy-path",
      '/h/a\\b/fy-path',
      '/h/a:b/fy-path',
      '/h/é/fy-path',
      '/h/a\tb/fy-path',
      '/h/a\nb',
    ])
      expect(shimRefusal(folder, '/opt/bin/codex')).toContain('cannot sit in a PATH value');
  });

  test('a Codex program that is not one plain absolute path is refused with a sentence', () => {
    for (const executable of ['codex', './codex', '/opt/bin/co\ndex', '/opt/bin/co\rdex'])
      expect(shimRefusal('/h/fy-path', executable)).toContain('not one plain absolute path');
  });
});

describe('the shim text', () => {
  const text = applyPatchShim('/opt/bin/codex');
  const lines = text.split('\n');

  test('it is an sh file that ends with a newline and says whose it is', () => {
    expect(lines[0]).toBe('#!/bin/sh');
    expect(lines[1]).toContain('Written by Ferretry');
    expect(text.endsWith('\n')).toBe(true);
  });

  test('the patch is the one argument, or standard input with its last newline kept; two arguments end 2', () => {
    const take = lines.find(line => line.startsWith('case $# in'));
    expect(take).toBe(
      "case $# in 0) p=$(cat; printf x); p=${p%x} ;; 1) p=$1 ;; *) echo 'apply_patch: one patch at a time, as the argument or on standard input' >&2; exit 2 ;; esac",
    );
  });

  test('no patch ends 2 and a patch over 131000 bytes gets a sentence and ends 1', () => {
    expect(text).toContain(`[ -n "$p" ] || { echo 'apply_patch: no patch given' >&2; exit 2; }`);
    expect(text).toContain(
      `[ "$(printf %s "$p" | wc -c)" -le 131000 ] || { echo 'apply_patch: this patch is longer than 128 KiB, send it in smaller parts' >&2; exit 1; }`,
    );
  });

  test("it runs the started Codex by its absolute path with Codex's own argument, last, and nothing after", () => {
    expect(lines.at(-2)).toBe(`exec '/opt/bin/codex' --codex-run-as-apply-patch "$p"`);
    expect(lines.at(-1)).toBe('');
  });

  test("a quote in the program's path is closed and reopened, so it cannot end the word", () => {
    expect(applyPatchShim("/opt/it's/codex")).toContain(`exec '/opt/it'\\''s/codex' --codex-run-as-apply-patch "$p"`);
  });
});

describe('the lines that read the pane PATH', () => {
  const lines = panePathLines('"$1"');

  test('they start empty, take the folder as given, and set the value only in the else of one test', () => {
    expect(lines[0]).toBe('fy_pp=');
    expect(lines[1]).toBe('fy_pd="$1"');
    expect(lines.at(-3)).toBe('else');
    expect(lines.at(-2)).toBe(`  fy_pp="shell_environment_policy.set.PATH='$fy_pd:$PATH'"`);
    expect(lines.at(-1)).toBe('fi');
  });

  test('the test refuses an empty PATH and any byte outside printable ASCII, a quote or a backslash, in the C locale', () => {
    const test = lines[2] ?? '';
    expect(test).toStartWith('if [ -z "$PATH" ] || (LC_ALL=C; case "$PATH" in');
    expect(test).toContain("*[!' '-~]*");
    expect(test).toContain("*\\'*");
    expect(test).toContain('*\\\\*');
  });

  test('a refused PATH is said on the error output, never silently', () => {
    expect(lines[3]).toContain('>&2');
    expect(lines[3]).toContain('was not pinned');
  });

  test('a folder given as a quoted word is spliced as that word, never as text of the script', () => {
    expect(panePathLines("'/h/f1/fy-path'")[1]).toBe("fy_pd='/h/f1/fy-path'");
  });
});

describe('the launch prefix', () => {
  const prefix = panePathLaunchPrefix('/h/f1');

  test('it is sh -c with the script, a name for $0, and the folder as the first argument', () => {
    expect(prefix.slice(0, 2)).toEqual(['sh', '-c']);
    expect(prefix.slice(3)).toEqual(['fy-codex', '/h/f1/fy-path']);
  });

  test('the script reads the folder from "$1", drops it, and runs the rest with the -c pair only when one was made', () => {
    const script = prefix[2] ?? '';
    expect(script).toContain('fy_pd="$1"');
    expect(script.split('\n').slice(-2)).toEqual(['shift', `exec "$@" ${PANE_PATH_WORDS}`]);
    expect(PANE_PATH_WORDS).toBe('${fy_pp:+-c "$fy_pp"}');
    expect(script).not.toContain('/h/f1');
  });
});
