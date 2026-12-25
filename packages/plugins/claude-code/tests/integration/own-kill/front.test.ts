import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OWN_KILL_ENV } from '@ferretry/core-ferrets/contract';
import { claudeOwnKillCommand } from '../../../daemon/lib/harness/signal-hook.ts';

/**
 * What a script calls is ours too, under Claude: the hook's `_fy_own_front` puts our folder first on PATH, at the start and at
 * every `cd` under zsh, after a person's own direnv helper. The helper here is a STAND-IN with the real one's behaviour that
 * matters (it follows `cd`, restores the PATH from before the project and keeps a cache keyed by the PATH it was made with,
 * counting every refill); no file of anybody's is copied. The files of the process-ending pair are made-up stand-ins that print a word.
 */
const WORD = ['pk', 'ill'].join('');
const WORD2 = ['kill', 'all'].join('');
const shells = ['bash', 'zsh'].filter(name => Bun.which(name) !== null);
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "fy-own-front it's-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const HELPER = `
_h_sync() {
  [ -n "\${_H_ASK-}" ] && return 0
  _h_d=$PWD; _h_r=
  while [ -n "$_h_d" ]; do if [ -f "$_h_d/.envrc" ]; then _h_r=$_h_d; break; fi; _h_d=\${_h_d%/*}; done
  [ "$_h_r" = "\${_H_LOADED-}" ] && return 0
  if [ -n "\${_H_LOADED-}" ]; then PATH=$_H_BASE; export PATH; _H_LOADED=; fi
  [ -z "$_h_r" ] && return 0
  _H_BASE=$PATH
  _h_c="$_H_CACHE/\${_h_r##*/}"
  if [ "$(cat "$_h_c" 2>/dev/null)" != "$PATH" ]; then echo reload >> "$_H_COUNT"; _H_ASK=1; ( cd "$_h_r" && printf %s "$PATH" ) > "$_h_c"; _H_ASK=; fi
  PATH="$_h_r/bin:$PATH"; export PATH; _H_LOADED=$_h_r
}
_h_sync
if [ -n "$ZSH_VERSION" ]; then eval 'typeset -ga chpwd_functions; chpwd_functions+=(_h_sync)'; fi
`;

interface World {
  readonly ours: string;
  readonly a: string;
  readonly b: string;
  readonly cache: string;
  readonly count: string;
  readonly dir: string;
}
let worlds = 0;
function world(): World {
  worlds += 1;
  const dir = join(root, `w${worlds}`);
  const stand = (folder: string, word: string): void => {
    mkdirSync(folder, { recursive: true });
    for (const name of [WORD, WORD2]) {
      writeFileSync(join(folder, name), `#!/bin/sh\necho ${word}\n`);
      chmodSync(join(folder, name), 0o755);
    }
  };
  const ours = join(dir, "our folder's own");
  const a = join(dir, 'A');
  const b = join(dir, 'B');
  stand(ours, 'OURS');
  stand(join(a, 'bin'), 'REAL-A');
  stand(join(b, 'bin'), 'REAL-B');
  stand(join(dir, 'wrapper'), 'REAL-W');
  for (const project of [a, b]) {
    writeFileSync(join(project, '.envrc'), '');
    writeFileSync(join(project, 'sh.sh'), `#!/bin/sh\n${WORD}\n`, { mode: 0o755 });
    writeFileSync(join(project, 'bash.sh'), `#!/usr/bin/env bash\n${WORD}\n`, { mode: 0o755 });
  }
  const cache = join(dir, 'cache');
  mkdirSync(cache);
  return { ours, a, b, cache, count: join(dir, 'count'), dir };
}

