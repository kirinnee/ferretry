import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OWN_KILL_ENV, OWN_KILL_LOOK_ENV } from '@ferretry/core-ferrets/contract';
import { claudeOwnKillCommand } from '../../../daemon/lib/harness/signal-hook.ts';

/**
 * A ferret's plain `kill` (the function the SessionStart hook appends), run the way Claude's shell runs it: the hook's own text is
 * run against a made-up environment file, the file is read by a REAL bash and a REAL zsh, and the line is typed. The processes it
 * may end are made-up `sleep` children of this test; a "protected" one is a made-up list the fake look reads, or, in the last group,
 * the real look beside a made-up cgroup file per process. No number here is a real system number, and nothing here ends anything that
 * is not a child of this test.
 */
const shells = ['bash', 'zsh'].filter(name => Bun.which(name) !== null);
/** The three ways a shell may be set: plain, `-u` (unset is an error) and `-e` (a failed command ends it). */
const MODES = [
  { name: 'plain', flags: '' },
  { name: '-u', flags: 'set -u' },
] as const;

let root: string;
let folder: string;
let lookFolder: string;
let log: string;
let envFile: string;
const kids: { kill: () => void; pid: number }[] = [];

const stateOf = (pid: number): string | undefined => {
  try {
    const line = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    return line.slice(line.lastIndexOf(')') + 2, line.lastIndexOf(')') + 3);
  } catch {
    return undefined;
  }
};
const alive = (pid: number): boolean => stateOf(pid) !== undefined && stateOf(pid) !== 'Z';
/** A signal is delivered at once but the process ends a moment later: wait for it (up to 2 s). */
const dies = (pid: number): boolean => {
  for (let tries = 0; tries < 40; tries += 1) {
    if (!alive(pid)) return true;
    Bun.sleepSync(50);
  }
  return false;
};
const sleeper = (): number => {
  const child = Bun.spawn(['sleep', '60'], { stdio: ['ignore', 'ignore', 'ignore'] });
  kids.push(child);
  return child.pid;
};

/**
 * A made-up child that stands alone in its own process group (its number is its group's) and writes "T" to `mark` when it is sent
 * TERM; a KILL ends it with no mark. It waits for its `sleep` (never runs it in front), so the trap answers at once, not after a second.
 *
 * It is handed back only once its trap STANDS: the child sets the trap first and then writes "ready" to a file of its own, and this
 * waits for that word. A TERM that came before the trap would end it by TERM's ordinary effect with no "T" (a busy machine, seen once).
 * A child that ends first, or says nothing within `TRAP_WAIT_MS`, fails the test HERE, before any line is typed.
 */
const TRAP_WAIT_MS = 10_000;
const trapper = (mark: string): number => {
  const ready = `${mark}.ready`;
  const child = Bun.spawn(
    [
      'setsid',
      'sh',
      '-c',
      `sleep 0.5; trap 'echo T > "${mark}"; exit 0' TERM; echo ready > "${ready}"; while :; do sleep 1 & wait $!; done`,
    ],
    {
      stdio: ['ignore', 'ignore', 'ignore'],
    },
  );
  kids.push(child);
  const readyWord = (): string => {
    try {
      return readFileSync(ready, 'utf8').trim();
    } catch {
      return '';
    }
  };
  for (let waited = 0; readyWord() !== 'ready'; waited += 50) {
    if (!alive(child.pid)) throw new Error('the made-up child ended before its trap stood');
    if (waited >= TRAP_WAIT_MS) throw new Error('the made-up child did not say its trap stands');
    Bun.sleepSync(50);
  }
  return child.pid;
};

/** A look the test controls: it logs its arguments and refuses the numbers listed in `$PROTECTED` (words as written). */
const FAKE_LOOK = `#!/bin/sh
printf '%s\\n' "$*" >> "$LOOK_LOG"
n=0; items=; i=0
for a in "$@"; do
  i=$((i+1))
  t=$(printf '%s' "$a" | tr -d '\\n\\r')
  case " $PROTECTED " in *" $t "*) printf 'R %s\\n' "$i"; n=$((n+1)); items="$items $t" ;; esac
done
[ $n -eq 0 ] || printf 'M kill: left %s alone:%s. made-up sentence\\n' "$n" "$items"
exit 0
`;

