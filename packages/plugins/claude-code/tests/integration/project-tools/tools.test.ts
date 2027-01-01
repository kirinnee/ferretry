import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  appendFileSync,
  copyFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KEPT_TOOLS_FILE, KEPT_TOOLS_PREFIX, OWN_KILL_ENV } from '@ferretry/core-ferrets/contract';
import { isConnectionVariableName } from '@ferretry/std';
import { TOKEN_LAUNCH_SETTINGS_ENV } from '../../../daemon/lib/harness/launch.ts';
import {
  claudeProjectToolsCommand,
  claudeToolsModeCommand,
  MODE_SECONDS,
} from '../../../daemon/lib/harness/project-tools-hook.ts';
import { claudeOwnKillCommand } from '../../../daemon/lib/harness/signal-hook.ts';

/**
 * A project's own tools in Claude's shell (docs/project-tools.md), run the way Claude runs it: the two hooks as `sh -c <text>`, then
 * each command as a new shell that reads the environment file first. Every folder, name and value is made up; the home is the row's
 * own. Each row runs in bash and in zsh (where there is one), with a stand-in for direnv, and with the real one where it is installed.
 */
const shells = ['bash', 'zsh'].filter(name => Bun.which(name) !== null);
const REAL = Bun.which('direnv');
const direnvs = ['stand-in', ...(REAL === null ? [] : ['real'])] as const;
const STAND_IN = join(import.meta.dir, '../../support/stand-in-direnv.sh');
const SYSTEM = [
  ...new Set(['bash', 'sed', 'cat', 'sha256sum', 'timeout', 'dd', 'id'].flatMap(name => Bun.which(name) ?? [])),
]
  .map(file => file.slice(0, file.lastIndexOf('/')))
  .filter((folder, at, all) => all.indexOf(folder) === at)
  .join(':');

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "fy-tools it's-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface World {
  readonly shell: string;
  readonly dir: string;
  readonly home: string;
  /** The project folder, which has no `.envrc`; `lantern` and `kettle` below it do. */
  readonly meadows: string;
  readonly session: string;
  readonly runtime: string;
  readonly envFile: string;
  readonly env: Record<string, string>;
}
let worlds = 0;