/** The hook's own output for a folder, appended to a file that already holds `before`. */
function hook(w: World, name: string, before: string, folder = w.ours): string {
  const file = join(w.dir, name);
  writeFileSync(file, before);
  const result = Bun.spawnSync(['sh', '-c', claudeOwnKillCommand()], {
    env: { PATH: '/usr/bin:/bin', CLAUDE_ENV_FILE: file, [OWN_KILL_ENV]: folder },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.length + result.stderr.length).toBe(0);
  return file;
}

function run(shell: string, w: World, files: readonly string[], command: string, path?: string, cwd?: string) {
  const modules =
    shell === 'zsh' && process.env.MODULE_PATH !== undefined
      ? `module_path=(${JSON.stringify(process.env.MODULE_PATH)} $module_path)\n`
      : '';
  const source = modules + files.map(file => `. ${JSON.stringify(file)}`).join('\n');
  const result = Bun.spawnSync([Bun.which(shell) ?? shell, '-c', `${source}\n${command}`], {
    cwd: cwd ?? w.a,
    env: {
      PATH: path ?? `${join(w.dir, 'wrapper')}:/usr/bin:/bin`,
      _H_COUNT: w.count,
      _H_CACHE: w.cache,
      // a zsh unpacked outside /usr (a test server without zsh) finds its modules through this
      ...(process.env.MODULE_PATH === undefined ? {} : { MODULE_PATH: process.env.MODULE_PATH }),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    out: new TextDecoder().decode(result.stdout).trim().split('\n'),
    err: new TextDecoder().decode(result.stderr),
  };
}
const reloads = (w: World): number => {
  try {
    return readFileSync(w.count, 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
};

for (const shell of shells) {
  describe(`${shell}: our folder first behind a person's helper`, () => {
    const FIVE = [
      ['typed', WORD],
      ['bash -c', `bash -c '${WORD}'`],
      ['a bash script', './bash.sh'],
      ['an sh script', './sh.sh'],
      ['a task runner (sh -c)', `sh -c '${WORD}'`],
    ] as const;

    test('the five ways take ours, in the project the ferret started in', () => {
      const w = world();
      const file = hook(w, 'env.sh', HELPER);
      for (const [name, command] of FIVE)
        expect({ name, out: run(shell, w, [file], command).out }).toEqual({ name, out: ['OURS'] });
    });

    test('red without the change: without our function the project procps comes first for a new shell', () => {
      const w = world();
      const file = join(w.dir, 'env-today.sh');
      writeFileSync(file, HELPER);
      expect(run(shell, w, [file], `bash -c '${WORD}'`).out).toEqual(['REAL-A']);
    });

    test.skipIf(shell !== 'zsh')('`cd B && …` takes ours in every one of the five ways', () => {
      const w = world();
      const file = hook(w, 'env.sh', HELPER);
      for (const [name, command] of FIVE) {
        const inB = command.startsWith('./') ? `${command}` : command;
        expect({ name, out: run(shell, w, [file], `cd ${JSON.stringify(w.b)} && ${inB}`).out }).toEqual({
          name,
          out: ['OURS'],
        });
      }
    });

    test.skipIf(shell !== 'zsh')(
      'reloads exactly as often as the helper alone, also for `cd B && cd A && cd B` in ONE command',
      () => {
        const counts: number[] = [];
        for (const withUs of [false, true]) {
          const w = world();
          const file = join(w.dir, 'env.sh');
          if (withUs) hook(w, 'env.sh', HELPER);
          else writeFileSync(file, HELPER);
          run(shell, w, [file], 'true'); // fills A's cache
          writeFileSync(w.count, '');
          run(
            shell,
            w,
            [file],
            `cd ${JSON.stringify(w.b)} && cd ${JSON.stringify(w.a)} && cd ${JSON.stringify(w.b)} && true`,
          );
          const first = reloads(w);
          for (let i = 0; i < 5; i += 1)
            run(
              shell,
              w,
              [file],
              `cd ${JSON.stringify(w.b)} && cd ${JSON.stringify(w.a)} && cd ${JSON.stringify(w.b)} && true`,
            );
          counts.push(first, reloads(w) - first);
        }
        expect(JSON.stringify({ withUs: counts.slice(2) })).toBe(JSON.stringify({ withUs: counts.slice(0, 2) }));
        expect(counts[1]).toBe(0); // five more such commands refill nothing
      },
    );

    test('PATH after it: our folder, then exactly what was there in order, none lost, none twice', () => {
      const w = world();
      const file = hook(w, 'env.sh', '');
      const cases: [string, string][] = [
        ['/x:/y z:/w', `${w.ours}:/x:/y z:/w`],
        [`/x:${w.ours}:/w`, `${w.ours}:/x:/w`],
        [`${w.ours}:/x`, `${w.ours}:/x`],
        [w.ours, w.ours],
        ['/x::/y', `${w.ours}:/x::/y`],
      ];
      for (const [before, after] of cases)
        expect(run(shell, w, [file], 'printf %s "$PATH"', before).out.join('\n')).toBe(after);
    });

    test('a folder that is gone leaves PATH as it is', () => {
      const w = world();
      const file = hook(w, 'env.sh', '');
      rmSync(w.ours, { recursive: true });
      expect(run(shell, w, [file], 'printf %s "$PATH"', '/x:/y').out).toEqual(['/x:/y']);
    });

    test('read twice (resume, compact): PATH once, and under zsh our function once in chpwd_functions', () => {
      const w = world();
      const file = hook(w, 'env.sh', '');
      const probe = shell === 'zsh' ? 'print -r -- "${(j: :)chpwd_functions}"; ' : '';
      const out = run(shell, w, [file, file], `${probe}printf %s "$PATH"`, '/x:/y').out;
      expect(out.at(-1)).toBe(`${w.ours}:/x:/y`);
      if (shell === 'zsh') expect(out[0]).toBe('_fy_own_back _fy_own_front');
    });

    test.skipIf(shell !== 'zsh')(
      'leaving a project for a folder with no .envrc and back reloads exactly as often as the helper alone',
      () => {
        const rows: Record<string, number[]> = {};
        const outside = (w: World) => w.dir;
        for (const withUs of [false, true]) {
          const w = world();
          const file = join(w.dir, 'env.sh');
          if (withUs) hook(w, 'env.sh', HELPER);
          else writeFileSync(file, HELPER);
          run(shell, w, [file], 'true'); // a warm start in project A fills its cache
          writeFileSync(w.count, '');
          for (let i = 0; i < 5; i += 1)
            run(shell, w, [file], `cd ${JSON.stringify(w.a)} && true`, undefined, outside(w));
          const fromOutside = reloads(w);
          writeFileSync(w.count, '');
          for (let i = 0; i < 5; i += 1)
            run(shell, w, [file], `cd ${JSON.stringify(outside(w))}; cd ${JSON.stringify(w.a)}; true`);
          const there = reloads(w);
          rows[withUs ? 'us' : 'alone'] = [fromOutside, there];
        }
        expect(rows.us).toEqual(rows.alone);
        expect(rows.alone).toEqual([0, 0]);
      },
    );

    test.skipIf(shell !== 'zsh')(
      'our PATH is still first after leaving a project for a folder with no .envrc and back',
      () => {
        const w = world();
        const file = hook(w, 'env.sh', HELPER);
        const out = run(
          shell,
          w,
          [file],
          `cd ${JSON.stringify(w.dir)}; cd ${JSON.stringify(w.a)}; ${WORD}; bash -c '${WORD}'`,
        ).out;
        expect(out).toEqual(['OURS', 'OURS']);
      },
    );

    const CD_FORMS = [
      ['( cd B && … )', (b: string, c: string) => `( cd ${JSON.stringify(b)} && ${c} )`],
      ['x=$( cd B && … )', (b: string, c: string) => `x=$( cd ${JSON.stringify(b)} && ${c} ); printf %s "$x"`],
      [
        'a function of the ferret’s own that cds',
        (b: string, c: string) => `f() { cd ${JSON.stringify(b)}; ${c}; }; f`,
      ],
      ['an eval’d cd', (b: string, c: string) => `eval "cd '${b.replaceAll("'", "'\\\\''")}' && ${c}"`],
    ] as const;

    test.skipIf(shell !== 'zsh')(
      'a ferret’s own cd in a subshell, a substitution, its own function or an eval takes ours',
      () => {
        for (const [name, form] of CD_FORMS) {
          const w = world();
          const file = hook(w, 'env.sh', HELPER);
          for (const command of ['./bash.sh', WORD]) {
            const got = run(shell, w, [file], form(w.b, command));
            expect(JSON.stringify({ name, command, out: got.out.at(-1), err: got.err })).toBe(
              JSON.stringify({ name, command, out: 'OURS', err: '' }),
            );
          }
        }
      },
    );

    test.skipIf(shell !== 'zsh')('the same cds reload exactly as often as the helper alone', () => {
      for (const [name, form] of CD_FORMS) {
        const counts: number[][] = [];
        for (const withUs of [false, true]) {
          const w = world();
          const file = join(w.dir, 'env.sh');
          if (withUs) hook(w, 'env.sh', HELPER);
          else writeFileSync(file, HELPER);
          run(shell, w, [file], 'true'); // a warm start in project A
          run(shell, w, [file], form(w.b, 'true')); // and B's cache filled once
          const row: number[] = [];
          for (const command of [form(w.b, 'true'), form(w.a, 'true'), form(w.dir, 'true')]) {
            writeFileSync(w.count, '');
            for (let i = 0; i < 3; i += 1) run(shell, w, [file], command);
            row.push(reloads(w));
          }
          counts.push(row);
        }
        expect(JSON.stringify({ name, withUs: counts[1] })).toBe(JSON.stringify({ name, withUs: counts[0] }));
      }
    });

    test.skipIf(shell !== 'zsh')(
      'under ksh_arrays a person’s own chpwd functions all stay, in order, however often the file is read',
      () => {
        const w = world();
        const options = join(w.dir, 'options.sh');
        writeFileSync(options, 'setopt ksh_arrays\n');
        const own = join(w.dir, 'own-fns.sh');
        writeFileSync(own, "_mine1() { :; }; _mine2() { :; }; eval 'chpwd_functions+=(_mine1 _mine2)'\n");
        const file = hook(w, 'env.sh', '');
        for (const reads of [[file], [file, file]]) {
          const out = run(shell, w, [options, own, ...reads], 'print -r -- "${chpwd_functions[*]}"').out;
          expect(out.at(-1)).toBe('_fy_own_back _mine1 _mine2 _fy_own_front');
        }
      },
    );

    test.skipIf(shell !== 'zsh')(
      'a ferret’s own IFS (a comma) does not make the helper’s cd look like the ferret’s',
      () => {
        const rows: number[][] = [];
        for (const withUs of [false, true]) {
          const w = world();
          const file = join(w.dir, 'env.sh');
          if (withUs) hook(w, 'env.sh', HELPER);
          else writeFileSync(file, HELPER);
          const ifs = join(w.dir, 'ifs.sh');
          writeFileSync(ifs, "IFS=','\n");
          run(shell, w, [ifs, file], 'true'); // a warm start in project A
          run(shell, w, [ifs, file], `cd ${JSON.stringify(w.b)} && true`); // and B's cache filled once
          writeFileSync(w.count, '');
          const row: number[] = [];
          for (let i = 0; i < 3; i += 1) {
            run(
              shell,
              w,
              [ifs, file],
              `cd ${JSON.stringify(w.b)} && cd ${JSON.stringify(w.a)} && cd ${JSON.stringify(w.b)} && true`,
            );
            row.push(reloads(w));
          }
          rows.push(row);
        }
        expect(JSON.stringify({ withUs: rows[1] })).toBe(JSON.stringify({ withUs: rows[0] }));
      },
    );

    test('a PATH that anyone changed since is never touched by the giving back', () => {
      const w = world();
      const file = hook(w, 'env.sh', '');
      const out = run(shell, w, [file], 'PATH=/changed:$PATH; _fy_own_back; printf %s "$PATH"', '/x:/y').out;
      expect(out.at(-1)).toBe(`/changed:${w.ours}:/x:/y`);
    });

    test('a PATH that is still exactly ours is given back, then ours comes first again', () => {
      const w = world();
      const file = hook(w, 'env.sh', '');
      const out = run(
        shell,
        w,
        [file],
        '_fy_own_back; printf "%s\\n" "$PATH"; _fy_own_front; printf %s "$PATH"',
        '/x:/y',
      ).out;
      expect(out).toEqual(['/x:/y', `${w.ours}:/x:/y`]);
    });

    test.skipIf(shell !== 'zsh')(
      'our two functions sit around a person’s helper: back first, front last, each once',
      () => {
        const w = world();
        const file = hook(w, 'env.sh', HELPER);
        const out = run(shell, w, [file], 'print -r -- "${(j: :)chpwd_functions}"').out;
        expect(out.at(-1)).toBe('_fy_own_back _h_sync _fy_own_front');
      },
    );

    test.skipIf(shell !== 'zsh')(
      'a person’s zsh options (ksh_arrays, warn_create_global, no_unset, sh_word_split) print nothing',
      () => {
        const w = world();
        const options = join(w.dir, 'options.sh');
        writeFileSync(options, 'setopt ksh_arrays warn_create_global no_unset sh_word_split\n');
        const file = hook(w, 'env.sh', '');
        const result = run(
          shell,
          w,
          [options, file, file],
          `cd ${JSON.stringify(w.b)}; cd ${JSON.stringify(w.a)}; printf %s "$PATH"`,
          '/x:/y',
        );
        expect(result.err).toBe('');
        expect(result.out.at(-1)).toBe(`${w.ours}:/x:/y`);
      },
    );

    test('a person’s start file may set -u: nothing is printed, nothing fails, PATH is right', () => {
      const w = world();
      const strict = join(w.dir, 'strict.sh');
      writeFileSync(strict, 'set -u\n');
      const file = hook(w, 'env.sh', '');
      const result = run(shell, w, [strict, file, file], 'printf %s "$PATH"', '/x:/y');
      expect(result.err).toBe('');
      expect(result.out.at(-1)).toBe(`${w.ours}:/x:/y`);
    });

    test('a person’s own pkill function or alias wins, and a person’s own chpwd function still runs', () => {
      const w = world();
      const file = hook(w, 'env.sh', HELPER);
      const own = join(w.dir, 'own.sh');
      writeFileSync(
        own,
        `${WORD}() { echo THEIRS; }\n${shell === 'zsh' ? "_mine() { echo MINE; }; eval 'chpwd_functions+=(_mine)'\n" : ''}`,
      );
      const out = run(shell, w, [file, own], `${WORD}; cd ${JSON.stringify(w.b)}`).out;
      expect(out[0]).toBe('THEIRS');
      if (shell === 'zsh') expect(out).toContain('MINE');
    });

    test.skipIf(shell !== 'zsh')(
      'if ours ever came first, only a `cd` into another project falls back to today; nothing breaks',
      () => {
        const w = world();
        const mine = hook(w, 'ours-first.sh', '');
        const both = join(w.dir, 'order.sh');
        writeFileSync(both, `${readFileSync(mine, 'utf8')}\n${HELPER}`);
        const start = run(shell, w, [both], `bash -c '${WORD}'`);
        const moved = run(shell, w, [both], `cd ${JSON.stringify(w.b)} && bash -c '${WORD}'`);
        expect(start.err).toBe('');
        expect(moved.err).toBe('');
        expect(moved.out).toEqual(['REAL-B']);
      },
    );

    test('the folder of our two programs holds nothing else after the hook ran', () => {
      const w = world();
      hook(w, 'env.sh', '');
      expect(readdirSync(w.ours).sort()).toEqual([WORD2, WORD].sort());
    });
  });
}

describe('the hook with a session file that is missing, empty, read-only or broken', () => {
  const cases: [string, (dir: string) => string | undefined][] = [
    ['unset', () => undefined],
    ['empty', () => ''],
    ['a folder that does not exist', dir => join(dir, 'nodir', 'x.sh')],
    ['a file that is not there yet', dir => join(dir, 'new.sh')],
    [
      'an empty file',
      dir => {
        const file = join(dir, 'empty.sh');
        writeFileSync(file, '');
        return file;
      },
    ],
    [
      'a read-only file',
      dir => {
        const file = join(dir, 'ro.sh');
        writeFileSync(file, '# x\n');
        chmodSync(file, 0o444);
        return file;
      },
    ],
    [
      'a read-only folder',
      dir => {
        const folder = join(dir, 'rodir');
        mkdirSync(folder);
        chmodSync(folder, 0o555);
        return join(folder, 'f.sh');
      },
    ],
    [
      'a directory',
      dir => {
        const folder = join(dir, 'adir');
        mkdirSync(folder);
        return folder;
      },
    ],
    [
      'a broken file',
      dir => {
        const file = join(dir, 'broken.sh');
        writeFileSync(file, Buffer.from([0, 1, 2, 0x27, 0x22, 0x28]));
        return file;
      },
    ],
  ];
  for (const [name, make] of cases) {
    test(`${name}: exit 0, nothing printed`, () => {
      const dir = join(root, `broken-${name.replaceAll(' ', '-')}`);
      mkdirSync(dir, { recursive: true });
      const target = make(dir);
      const env: Record<string, string> = { PATH: '/usr/bin:/bin', [OWN_KILL_ENV]: '/some/folder' };
      if (target !== undefined) env.CLAUDE_ENV_FILE = target;
      const result = Bun.spawnSync(['sh', '-c', claudeOwnKillCommand()], { env, stdout: 'pipe', stderr: 'pipe' });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.length + result.stderr.length).toBe(0);
    });
  }
});