const writeLook = (text: string): void => {
  writeFileSync(join(lookFolder, 'kill-look'), text);
  chmodSync(join(lookFolder, 'kill-look'), 0o755);
};

/** The hook, run as Claude runs a hook, against a made-up environment file. */
function writeEnvFile(env: Record<string, string>): string {
  const file = join(root, `env-${String(Math.random()).slice(2)}.sh`);
  writeFileSync(file, '# a line from another hook\n');
  const result = Bun.spawnSync(['sh', '-c', claudeOwnKillCommand()], {
    env: { PATH: '/usr/bin:/bin', CLAUDE_ENV_FILE: file, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(result.exitCode).toBe(0);
  return file;
}

interface Typed {
  readonly out: string;
  readonly err: string;
  readonly rc: number | undefined;
  readonly exit: number;
  readonly looks: string[];
}
/**
 * Put before EVERY typed line: the shell ends with 97 unless `kill` is a function of the hook AND names its look. Without that the
 * REAL `kill` would run (`kill -CONT -1 0` goes to every process of whoever runs this suite), so a hook that wrote nothing can never
 * turn a test row into a real signal.
 */
const LOADED = `typeset -f kill >/dev/null 2>&1 || { echo 'kill is not the hook function' >&2; exit 97; }
[ -n "\${_fy_own_look-}" ] || { echo 'the look is not named' >&2; exit 97; }`;

/**
 * A COPY of the hook's file in which every `builtin kill` is a stand-in that only prints what it was given ("SENT ..."). A row that
 * must never send anything types its line against this copy, so a look that is slow on a loaded server (the real kill runs after
 * "could not look") can never reach a real process. The copy is proved first: no `builtin kill` is left in it, and the stand-in is
 * the one that answers a line nothing refuses.
 */
function standInFile(): string {
  const text = readFileSync(envFile, 'utf8');
  expect(text).toContain('builtin kill');
  const copy = join(root, `stand-in-${String(Math.random()).slice(2)}.sh`);
  const body = text.replaceAll('builtin kill', '_fy_stand_in');
  expect(body).not.toContain('builtin kill');
  writeFileSync(
    copy,
    `_fy_stand_in() { printf SENT; for _a in "$@"; do printf ' %s' "$_a"; done; printf '\\n'; return 0; }\n${body}`,
  );
  return copy;
}

/** Types `line` in a fresh `shell` that has read the hook's file; `PROTECTED` is the fake look's list. */
function type(
  shell: string,
  flags: string,
  line: string,
  protectedWords: readonly (number | string)[] = [],
  file: string = envFile,
): Typed {
  writeFileSync(log, '');
  const result = Bun.spawnSync(
    [Bun.which(shell) ?? shell, '-c', `${flags}\n. ${JSON.stringify(file)}\n${LOADED}\n${line}\necho "rc=$?"`],
    {
      env: { PATH: '/usr/bin:/bin', LOOK_LOG: log, PROTECTED: protectedWords.join(' ') },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const out = new TextDecoder().decode(result.stdout);
  const rc = /rc=(\d+)/u.exec(out)?.[1];
  return {
    out: out.replace(/rc=\d+\n?/u, ''),
    err: new TextDecoder().decode(result.stderr).trim(),
    rc: rc === undefined ? undefined : Number(rc),
    exit: result.exitCode,
    looks: readFileSync(log, 'utf8').split('\n').filter(Boolean),
  };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fy-kill-function-'));
  folder = join(root, 'own-kill');
  lookFolder = join(root, 'kill look folder');
  log = join(root, 'look.log');
  mkdirSync(folder, { recursive: true });
  mkdirSync(lookFolder, { recursive: true });
  writeLook(FAKE_LOOK);
  envFile = writeEnvFile({ [OWN_KILL_ENV]: folder, [OWN_KILL_LOOK_ENV]: lookFolder });
});

afterAll(() => {
  for (const kid of kids) kid.kill();
  rmSync(root, { recursive: true, force: true });
});

describe('the hook', () => {
  test('writes the function only when the look’s folder is named, and never without the pair’s folder', () => {
    const without = writeEnvFile({ [OWN_KILL_ENV]: folder });
    expect(readFileSync(without, 'utf8')).not.toContain('function kill {');
    expect(readFileSync(without, 'utf8')).toContain('function pkill');
    const relative = writeEnvFile({ [OWN_KILL_ENV]: folder, [OWN_KILL_LOOK_ENV]: 'relative/path' });
    expect(readFileSync(relative, 'utf8')).not.toContain('function kill {');
    const text = readFileSync(envFile, 'utf8');
    expect(text).toContain('function kill {');
    expect(text).not.toContain('kill()');
    expect(text).toContain(`_fy_own_look='${lookFolder}'`);
  });

  test('the folder of the look may hold a space and a quote', () => {
    const odd = join(root, `it's a look`);
    mkdirSync(odd, { recursive: true });
    writeFileSync(join(odd, 'kill-look'), FAKE_LOOK);
    chmodSync(join(odd, 'kill-look'), 0o755);
    const file = writeEnvFile({ [OWN_KILL_ENV]: folder, [OWN_KILL_LOOK_ENV]: odd });
    const saved = envFile;
    envFile = file;
    try {
      const victim = sleeper();
      const typed = type('bash', '', `kill -9 ${String(victim)}`, [victim]);
      expect(typed.looks).toEqual([String(victim)]);
    } finally {
      envFile = saved;
    }
  });
});

for (const shell of shells)
  for (const mode of MODES)
    describe(`${shell} ${mode.name}`, () => {
      const t = (line: string, protectedWords: readonly (number | string)[] = []): Typed =>
        type(shell, mode.flags, line, protectedWords);

      test('nothing protected: the real kill’s own words and exit code, nothing printed, one look', () => {
        const a = sleeper();
        const b = sleeper();
        const typed = t(`kill ${String(a)} ${String(b)}`);
        expect(typed).toMatchObject({ rc: 0, out: '', err: '', looks: [`${String(a)} ${String(b)}`] });
        expect(dies(a) && dies(b)).toBe(true);
        const gone = t('kill 99999999', []);
        const real = Bun.spawnSync([Bun.which(shell) ?? shell, '-c', 'builtin kill 99999999; echo "rc=$?"'], {
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(gone.rc).toBe(1);
        expect(gone.err.length).toBeGreaterThan(0);
        expect(new TextDecoder().decode(real.stdout)).toContain('rc=1');
      });

      test('the outage line: a number of the system beside two own children, the children end, the other stays, one sentence, exit 1', () => {
        const own1 = sleeper();
        const stand = sleeper();
        const own2 = sleeper();
        const typed = t(`kill ${String(own1)} ${String(stand)} ${String(own2)}`, [stand]);
        expect(typed.rc).toBe(1);
        expect(typed.err).toBe(`kill: left 1 alone: ${String(stand)}. made-up sentence`);
        expect(typed.looks).toEqual([`${String(own1)} ${String(stand)} ${String(own2)}`]);
        expect(dies(own1) && dies(own2)).toBe(true);
        expect(alive(stand)).toBe(true);
      });

      test('every way to write the signal keeps its words, and what stays is the refused one', () => {
        for (const head of ['-9', '-KILL', '-s KILL', '-n 9', '-s KILL --', '-9 --', '--']) {
          const own = sleeper();
          const stand = sleeper();
          const typed = t(`kill ${head} ${String(own)} ${String(stand)}`, [stand]);
          expect(typed.rc).toBe(1);
          expect(typed.looks).toEqual([`${String(own)} ${String(stand)}`]);
          expect(alive(stand)).toBe(true);
          // `--` alone sends the default signal (TERM): the sleeper ends all the same
          expect(dies(own)).toBe(true);
        }
      });

      test('a signal word is not an operand: -9 is never taken for group 9 and kill -1 <number> is signal 1 to that number', () => {
        const a = sleeper();
        const typed = t(`kill -1 ${String(a)}`, ['-1', '-9']);
        expect(typed.looks).toEqual([String(a)]);
        expect(typed.rc).toBe(0);
        expect(dies(a)).toBe(true);
      });

      test('the stand-in is the one that answers: a line nothing refuses is SENT to it, with the words as typed', () => {
        const typed = type(shell, mode.flags, 'kill -CONT 123 456', [], standInFile());
        expect(typed.out).toBe('SENT -CONT 123 456\n');
        expect(typed.rc).toBe(0);
      });

      test('the operand -1 and the operand 0 are asked about, never skipped, and nothing is ever SENT', () => {
        // A copy of the file whose kill is a stand-in (see standInFile): the fake list refuses both, so nothing is sent, and even if the
        // look were late the line could not reach a real process.
        const typed = type(shell, mode.flags, 'kill -CONT -1 0', ['-1', '0'], standInFile());
        expect(typed.looks).toEqual(['-1 0']);
        expect(typed.rc).toBe(1);
        expect(typed.err).toContain('left 2 alone');
        expect(typed.out).not.toContain('SENT');
      });

      test('exactly ONE -- is sent, whatever was typed and whatever IFS is (zsh reads a second -- as the number 0, its own group)', () => {
        const stand = sleeper();
        const own = sleeper();
        const stand2 = standInFile();
        const lines: [string, string][] = [
          [`kill -9 -- ${String(own)} ${String(stand)}`, `SENT -9 -- ${String(own)}`],
          [`kill -- ${String(own)} ${String(stand)}`, `SENT -TERM -- ${String(own)}`],
          [`kill -s KILL -- ${String(own)} ${String(stand)}`, `SENT -s KILL -- ${String(own)}`],
          [`IFS=$'\\n'; kill -9 -- ${String(own)} ${String(stand)}`, `SENT -9 -- ${String(own)}`],
          [`IFS=$'\\n'; kill ${String(own)} ${String(stand)}`, `SENT -TERM -- ${String(own)}`],
          // a lone dash after the signal, and a dash or double dash among the operands, are dropped too (zsh reads a later one as 0)
          [`kill -9 - ${String(own)} ${String(stand)}`, `SENT -9 -- ${String(own)}`],
          [`kill -9 -- ${String(own)} -- ${String(stand)}`, `SENT -9 -- ${String(own)}`],
          [`kill ${String(own)} - ${String(stand)} --`, `SENT -TERM -- ${String(own)}`],
          [`kill -s TERM - ${String(own)} ${String(stand)} -`, `SENT -s TERM -- ${String(own)}`],
        ];
        for (const [line, sent] of lines) {
          const typed = type(shell, mode.flags, line, [stand], stand2);
          expect({ line, out: typed.out }).toEqual({ line, out: `${sent}\n` });
          expect(typed.rc).toBe(1);
        }
      });

      test('a shell where kill is not the hook function ends with 97 before the line is typed', () => {
        const none = writeEnvFile({ [OWN_KILL_ENV]: folder });
        // the line is harmless (a list of signal names): this row proves the guard, it must not depend on it
        const typed = type(shell, mode.flags, 'kill -l', [], none);
        expect(typed.exit).toBe(97);
        expect(typed.rc).toBeUndefined();
        expect(typed.out).not.toContain('HUP');
        expect(typed.err).toContain('not the hook function');
      });

      test('a word with a line break in front is answered by its place, so what was refused stays and the other goes (nothing real is sent)', () => {
        const stand = sleeper();
        const own = sleeper();
        const typed = type(shell, mode.flags, `kill $'\\n'${String(stand)} ${String(own)}`, [stand], standInFile());
        expect(typed.rc).toBe(1);
        expect(typed.out).toBe(`SENT -TERM -- ${String(own)}\n`);
        expect(typed.err).toContain('left 1 alone');
      });

      test('job words, a list and a signal of 0 never ask: nothing is spawned for them', () => {
        const a = sleeper();
        const lines = [
          'kill -l',
          'kill -L',
          `kill -0 ${String(a)}`,
          `kill -s 0 ${String(a)}`,
          `kill -n 0 ${String(a)}`,
          'sleep 60 & kill %1',
          'sleep 60 & kill -9 %1',
        ];
        for (const line of lines) {
          const typed = t(line, [a]);
          expect({ line, looks: typed.looks }).toEqual({ line, looks: [] });
        }
        expect(alive(a)).toBe(true);
      });

      test('two numbers are two words for the look (zsh does not split a variable), and numbers with zeros in front go as written', () => {
        const a = sleeper();
        const b = sleeper();
        const typed = t(`kill 0${String(a)} ${String(b)}`, [`0${String(a)}`]);
        expect(typed.looks).toEqual([`0${String(a)} ${String(b)}`]);
        expect(dies(b)).toBe(true);
        expect(alive(a)).toBe(true);
      });

      test('a number with blanks round it or a plus in front is a number for bash, so it goes to the look as written', () => {
        const a = sleeper();
        const b = sleeper();
        const typed = t(`kill "   ${String(a)}" "+${String(b)}" "${String(a)} "`, []);
        expect(typed.looks).toEqual([`   ${String(a)} +${String(b)} ${String(a)} `]);
      });

      test('a word with a digit that is no job word is always asked about (the look says what it is)', () => {
        // against the stand-in: a word that is no number must never reach a real kill here
        const typed = type(shell, mode.flags, 'kill SIGTERM1 abc2', ['SIGTERM1', 'abc2'], standInFile());
        expect(typed.looks).toEqual(['SIGTERM1 abc2']);
        expect(typed.rc).toBe(1);
        expect(typed.out).not.toContain('SENT');
      });

      test('the first word left out and no signal named: what stays still gets TERM, never a later -N as the signal', () => {
        const stand = sleeper();
        const mark = join(root, `mark-${String(Math.random()).slice(2)}`);
        const grp = trapper(mark);
        const typed = t(`kill ${String(stand)} -${String(grp)}`, [stand]);
        expect(typed.rc).toBe(1);
        expect(alive(stand)).toBe(true);
        expect(dies(grp)).toBe(true);
        expect(readFileSync(mark, 'utf8').trim()).toBe('T');
      });

      test('an answer read in part (R lines, no sentence) says it could not look and runs the real kill', () => {
        writeLook(`#!/bin/sh\nprintf 'R %s\\n' "$1"\nexit 0\n`);
        try {
          const a = sleeper();
          const typed = t(`kill ${String(a)}`, [a]);
          expect(typed.err).toContain('could not look at what is protected');
          expect(dies(a)).toBe(true);
        } finally {
          writeLook(FAKE_LOOK);
        }
      });

      test('120 numbers, 100 of them protected: ONE look, all 100 stay, the 20 go', () => {
        const protectedOnes = Array.from({ length: 100 }, () => sleeper());
        const mine = Array.from({ length: 20 }, () => sleeper());
        const typed = t(`kill ${[...mine, ...protectedOnes].join(' ')}`, protectedOnes);
        expect(typed.looks.length).toBe(1);
        expect(typed.rc).toBe(1);
        expect(mine.every(dies)).toBe(true);
        expect(protectedOnes.every(alive)).toBe(true);
      });

      test('a look that is missing, fails, or says nothing sensible: the real kill runs and ONE line says it could not look', () => {
        const a = sleeper();
        writeLook('#!/bin/sh\nexit 3\n');
        try {
          const typed = t(`kill ${String(a)}`);
          expect(typed.err).toBe('kill: could not look at what is protected; running the real kill');
          expect(typed.rc).toBe(0);
          expect(dies(a)).toBe(true);
        } finally {
          writeLook(FAKE_LOOK);
        }
        const b = sleeper();
        rmSync(join(lookFolder, 'kill-look'));
        try {
          const typed = t(`kill ${String(b)}`);
          expect(typed.err).toBe('kill: could not look at what is protected; running the real kill');
          expect(dies(b)).toBe(true);
        } finally {
          writeLook(FAKE_LOOK);
        }
      });

      test('a look slower than three seconds is a look that could not be made', () => {
        if (Bun.which('timeout') === null) return;
        const a = sleeper();
        writeLook('#!/bin/sh\nsleep 20\n');
        try {
          const typed = t(`kill ${String(a)}`);
          expect(typed.err).toBe('kill: could not look at what is protected; running the real kill');
          expect(dies(a)).toBe(true);
        } finally {
          writeLook(FAKE_LOOK);
        }
      });
    });

for (const shell of shells)
  describe(`${shell} -e`, () => {
    test('a look that fails does not end the shell; the line goes on', () => {
      const a = sleeper();
      writeLook('#!/bin/sh\nexit 3\n');
      try {
        const typed = type(shell, 'set -e', `kill ${String(a)}\necho still-here`);
        expect(typed.out).toContain('still-here');
        expect(typed.exit).toBe(0);
      } finally {
        writeLook(FAKE_LOOK);
      }
    });
  });

describe('the person’s own alias does not break the file', () => {
  for (const shell of shells)
    test(`${shell}: an alias called kill, set before the file is read, leaves the function defined`, () => {
      const a = sleeper();
      const typed = type(
        shell,
        `alias kill='kill -9'\nshopt -s expand_aliases 2>/dev/null; setopt aliases 2>/dev/null`,
        `kill ${String(a)}`,
      );
      expect(typed.exit).toBe(0);
      expect(dies(a)).toBe(true);
    });
});