/** A folder with one tool of its own, a counter of how often its `.envrc` ran, and the lines given. */
function project(w: World, name: string, lines = '', allowed = true): string {
  const folder = join(w.meadows, name);
  mkdirSync(join(folder, 'bin'), { recursive: true });
  writeFileSync(
    join(folder, 'bin', `${name.replaceAll(/[^a-z]/gu, '')}-tool`),
    `#!/bin/sh\necho "tool of ${name.replaceAll(/[^a-z]/gu, '')}"\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(folder, '.envrc'), `echo run >> "$HOME/runs"\nPATH_add bin\n${lines}\n`);
  if (allowed) direnv(w, folder, 'allow');
  return folder;
}
function direnv(w: World, folder: string, verb: string): void {
  const done = Bun.spawnSync(['direnv', verb], {
    cwd: folder,
    env: { PATH: w.env.PATH ?? '', HOME: w.home },
    stderr: 'pipe',
  });
  if (done.exitCode !== 0) throw new Error(new TextDecoder().decode(done.stderr));
}
const count = (w: World, file: 'runs' | 'direnv.starts'): number => {
  const at = join(w.home, file);
  return existsSync(at) ? readFileSync(at, 'utf8').split('\n').filter(Boolean).length : 0;
};
/** The mode hook, with the input Claude gives it for one Bash call. */
function mode(
  w: World,
  word: string,
  input = `{"session_id":"a","cwd":"/x","permission_mode":"${word}","tool_name":"Bash","tool_input":{"command":"ls"}}`,
) {
  const done = Bun.spawnSync(['sh', '-c', claudeToolsModeCommand()], {
    env: w.env,
    stdin: Buffer.from(input),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect({ code: done.exitCode, out: done.stdout.length, err: done.stderr.length }).toEqual({
    code: 0,
    out: 0,
    err: 0,
  });
}
function start(w: World, before = '', text = claudeProjectToolsCommand()): void {
  writeFileSync(w.envFile, before);
  for (const command of [claudeOwnKillCommand(), text]) {
    const done = Bun.spawnSync(['sh', '-c', command], {
      env: { ...w.env, CLAUDE_ENV_FILE: w.envFile },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect({ code: done.exitCode, out: done.stdout.length, err: done.stderr.length }).toEqual({
      code: 0,
      out: 0,
      err: 0,
    });
  }
}
/** One command of the ferret: a new shell that reads the environment file, then runs the line. */
function run(w: World, line: string, cwd = w.meadows, env: Record<string, string> = {}, files = [w.envFile]) {
  const modules =
    w.shell === 'zsh' && process.env.MODULE_PATH !== undefined
      ? `module_path=(${JSON.stringify(process.env.MODULE_PATH)} $module_path)\n`
      : '';
  const source = files.map(file => `. ${JSON.stringify(file)}`).join('\n');
  const done = Bun.spawnSync([Bun.which(w.shell) ?? w.shell, '-c', `${modules}${source}\n${line}`], {
    cwd,
    env: {
      ...w.env,
      ...env,
      ...(process.env.MODULE_PATH === undefined ? {} : { MODULE_PATH: process.env.MODULE_PATH }),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    out: new TextDecoder().decode(done.stdout).trimEnd(),
    err: new TextDecoder().decode(done.stderr).trimEnd(),
    code: done.exitCode,
  };
}
/** As on a computer without a runtime folder: the start hook has written an empty place for what is kept. */
function forgetRuntime(w: World): void {
  const text = readFileSync(w.envFile, 'utf8');
  writeFileSync(w.envFile, text.replace(/^_fy_own_tools_kept=.*$/mu, "_fy_own_tools_kept=''"));
}
const allNames = (folder: string): readonly string[] =>
  existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String) : [];
/** Every file below a folder, as one text. */
const allText = (folder: string): string =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
        .join('\n')
    : '';

const BLOCKED = (name: string): string =>
  `ferretry: tools of ${name} not loaded: the person has not allowed its .envrc as it is now. Ask them to run "direnv allow" there; do not run it yourself.`;
const FAILED = (name: string): string =>
  `ferretry: tools of ${name} not loaded: its .envrc ended with an error. The person sees why with "direnv exec . true" there.`;

for (const shell of shells)
  for (const kind of direnvs) {
    const world = (): World => {
      worlds += 1;
      const dir = join(root, `w${worlds}`);
      const [home, tools, session, runtime, own, meadows, tmp] = [
        'home',
        'tools',
        'session',
        'runtime',
        'state/own',
        'meadows',
        'tmp',
      ].map(name => {
        mkdirSync(join(dir, name), { recursive: true });
        return join(dir, name);
      }) as [string, string, string, string, string, string, string];
      chmodSync(runtime, 0o700);
      if (kind === 'real') symlinkSync(REAL ?? '', join(tools, 'direnv'));
      else {
        copyFileSync(STAND_IN, join(tools, 'direnv'));
        chmodSync(join(tools, 'direnv'), 0o755);
      }
      return {
        shell,
        dir,
        home,
        meadows,
        session,
        runtime,
        envFile: join(dir, 'env.sh'),
        env: {
          PATH: `${tools}:${SYSTEM}:/usr/bin:/bin`,
          HOME: home,
          FY_HOME: join(dir, 'state'),
          FY_SESSION_ID: 'ferret-1',
          FY_MEDIA_DIR: join(session, 'media'),
          XDG_RUNTIME_DIR: runtime,
          TMPDIR: tmp,
          [OWN_KILL_ENV]: own,
        },
      };
    };
    /** A world whose ferret has started and whose next command asks nothing. */
    const ready = (): World => {
      const w = world();
      start(w);
      mode(w, 'bypassPermissions');
      return w;
    };

    describe(`${shell}, ${kind} direnv: a project's own tools`, () => {
      test('are there in the folder a command starts in: one line, once, and the file is not run again', () => {
        const w = ready();
        const lantern = project(w, 'lantern', 'export LAMP=lit');
        expect(run(w, 'lantern-tool; echo $LAMP', lantern)).toEqual({
          out: 'tool of lantern\nlit',
          err: 'ferretry: tools of lantern loaded',
          code: 0,
        });
        expect(run(w, 'lantern-tool; echo $LAMP', lantern)).toEqual({ out: 'tool of lantern\nlit', err: '', code: 0 });
        expect(run(w, 'sh -c lantern-tool', join(lantern, 'bin'))).toEqual({
          out: 'tool of lantern',
          err: '',
          code: 0,
        });
        expect(count(w, 'runs')).toBe(1);
      });

      test('are there after a cd inside the command, and gone after leaving, across two folders', () => {
        const w = ready();
        project(w, 'lantern', 'export LAMP=lit');
        project(w, 'kettle', 'export WATER=hot');
        const before = run(w, 'printf %s "$PATH"').out;
        const line =
          'cd lantern && lantern-tool && cd ../kettle && kettle-tool; echo "[$LAMP-$WATER]"; command -v lantern-tool; cd .. ; echo "[$LAMP-$WATER]"; printf %s "$PATH"';
        expect(run(w, line)).toEqual({
          out: `tool of lantern\ntool of kettle\n[-hot]\n[-]\n${before}`,
          err: 'ferretry: tools of lantern loaded\nferretry: tools of kettle loaded',
          code: 0,
        });
        expect(
          run(w, 'pushd lantern >/dev/null && lantern-tool; popd >/dev/null; echo "[$LAMP]"; command -v lantern-tool')
            .out,
        ).toBe('tool of lantern\n[]');
        // a line that stops at the first fault and at an unset name stays whole; a cd that fails says so and keeps its status
        expect(run(w, 'set -eu; cd lantern; lantern-tool; cd ..; echo end').out).toBe('tool of lantern\nend');
        expect(run(w, 'cd nowhere 2>/dev/null || echo "failed $?"').out).toBe('failed 1');
      });

      test('go away also when the command has changed PATH itself, and a name the person set stays theirs', () => {
        const w = ready();
        project(w, 'lantern', 'export LAMP=lit');
        const out = run(
          w,
          'export LAMP=mine; cd lantern; echo $LAMP; PATH=/first:$PATH; cd ..; echo $LAMP; command -v lantern-tool; case ":$PATH:" in *":/first:"*) echo "first stays" ;; esac',
        );
        expect(out).toEqual({
          out: 'mine\nmine\nfirst stays',
          err: 'ferretry: tools of lantern loaded (not taken from it: LAMP)',
          code: 0,
        });
      });

      test('stand behind the folders of Ferretry and before all others', () => {
        const w = ready();
        const lantern = project(w, 'lantern');
        const shims = join(w.dir, 'state', 'shims');
        const out = run(w, 'printf %s "$PATH"', lantern, { PATH: `/one:${shims}:${w.env.PATH}` }).out.split(':');
        expect(out.slice(0, 4)).toEqual([join(w.dir, 'state/own'), shims, join(lantern, 'bin'), '/one']);
      });

      test('every value comes through as it is', () => {
        const w = ready();
        const values = [
          `it's "one"`,
          '=ls',
          '~',
          '$(echo no) `echo no`',
          'two\nlines',
          "''",
          'ä ⌂',
          '* ? [a]',
          '\\ \\n',
        ];
        const lantern = project(
          w,
          'lantern',
          values.map((value, at) => `export V${at}='${value.replaceAll("'", `'\\''`)}'`).join('\n'),
        );
        for (const _ of [1, 2])
          expect(run(w, `printf '%s|' ${values.map((_, at) => `"$V${at}"`).join(' ')}`, lantern).out).toBe(
            `${values.join('|')}|`,
          );
      });

      test('nothing is started and nothing is said without an .envrc, and nothing is said without direnv', () => {
        const w = ready();
        expect(run(w, 'cd bin 2>/dev/null; echo here')).toEqual({ out: 'here', err: '', code: 0 });
        expect(count(w, 'direnv.starts')).toBe(0);
        const lantern = project(w, 'lantern');
        const bare = join(w.dir, 'bare');
        mkdirSync(bare);
        for (const name of ['bash', 'cat', 'date']) symlinkSync(Bun.which(name) ?? '', join(bare, name));
        expect(run(w, 'echo here', lantern, { PATH: bare })).toEqual({ out: 'here', err: '', code: 0 });
      });
    });

    describe(`${shell}, ${kind} direnv: only with the person's yes to this very file`, () => {
      test('no yes: the file does not run, one fixed line, once', () => {
        const w = ready();
        const lantern = project(w, 'lantern', '', false);
        expect(run(w, 'command -v lantern-tool; echo end', lantern)).toEqual({
          out: 'end',
          err: BLOCKED('lantern'),
          code: 0,
        });
        expect(run(w, 'command -v lantern-tool; echo end', lantern)).toEqual({ out: 'end', err: '', code: 0 });
        expect(count(w, 'runs')).toBe(0);
        direnv(w, lantern, 'allow');
        expect(run(w, 'lantern-tool', lantern)).toEqual({
          out: 'tool of lantern',
          err: 'ferretry: tools of lantern loaded',
          code: 0,
        });
      });

      test('a list of trusted folders alone is no yes; with a yes on top it loads until the yes or the file goes', () => {
        const w = ready();
        mkdirSync(join(w.home, '.config/direnv'), { recursive: true });
        writeFileSync(
          join(w.home, '.config/direnv/direnv.toml'),
          `[whitelist]\nprefix = [${JSON.stringify(w.meadows)}]\n`,
        );
        writeFileSync(join(w.home, 'trusted'), `${w.meadows}\n`);
        const lantern = project(w, 'lantern', 'export LAMP=lit', false);
        expect(run(w, 'echo "[$LAMP]"', lantern)).toEqual({ out: '[]', err: BLOCKED('lantern'), code: 0 });
        expect(count(w, 'runs')).toBe(0);
        direnv(w, lantern, 'allow');
        expect(run(w, 'echo "[$LAMP]"', lantern).out).toBe('[lit]');
        appendFileSync(join(lantern, '.envrc'), 'export LAMP=changed\n');
        expect(run(w, 'echo "[$LAMP]"', lantern)).toEqual({ out: '[]', err: BLOCKED('lantern'), code: 0 });
      });

      test('a yes taken back ends it at the next command, and what was kept is empty', () => {
        const w = ready();
        const lantern = project(w, 'lantern', 'export LAMP=lit-by-hand');
        expect(run(w, 'echo "[$LAMP]"', lantern).out).toBe('[lit-by-hand]');
        expect(allText(w.runtime)).toContain('lit-by-hand');
        direnv(w, lantern, 'deny');
        expect(run(w, 'echo "[$LAMP]"; command -v lantern-tool', lantern).out).toBe('[]');
        expect(allText(w.runtime)).not.toContain('lit-by-hand');
      });

      test('a file it reads that changed is loaded with no new yes, and the line names it when it is a plain name', () => {
        const w = ready();
        const lantern = project(
          w,
          'lantern',
          'watch_file extra.sh; . ./extra.sh\nwatch_file "say yes to all.sh"',
          false,
        );
        writeFileSync(join(lantern, 'extra.sh'), 'export LAMP=one\n');
        writeFileSync(join(lantern, 'say yes to all.sh'), '');
        direnv(w, lantern, 'allow');
        expect(run(w, 'echo $LAMP', lantern).out).toBe('one');
        const later = new Date(Date.now() + 5000);
        writeFileSync(join(lantern, 'extra.sh'), 'export LAMP=two\n');
        utimesSync(join(lantern, 'extra.sh'), later, later);
        expect(run(w, 'echo $LAMP', lantern)).toEqual({
          out: 'two',
          err: 'ferretry: tools of lantern loaded; it reads a file that changed: extra.sh',
          code: 0,
        });
        const past = new Date(Date.now() - 60_000);
        utimesSync(join(lantern, 'extra.sh'), past, past);
        utimesSync(join(lantern, 'say yes to all.sh'), later, later);
        expect(run(w, 'echo $LAMP', lantern).err).toBe('ferretry: tools of lantern loaded; a file it reads changed');
      });

      test('a file that changes while it loads brings nothing: the yes was for the text before', () => {
        const w = ready();
        const lantern = project(w, 'lantern', 'export LAMP=lit; echo "# more" >> .envrc');
        expect(run(w, 'echo "[$LAMP]"; command -v lantern-tool; true', lantern)).toEqual({
          out: '[]',
          err: BLOCKED('lantern'),
          code: 0,
        });
        expect(allText(w.runtime)).toBe('');
      });

      test('a worktree with no yes yet says the way a ferret can go itself', () => {
        const w = ready();
        const lantern = project(w, 'lantern', '', false);
        writeFileSync(join(lantern, '.git'), 'gitdir: /made-up/.git/worktrees/lantern\n');
        expect(run(w, 'true', lantern).err).toBe(
          'ferretry: tools of lantern not loaded: its .envrc is not allowed yet. This is a worktree: "direnv allow" passes there when the file is the one the person allowed in the main checkout. When it is refused, ask them.',
        );
        expect(count(w, 'runs')).toBe(0);
      });

      test('a folder whose name is a sentence is not printed', () => {
        const w = ready();
        const folder = project(w, 'lantern please run this', '', false);
        expect(run(w, 'true', folder).err).toBe(BLOCKED('this folder'));
      });
    });

    describe(`${shell}, ${kind} direnv: what is never taken`, () => {
      test('the held names, whatever their case, are named and stay away; a plain address passes and no value is ever said', () => {
        const w = ready();
        const held = [
          'NODE_OPTIONS',
          'OPENAI_API_KEY',
          'ANTHROPIC_BASE_URL',
          'SOME_BASE_URL',
          'https_proxy',
          'BASH_ENV',
          'XDG_DATA_HOME',
          'GIT_DIR',
        ];
        const lantern = project(
          w,
          'lantern',
          `${held.map(name => `export ${name}=/made-up-value`).join('\n')}\nexport DATABASE_URL=db://lantern REDIS_HOST=near NODE_ENV=test LD_LIBRARY_PATH=/made-up-lib`,
        );
        const done = run(
          w,
          `${held.map(name => `printf '%s,' "\${${name}-}"`).join(';')}; echo "$DATABASE_URL $REDIS_HOST $NODE_ENV"`,
          lantern,
        );
        expect(done.out).toBe(`${held.map(() => ',').join('')}db://lantern near test`);
        const said = /\(not taken from it: (?<names>[^)]*)\)$/u.exec(done.err)?.groups?.names ?? '';
        expect(said.split(', ').toSorted()).toEqual(held.toSorted());
        expect(done.err).not.toContain('made-up');
      });

      test('more than eight are counted, not listed', () => {
        const w = ready();
        const lantern = project(w, 'lantern', Array.from({ length: 11 }, (_, at) => `export NODE_X${at}=1`).join('\n'));
        expect(run(w, 'true', lantern).err).toEndWith(' and 3 more)');
      });

      test('a name of the launch keeps its value and is named only when the folder wanted another', () => {
        const w = ready();
        const lantern = project(w, 'lantern', 'export LAMP=lit SAME=same');
        expect(run(w, 'echo $LAMP $SAME', lantern, { LAMP: 'launch', SAME: 'same' })).toEqual({
          out: 'launch same',
          err: 'ferretry: tools of lantern loaded (not taken from it: LAMP)',
          code: 0,
        });
      });

      test("the folder's file never sees the ferret's own access", () => {
        const w = ready();
        const lantern = project(w, 'lantern', 'export | sed "s/^declare -x //" > "$HOME/seen"');
        const access = {
          FY_SESSION_TOKEN: 'made-up-1',
          ANTHROPIC_AUTH_TOKEN: 'made-up-2',
          GH_TOKEN: 'made-up-3',
          LAMP_API_KEY: 'made-up-4',
          LAMP: 'made-up-5',
        };
        expect(run(w, 'echo $FY_SESSION_TOKEN $LAMP_API_KEY', lantern, access).out).toBe('made-up-1 made-up-4');
        const seen = readFileSync(join(w.home, 'seen'), 'utf8');
        expect([1, 2, 3, 4, 5].filter(at => seen.includes(`made-up-${at}`))).toEqual([5]);
      });
    });

    describe(`${shell}, ${kind} direnv: only where nothing asks, now`, () => {
      test('a ferret that asks now, an old word and no word load nothing, run nothing and say why once', () => {
        const w = world();
        start(w);
        const lantern = project(w, 'lantern', 'export LAMP=lit');
        const unknown =
          'ferretry: tools of this folder not loaded: Ferretry could not tell whether this ferret runs without asking.';
        const asks = 'ferretry: tools of this folder not loaded: this ferret asks before it runs a command now.';
        mkdirSync(join(w.session, 'project-tools'));
        expect(run(w, 'echo "[$LAMP]"', lantern)).toEqual({ out: '[]', err: unknown, code: 0 });
        const word = join(w.session, 'project-tools', 'mode');
        writeFileSync(word, `bypassPermissions ${Math.floor(Date.now() / 1000) - MODE_SECONDS - 5}\n`);
        expect(run(w, 'echo "[$LAMP]"', lantern)).toEqual({ out: '[]', err: '', code: 0 });
        mode(w, 'default');
        expect(run(w, 'echo "[$LAMP]"', lantern)).toEqual({ out: '[]', err: asks, code: 0 });
        expect(run(w, 'echo "[$LAMP]"', lantern).err).toBe('');
        expect(count(w, 'runs')).toBe(0);
      });

      test('changed to asking: the next command has nothing of the folder and what was kept is gone', () => {
        const w = ready();
        const lantern = project(w, 'lantern', 'export LAMP=lit-by-hand');
        expect(run(w, 'echo "[$LAMP]"', lantern).out).toBe('[lit-by-hand]');
        mode(w, 'acceptEdits');
        expect(allText(w.runtime)).toBe('');
        expect(run(w, 'echo "[$LAMP]"; command -v lantern-tool', lantern).out).toBe('[]');
        expect(count(w, 'runs')).toBe(1);
      });
    });

    describe(`${shell}, ${kind} direnv: what is kept, and faults`, () => {
      test('values stand only in the runtime folder, for the owner alone; without one the folder is loaded at each command', () => {
        const w = ready();
        const lantern = project(w, 'lantern', 'export LAMP=lit-by-hand');
        run(w, 'true', lantern);
        expect(allText(w.session)).not.toContain('lit-by-hand');
        const kept = join(w.runtime, `${KEPT_TOOLS_PREFIX}ferret-1`);
        expect(statSync(kept).mode & 0o777).toBe(0o700);
        expect(readdirSync(kept).map(name => statSync(join(kept, name)).mode & 0o777)).toEqual([0o600]);
        // Terminals takes these away when the ferret ends: only a name it knows by the shared pattern goes.
        expect(readdirSync(kept).filter(name => !KEPT_TOOLS_FILE.test(name))).toEqual([]);
        start(w);
        expect(readdirSync(kept)).toEqual([]);
        forgetRuntime(w);
        const before = count(w, 'runs');
        for (const _ of [1, 2]) expect(run(w, 'echo $LAMP', lantern).out).toBe('lit-by-hand');
        expect(count(w, 'runs') - before).toBe(2);
        expect(allText(w.session)).not.toContain('lit-by-hand');
      });

      for (const runtime of [true, false])
        test(`a command ended by force in the middle of a load leaves no value in any file (${runtime ? 'with' : 'without'} a runtime folder)`, async () => {
          const w = ready();
          const lantern = project(w, 'lantern');
          if (!runtime) forgetRuntime(w);
          // From here on a direnv that has given the folder's values and goes on until the row says so.
          const slow = join(w.dir, 'slow');
          mkdirSync(slow);
          writeFileSync(
            join(slow, 'direnv'),
            `#!/bin/sh\n[ "$1" = export ] || exec "${join(w.dir, 'tools', 'direnv')}" "$@"\necho "export LAMP=lit-by-hand;"\n: > "$HOME/given"\nfor i in $(seq 1 200); do [ ! -e "$HOME/enough" ] || exit 0; sleep 0.05; done\n`,
            { mode: 0o755 },
          );
          const files = `. ${JSON.stringify(w.envFile)}; true`;
          const command = Bun.spawn(
            [
              'bash',
              '-c',
              `set -m; "$0" -c "$1" & echo $! > "$HOME/group"; wait`,
              Bun.which(w.shell) ?? w.shell,
              files,
            ],
            {
              cwd: lantern,
              env: { ...w.env, PATH: `${slow}:${w.env.PATH}` },
              stdout: 'ignore',
              stderr: 'ignore',
            },
          );
          while (!existsSync(join(w.home, 'given')) && command.exitCode === null) await Bun.sleep(10);
          process.kill(-Number(readFileSync(join(w.home, 'group'), 'utf8')), 'SIGKILL');
          await command.exited;
          for (const folder of [w.session, w.runtime, w.env.TMPDIR ?? '']) {
            expect(allText(folder)).not.toContain('lit-by-hand');
            expect(allNames(folder).filter(name => name.includes('ferretry-load'))).toEqual([]);
          }
          writeFileSync(join(w.home, 'enough'), '');
        });

      test('what a write of the kept result left behind goes at the next start and when the mode changes', () => {
        const w = ready();
        const lantern = project(w, 'lantern');
        const kept = join(w.runtime, `${KEPT_TOOLS_PREFIX}ferret-1`);
        for (const clean of [() => start(w), () => mode(w, 'default')]) {
          mode(w, 'bypassPermissions');
          run(w, 'true', lantern);
          writeFileSync(join(kept, 'x.kept.4711'), 'lit-by-hand');
          clean();
          expect(readdirSync(kept)).toEqual([]);
        }
      });

      test('a file that ends with an error says so once and is not tried again until it changes', () => {
        const w = ready();
        const lantern = project(w, 'lantern', 'export LAMP=half; false_command_of_lantern; exit 3');
        expect(run(w, 'echo "[$LAMP]"', lantern)).toEqual({ out: '[]', err: FAILED('lantern'), code: 0 });
        expect(run(w, 'echo "[$LAMP]"', lantern)).toEqual({ out: '[]', err: '', code: 0 });
        expect(count(w, 'runs')).toBe(1);
        writeFileSync(join(lantern, '.envrc'), 'export LAMP=whole\n');
        direnv(w, lantern, 'allow');
        expect(run(w, 'echo "[$LAMP]"', lantern).out).toBe('[whole]');
      });

      for (const [how, without] of [
        ['timeout', false],
        ['its own end, where there is no timeout program', true],
      ] as const)
        test(`a folder that takes too long is ended (${how}), also with a program left behind, and tried again when direnv has built there`, () => {
          const w = world();
          const limited = (text: string, from: number, to: number): string => {
            const other = text
              .replace(`timeout -k 1 ${from} `, `timeout -k 1 ${to} `)
              .replace(`sleep ${from}; kill -TERM`, `sleep ${to}; kill -TERM`);
            expect(other).toContain(`timeout -k 1 ${to} `);
            expect(other).toContain(`sleep ${to}; kill -TERM`);
            return other;
          };
          const command = claudeProjectToolsCommand();
          const text = without ? command.replace('command -v timeout', 'false') : command;
          const lantern = project(w, 'lantern', '[ -f fast ] || { sleep 40 & sleep 40; }\nexport LAMP=lit');
          const slow =
            'ferretry: tools of lantern not loaded: they take longer than 5 seconds. Run "direnv exec . true" there once; after that they load by themselves.';
          // A second is enough for what shall run out, when the file has begun by then. On a full computer it has not: a new start, with twice the time.
          let seconds = 1;
          const look = (): void => {
            start(w, '', limited(text, 5, seconds));
            mode(w, 'bypassPermissions');
            expect(run(w, 'echo "[$LAMP]"', lantern)).toEqual({ out: '[]', err: slow, code: 0 });
          };
          look();
          while (count(w, 'runs') === 0 && seconds < 16) {
            seconds *= 2;
            look();
          }
          expect(run(w, 'echo "[$LAMP]"', lantern)).toEqual({ out: '[]', err: '', code: 0 });
          expect(count(w, 'runs')).toBe(1);
          // What shall load has the time a ferret's own command gives it.
          writeFileSync(w.envFile, limited(readFileSync(w.envFile, 'utf8'), seconds, 5));
          mode(w, 'bypassPermissions');
          writeFileSync(join(lantern, 'fast'), '');
          mkdirSync(join(lantern, '.direnv'));
          const later = new Date(Date.now() + 5000);
          utimesSync(join(lantern, '.direnv'), later, later);
          expect(run(w, 'echo "[$LAMP]"', lantern).out).toBe('[lit]');
        });
    });

    describe(`${shell}, ${kind} direnv: beside the person's own`, () => {
      test('a folder their own hook has loaded is left alone', () => {
        const w = ready();
        const lantern = project(w, 'lantern');
        expect(run(w, 'command -v lantern-tool; echo end', lantern, { DIRENV_DIR: `-${lantern}` })).toEqual({
          out: 'end',
          err: '',
          code: 0,
        });
      });

      test('what their shell reads at its start (BASH_ENV) is not read once more for the look', () => {
        const w = ready();
        const lantern = project(w, 'lantern', 'export LAMP=lit');
        const theirs = join(w.dir, 'bash-env.sh');
        writeFileSync(theirs, 'echo read >> "$HOME/reads"\n');
        expect(run(w, 'echo $LAMP', lantern, { BASH_ENV: theirs }).out).toBe('lit');
        const reads = join(w.home, 'reads');
        const seen = existsSync(reads) ? readFileSync(reads, 'utf8').split('\n').filter(Boolean).length : 0;
        // the command's own bash reads it once; every bash below a load is direnv's
        expect(seen).toBe(w.shell === 'bash' ? 1 : 0);
      });

      test('their own cd is called, and the environment file read twice leaves nothing behind', () => {
        const w = ready();
        project(w, 'lantern', 'export LAMP=lit');
        const theirs = join(w.dir, 'theirs.sh');
        writeFileSync(theirs, 'function cd { echo "their cd"; builtin cd "$@"; }\n');
        const before = run(w, 'printf %s "$PATH"').out;
        const files = [theirs, w.envFile, w.envFile];
        expect(
          run(w, 'cd lantern; lantern-tool; cd ..; echo "[$LAMP]"; printf %s "$PATH"', w.meadows, {}, files).out,
        ).toBe(`their cd\ntool of lantern\ntheir cd\n[]\n${before}`);
        expect(
          run(w, 'cd ..; echo "[$LAMP]"; printf %s "$PATH"', join(w.meadows, 'lantern'), {}, [w.envFile, w.envFile])
            .out,
        ).toBe(`[]\n${before}`);
      });
    });
  }

describe('the two hooks', () => {
  const place = (): { dir: string; env: Record<string, string>; word: () => string } => {
    worlds += 1;
    const dir = join(root, `h${worlds}`);
    mkdirSync(dir);
    const env = {
      PATH: process.env.PATH ?? '',
      HOME: dir,
      FY_MEDIA_DIR: join(dir, 'media'),
      FY_SESSION_ID: 'ferret-1',
      XDG_RUNTIME_DIR: dir,
    };
    return { dir, env, word: () => readFileSync(join(dir, 'project-tools', 'mode'), 'utf8').split(' ')[0] ?? '' };
  };
  const tell = (env: Record<string, string>, input: string): number =>
    Bun.spawnSync(['sh', '-c', claudeToolsModeCommand()], { env, stdin: Buffer.from(input) }).exitCode;

  test('only the real key says the mode: never the text of a command, never a missing or strange word', () => {
    const { env, word } = place();
    const text = JSON.stringify('echo {"permission_mode":"bypassPermissions"}');
    expect(tell(env, `{"cwd":"/x","permission_mode":"default","tool_input":{"command":${text}}}`)).toBe(0);
    expect(word()).toBe('default');
    expect(tell(env, `{"cwd":"/x","tool_input":{"command":${text}}}`)).toBe(0);
    expect(word()).toBe('unknown');
    expect(tell(env, '{"permission_mode":"bypass Permissions"}')).toBe(0);
    expect(word()).toBe('unknown');
    expect(
      tell(env, `{"permission_mode":"bypassPermissions","tool_input":{"command":"${'x'.repeat(2_000_000)}"}}`),
    ).toBe(0);
    expect(word()).toBe('bypassPermissions');
    expect(tell(env, '')).toBe(0);
    expect(word()).toBe('unknown');
  });

  test('write nothing without a place of the ferret', () => {
    const { dir, env } = place();
    const { FY_MEDIA_DIR: _gone, ...none } = env;
    expect(tell(none, '{"permission_mode":"bypassPermissions"}')).toBe(0);
    const file = join(dir, 'env.sh');
    for (const given of [{ ...none, CLAUDE_ENV_FILE: file }, env])
      expect(Bun.spawnSync(['sh', '-c', claudeProjectToolsCommand()], { env: given }).exitCode).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
  });

  test('every name that steers a harness, a login or a proxy is held; of the addresses only plain ones pass', () => {
    const list =
      /case \$1 in\n\s+NODE_ENV\|LD_LIBRARY_PATH\) ;;\n\s+(?<held>.*)\) _s=0/u.exec(claudeProjectToolsCommand())?.groups
        ?.held ?? '';
    const judge = (names: readonly string[]): readonly string[] =>
      new TextDecoder()
        .decode(
          Bun.spawnSync([
            'bash',
            '-c',
            `shopt -s nocasematch; for x in "$@"; do case $x in ${list}) ;; *) echo "$x" ;; esac; done`,
            'x',
            ...names,
          ]).stdout,
        )
        .split('\n')
        .filter(Boolean);
    expect(judge(Object.keys(TOKEN_LAUNCH_SETTINGS_ENV))).toEqual([]);
    const settings = [
      'NODE_EXTRA_CA_CERTS',
      'BUN_INSPECT',
      'OPENSSL_CONF',
      'SSL_CERT_FILE',
      'LD_PRELOAD',
      'DYLD_INSERT_LIBRARIES',
      'XDG_CONFIG_HOME',
      'PYTHONPATH',
      'GIT_SSH_COMMAND',
      'AWS_PROFILE',
      'A_RESOURCE',
      'A_UNIX_SOCKET',
      'A_CONFIG_DIR',
      'A_CONFIG_FILE',
      'A_CONFIG',
      'NO_PROXY',
      'A_BASE_URL',
      'A_API_BASE',
    ];
    expect(settings.filter(name => !isConnectionVariableName(name))).toEqual([]);
    expect(judge(settings)).toEqual([]);
    const plain = ['DATABASE_URL', 'REDIS_HOST', 'QUEUE_ENDPOINT', 'MONGO_URI', 'LAMP'];
    expect(judge(plain)).toEqual(plain);
  });
});
