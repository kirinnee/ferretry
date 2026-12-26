/**
 * The clean-up of old copies of the data, on a real bash and a real disk. It deletes a person's data, so most rows are about what it
 * leaves alone. The lines in the log, the lock and the marks are the real ones; only the clock of a mark is written by hand.
 */
import { afterEach, describe as describeAnywhere, expect, test as testAnywhere } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const describe = describeAnywhere.skipIf(process.platform !== 'linux');
const test = testAnywhere.skipIf(process.platform !== 'linux');
const SCRIPT = join(import.meta.dir, '..', 'old-copies.sh');
/** What `fy update check --json` prints of a computer whose owner turned it on. */
const ON = '{"current":"5.0.0","autoInstall":false,"removeOldCopies":true,"settled":false,"job":null}\n';
const HOUR = 3600;
const DAY = 24 * HOUR;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The date in a name says nothing about its age here: day `n` of a month that is long gone. */
const nameOf = (n: number): string => `-before-202001${String(n).padStart(2, '0')}-000000`;

const computer = (folder = '.ferretry') => {
  const user = mkdtempSync(join(tmpdir(), 'old-copies-'));
  dirs.push(user);
  const home = join(user, folder);
  mkdirSync(join(home, 'logs'), { recursive: true });
  writeFileSync(join(home, 'home.json'), '{}');
  const now = Math.floor(Date.now() / 1000);
  /** A copy called by day `n`, `age` seconds old, with the mark an update writes; `mark` writes another text, or none. */
  const copy = (
    n: number,
    age: number,
    made: { number?: number; mark?: string | null; nix?: boolean; name?: string } = {},
  ): string => {
    const name = `${folder}${made.name ?? nameOf(n)}`;
    mkdirSync(join(user, name, 'state'), { recursive: true });
    writeFileSync(join(user, name, 'home.json'), '{}');
    writeFileSync(join(user, name, 'state/board'), 'old data');
    const inode = statSync(join(user, name)).ino;
    const mark =
      made.mark === undefined ? `${String(made.number ?? n)}\n${String(inode)}\n${String(now - age)}\n` : made.mark;
    if (mark !== null) writeFileSync(join(user, `${name}.update-copy`), mark);
    if (made.nix === true) writeFileSync(join(user, `${name}.nix-generation`), '7\n/nix/store/old\n');
    return name;
  };
  /** The mark written again, as the last thing: what a row changed in the copy before counts as part of it. */
  const markLast = (name: string): void => {
    const mark = join(user, `${name}.update-copy`);
    writeFileSync(mark, readFileSync(mark));
  };
  // The `fy` of the version that runs now. `answers` are what it says to `update check --json`, the last one again and again; with
  // `off` there is no daemon, and any other question than `daemon status` would start one.
  const bin = mkdtempSync(join(tmpdir(), 'old-copies-bin-'));
  dirs.push(bin);
  const says = (made: { off?: boolean; answers?: readonly string[]; meanwhile?: string }): void => {
    const answers = made.answers ?? [ON];
    answers.forEach((answer, at) => writeFileSync(join(bin, `answer-${String(at + 1)}`), answer));
    rmSync(join(bin, 'asked'), { force: true });
    writeFileSync(
      join(bin, 'fy'),
      `#!/bin/bash
echo "$*" >>'${bin}/asked'
case "$*" in
  'daemon status') exit ${made.off === true ? '3' : '0'} ;;
  'update check --json')
    ${made.meanwhile ?? ':'}
    n="$(grep -c 'update check' '${bin}/asked')"
    [ "$n" -le ${String(answers.length)} ] || n=${String(answers.length)}
    cat '${bin}/answer-'"$n" ;;
esac\n`,
    );
    chmodSync(join(bin, 'fy'), 0o755);
  };
  says({});
  const asked = (): string[] =>
    existsSync(join(bin, 'asked')) ? readFileSync(join(bin, 'asked'), 'utf8').trim().split('\n') : [];
  const path = `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`;
  const run = (env: Readonly<Record<string, string>> = {}) => {
    const ran = Bun.spawnSync(['bash', '-p', SCRIPT], {
      env: { HOME: user, PATH: path, FY_HOME: home, ...env },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: ran.exitCode, out: ran.stdout.toString(), err: ran.stderr.toString() };
  };
  const beside = (): string[] =>
    readdirSync(user)
      .filter(name => name !== folder)
      .sort();
  const log = (): string =>
    existsSync(join(home, 'logs/old-copies.log')) ? readFileSync(join(home, 'logs/old-copies.log'), 'utf8') : '';
  return { user, home, now, copy, markLast, run, beside, log, says, asked, path };
};
const withMarks = (...names: string[]): string[] => names.flatMap(name => [name, `${name}.update-copy`]).sort();

describe('what stays', () => {
  test('the newest three, and the newest one at least a day old; the rest goes, each with one line before and one after', () => {
    const it = computer();
    const [one, two, three, four, five, six] = [
      it.copy(1, 3 * DAY),
      it.copy(2, 2 * DAY),
      it.copy(3, 4 * HOUR),
      it.copy(4, 3 * HOUR),
      it.copy(5, 2 * HOUR),
      it.copy(6, HOUR),
    ];
    const ran = it.run();
    expect([ran.code, ran.err]).toEqual([0, '']);
    expect(it.beside()).toEqual(withMarks(two, four, five, six));
    const said = ran.out.trim().split('\n');
    expect(said).toHaveLength(4);
    for (const name of [one, three]) {
      expect(said.filter(line => line.startsWith(`🧹 Deleting the old copy ${name} (`))).toHaveLength(1);
      expect(said.filter(line => line.startsWith(`🧹 Deleted the old copy ${name} (`))).toHaveLength(1);
    }
    for (const line of said)
      expect(it.log()).toMatch(new RegExp(`^\\d{4}-\\d\\d-\\d\\d .* ${RegExp.escape(line)}$`, 'mu'));
  });

  test('three or fewer: nothing goes and nothing is said', () => {
    const it = computer();
    const names = [it.copy(1, 9 * DAY), it.copy(2, 8 * DAY), it.copy(3, 7 * DAY)];
    const ran = it.run();
    expect([ran.code, ran.out, ran.err, it.log()]).toEqual([0, '', '', '']);
    expect(it.beside()).toEqual(withMarks(...names));
  });

  test('a clock that was turned back: the number says which is newer, not the name and not the time', () => {
    const it = computer();
    // The four newest by number carry the oldest names, and all of them say they are days old.
    it.copy(20, 5 * DAY, { number: 1 });
    it.copy(21, 5 * DAY, { number: 2 });
    const kept = [
      it.copy(1, 9 * DAY, { number: 3 }),
      it.copy(2, 9 * DAY, { number: 4 }),
      it.copy(3, 9 * DAY, { number: 5 }),
    ];
    it.run();
    expect(it.beside()).toEqual(withMarks(...kept));
  });

  test('a copy with a time in the future is not known to be old: it stays', () => {
    const it = computer();
    const names = [it.copy(1, -DAY), it.copy(2, 5 * HOUR), it.copy(3, 4 * HOUR), it.copy(4, 3 * HOUR)];
    it.run();
    expect(it.beside()).toEqual(withMarks(...names));
  });

  test('the copy the way back without Nix takes stays, whatever its number: the last one with both programs', () => {
    const it = computer();
    const [one, two, ...rest] = [1, 2, 3, 4, 5].map(n => it.copy(n, (9 - n) * DAY));
    // Three bad updates since: none of them kept programs, and the way back still leads to the second copy.
    for (const [name, programs] of [
      [one, ['fy', 'fyd']],
      [two, ['fy', 'fyd']],
      [rest[0], ['fy']],
    ] as const) {
      mkdirSync(join(it.user, `${name}.programs`));
      for (const program of programs) writeFileSync(join(it.user, `${name}.programs`, program), 'old');
    }
    expect(it.run().code).toBe(0);
    expect(it.beside().filter(name => !/[.](programs|update-copy)$/u.test(name))).toEqual([two, ...rest]);
    expect(existsSync(join(it.user, `${two}.programs/fyd`))).toBe(true);
  });

  test('the copy the way back of Nix takes stays, whatever its number', () => {
    const it = computer();
    const way = it.copy(28, 9 * DAY, { number: 1, nix: true });
    it.copy(1, 8 * DAY, { number: 2, nix: true });
    const kept = [3, 4, 5].map(n => it.copy(n, 2 * DAY, { number: n }));
    it.run();
    expect(it.beside()).toEqual([...withMarks(way, ...kept), `${way}.nix-generation`].sort());
  });
});

describe('the yes of the owner', () => {
  const four = () => {
    const it = computer();
    const names = [1, 2, 3, 4, 5].map(n => it.copy(n, 2 * DAY));
    return { it, names };
  };

  test('is asked of the daemon that runs now, again before each delete', () => {
    const { it, names } = four();
    it.run();
    expect(it.beside()).toEqual(withMarks(...names.slice(2)));
    expect(it.asked()).toEqual(['daemon status', 'update check --json', 'daemon status', 'update check --json']);
  });

  test('turned off while the update ran: nothing goes, and one line says so', () => {
    const { it, names } = four();
    it.says({ answers: [ON.replace('"removeOldCopies":true', '"removeOldCopies":false')] });
    const ran = it.run();
    expect(ran.code).toBe(0);
    expect(ran.out).toBe('📝 No old copy is deleted: Ferretry does not say that you want it\n');
    expect(it.beside()).toEqual(withMarks(...names));
  });

  test('turned off after the first delete: the second one stays', () => {
    const { it, names } = four();
    it.says({ answers: [ON, ON.replace('"removeOldCopies":true', '"removeOldCopies":false')] });
    it.run();
    expect(it.beside()).toEqual(withMarks(...names.filter((_, at) => at !== 1)));
  });

  test('an older version that knows no such setting, an answer that cannot be read, and none at all: nothing goes', () => {
    for (const answer of ['{"current":"5.0.0","autoInstall":true}\n', 'Not signed in\n', '']) {
      const { it, names } = four();
      it.says({ answers: [answer] });
      expect(it.run().code).toBe(0);
      expect(it.beside(), answer).toEqual(withMarks(...names));
    }
  });

  test('Ferretry is off: it is not started by the question, and nothing goes', () => {
    const { it, names } = four();
    it.says({ off: true });
    it.run();
    expect(it.asked()).toEqual(['daemon status']);
    expect(it.beside()).toEqual(withMarks(...names));
  });

  test('a delete that was cut off is not finished without it either', () => {
    const it = computer();
    const cut = it.copy(1, 9 * DAY);
    renameSync(join(it.user, cut), join(it.user, `${cut}.part`));
    it.says({ off: true });
    it.run();
    expect(it.beside()).toEqual([`${cut}.part`, `${cut}.update-copy`]);
  });
});

describe('what is never touched', () => {
  /** Four newer copies with good marks, so that anything beside them would go if it counted. */
  const crowded = () => {
    const it = computer();
    const good = [10, 11, 12, 13].map(n => it.copy(n, 2 * DAY));
    return { it, good: good.slice(1) };
  };

  test('a copy with no mark, as every one made before this', () => {
    const { it, good } = crowded();
    const own = it.copy(1, 90 * DAY, { mark: null });
    const ran = it.run();
    expect(it.beside()).toEqual([own, ...withMarks(...good)].sort());
    expect(ran.out).not.toContain(own);
  });

  test('a mark that names another folder, is not whole, or is a link: left alone, and said', () => {
    const { it, good } = crowded();
    const other = it.copy(1, 90 * DAY, { mark: `1\n999999999\n${String(it.now - 90 * DAY)}\n` });
    const half = it.copy(2, 90 * DAY, { mark: '2\n' });
    const words = it.copy(3, 90 * DAY, { mark: '3\n$(touch x)\n1\n' });
    const linked = it.copy(4, 90 * DAY);
    renameSync(join(it.user, `${linked}.update-copy`), join(it.user, 'elsewhere'));
    symlinkSync(join(it.user, 'elsewhere'), join(it.user, `${linked}.update-copy`));
    const before = it.beside();
    const ran = it.run();
    const gone = before.filter(name => !it.beside().includes(name));
    expect(gone).toEqual(withMarks(`.ferretry${nameOf(10)}`));
    expect(it.beside()).toEqual(expect.arrayContaining([other, half, words, linked, ...good]));
    for (const name of [other, half, words, linked])
      expect(ran.err).toContain(`Left alone: ${name} is not the copy its mark names`);
  });

  test('the copy the home, its state or its config lives in: it is the live data, whatever its name and mark', () => {
    for (const part of ['state', 'config']) {
      const { it, good } = crowded();
      const live = it.copy(1, 90 * DAY);
      mkdirSync(join(it.user, live, part), { recursive: true });
      it.markLast(live);
      symlinkSync(join(it.user, live, part), join(it.home, part));
      expect(it.run().err).toContain(`Left alone: ${live} is not the copy its mark names`);
      expect(it.beside(), part).toEqual(withMarks(live, ...good));
    }
    // The home itself is a link into a copy, with copies of its own beside it.
    const it = computer();
    const live = it.copy(1, 90 * DAY);
    for (const n of [2, 3, 4, 5]) it.copy(n, 2 * DAY);
    rmSync(it.home, { recursive: true });
    it.markLast(live);
    symlinkSync(join(it.user, live), it.home);
    const before = it.beside();
    it.run();
    expect(it.beside()).toEqual(before);
    expect(readFileSync(join(it.user, live, 'state/board'), 'utf8')).toBe('old data');
  });

  test('a link in the place of a copy: neither the link nor what it points to', () => {
    const { it, good } = crowded();
    const name = it.copy(1, 90 * DAY);
    renameSync(join(it.user, name), join(it.user, 'my-own-place'));
    symlinkSync(join(it.user, 'my-own-place'), join(it.user, name));
    it.run();
    expect(it.beside()).toEqual(['my-own-place', ...withMarks(name, ...good)].sort());
    expect(readFileSync(join(it.user, 'my-own-place/state/board'), 'utf8')).toBe('old data');
  });

  test('a folder in the place of a copy that is no Ferretry folder', () => {
    const { it, good } = crowded();
    const name = it.copy(1, 90 * DAY);
    rmSync(join(it.user, name, 'home.json'));
    it.markLast(name);
    expect(it.run().err).toContain(`Left alone: ${name} is not the copy its mark names`);
    expect(it.beside()).toEqual(withMarks(name, ...good));
  });

  test('what a person did since (-newer-), what a way back left (-back-), an unfinished copy, and names of a person, marks or not', () => {
    const { it, good } = crowded();
    const names = ['-newer-20200101-000000', '-back-20200101-000000', '-before-the-move', '-before-20200101', '-notes'];
    for (const name of names) it.copy(1, 90 * DAY, { name });
    const part = it.copy(1, 90 * DAY, { name: '-before-20200101-000000.part', mark: null });
    it.run();
    expect(it.beside()).toEqual([part, ...withMarks(...good, ...names.map(name => `.ferretry${name}`))].sort());
  });

  test('the copies of another Ferretry folder beside this one', () => {
    const { it, good } = crowded();
    const names = [1, 2, 3, 4, 5].map(n => it.copy(n, 90 * DAY, { name: `5${nameOf(n)}` }));
    it.run();
    expect(it.beside()).toEqual(withMarks(...good, ...names));
  });

  test('what a link INSIDE a copy points to', () => {
    const { it } = crowded();
    mkdirSync(join(it.user, 'project'));
    writeFileSync(join(it.user, 'project/work.txt'), 'mine');
    symlinkSync(join(it.user, 'project'), join(it.user, `.ferretry${nameOf(10)}`, 'to-project'));
    it.markLast(`.ferretry${nameOf(10)}`);
    it.run();
    expect(it.beside()).not.toContain(`.ferretry${nameOf(10)}`);
    expect(readFileSync(join(it.user, 'project/work.txt'), 'utf8')).toBe('mine');
  });

  test('anything, while an update or a way back runs: they hold the same lock', () => {
    const { it } = crowded();
    const before = it.beside();
    const held = Bun.spawnSync(
      ['bash', '-c', 'exec 8<"$FY_HOME/home.json"; flock -n 8 || exit 9; bash -p "$1" 8<&-', 'bash', SCRIPT],
      {
        env: { HOME: it.user, PATH: it.path, FY_HOME: it.home },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect([held.exitCode, held.stdout.toString()]).toEqual([0, '']);
    expect(it.beside()).toEqual(before);
  });

  test('a folder that is not a Ferretry folder', () => {
    const { it } = crowded();
    const before = it.beside();
    rmSync(join(it.home, 'home.json'));
    expect(it.run().code).toBe(0);
    expect(it.beside()).toEqual(before);
  });
});

/** Copies made by the update script's own copy_folder and mark_copy, from a home with old files in it: only so the times prove something. */
const madeByTheScript = (times: number) => {
  const it = computer();
  mkdirSync(join(it.home, 'state/deep'), { recursive: true });
  for (const [file, age] of [
    ['state/board', 3 * DAY],
    ['state/deep/settings', 0],
  ] as const) {
    writeFileSync(join(it.home, file), 'old data');
    utimesSync(join(it.home, file), it.now - age, it.now - age);
  }
  const text = readFileSync(join(import.meta.dir, '..', 'update.sh'), 'utf8');
  const step = (name: string): string => new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, 'mu').exec(text)?.[0] ?? '';
  const names = Array.from({ length: times }, (_, at) => `.ferretry${nameOf(at + 1)}`);
  for (const name of names) {
    const ran = Bun.spawnSync(
      [
        'bash',
        '-c',
        `set -euo pipefail\nfail() { echo "$1" >&2; exit 1; }\n${step('copy_folder')}\n${step('mark_copy')}\ncopy_folder "$home" "$copy.part"\nmv -T "$copy.part" "$copy"\nmark_copy`,
      ],
      {
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', home: it.home, copy: join(it.user, name) },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect([ran.exitCode, ran.stderr.toString()]).toEqual([0, '']);
  }
  return { ...it, names, at: (at: number, ...path: string[]): string => join(it.user, names[at] ?? '', ...path) };
};

describe('a copy somebody worked in since is no copy any more', () => {
  /** A minute ahead: the file clock ticks in steps, and a write at the very moment of the mark could carry its time. */
  const later = (path: string): void => utimesSync(path, Date.now() / 1000 + 60, Date.now() / 1000 + 60);

  test('nobody touched them: the oldest two of five go', () => {
    const it = madeByTheScript(5);
    const ran = it.run();
    expect(ran.err).toBe('');
    expect(it.beside()).toEqual(withMarks(...it.names.slice(2)));
  });

  test('a file changed in one, and a new file deep in another: both stay, and it is said', () => {
    const it = madeByTheScript(6);
    writeFileSync(it.at(0, 'state/board'), 'new messages');
    later(it.at(0, 'state/board'));
    writeFileSync(it.at(1, 'state/deep/new'), 'new');
    later(it.at(1, 'state/deep/new'));
    const ran = it.run();
    expect(it.beside()).toEqual(withMarks(...it.names.filter((_, at) => at !== 2)));
    for (const at of [0, 1])
      expect(ran.err).toContain(`Left alone: ${it.names[at] ?? ''} was changed after it was made`);
    expect(readFileSync(it.at(0, 'state/board'), 'utf8')).toBe('new messages');
  });

  test('a file that was only deleted in one: its folder tells, and it stays', () => {
    const it = madeByTheScript(4);
    rmSync(it.at(0, 'state/deep/settings'));
    later(it.at(0, 'state/deep'));
    const ran = it.run();
    expect(ran.err).toContain(`Left alone: ${it.names[0] ?? ''} was changed after it was made`);
    expect(it.beside()).toEqual(withMarks(...it.names));
  });

  test('changed between the first look and the delete: it stays', () => {
    const it = madeByTheScript(4);
    it.says({
      answers: [ON],
      meanwhile: `echo now >'${it.at(0, 'state/now')}'; touch -d '+1 minute' '${it.at(0, 'state/now')}'`,
    });
    const ran = it.run();
    expect(ran.err).toContain(`Left alone: ${it.names[0] ?? ''} was changed after it was made`);
    expect(it.beside()).toEqual(withMarks(...it.names));
  });
});

describe('the programs an update kept beside a copy', () => {
  test('go with their copy, and only with it; a link in their place does not', () => {
    const it = computer();
    const names = [1, 2, 3, 4, 5].map(n => it.copy(n, 2 * DAY));
    for (const at of [0, 3]) mkdirSync(join(it.user, `${names[at] ?? ''}.programs`));
    mkdirSync(join(it.user, 'my-programs'));
    symlinkSync(join(it.user, 'my-programs'), join(it.user, `${names[1] ?? ''}.programs`));
    it.run();
    expect(it.beside()).toEqual(
      [
        'my-programs',
        `${names[1] ?? ''}.programs`,
        `${names[3] ?? ''}.programs`,
        ...withMarks(...names.slice(2)),
      ].sort(),
    );
  });
});

describe('a delete that did not end', () => {
  test('cut off half way: what is left never looks like a good copy, and the next run finishes it', () => {
    const it = computer();
    const cut = it.copy(1, 9 * DAY);
    renameSync(join(it.user, cut), join(it.user, `${cut}.part`));
    rmSync(join(it.user, `${cut}.part/home.json`));
    const names = [2, 3].map(n => it.copy(n, 2 * DAY));
    const ran = it.run();
    expect(ran.out).toContain(`Deleted the old copy ${cut}`);
    expect(it.beside()).toEqual(withMarks(...names));
  });

  test('a folder without the right to write in it goes too', () => {
    const it = computer();
    const locked = it.copy(1, 9 * DAY);
    chmodSync(join(it.user, locked, 'state'), 0o500);
    const names = [2, 3, 4].map(n => it.copy(n, 2 * DAY));
    it.run();
    expect(it.beside()).toEqual(withMarks(...names));
  });

  test('a copy that cannot be put aside stays as it is', () => {
    const it = computer();
    const name = it.copy(1, 9 * DAY, { nix: true });
    mkdirSync(join(it.user, `${name}.part`));
    const names = [2, 3, 4].map(n => it.copy(n, 2 * DAY, { nix: n === 4 }));
    const ran = it.run();
    expect(ran.out).toContain(`Left alone: ${name} could not be put aside`);
    // Whole as it was, with what makes it a way back.
    const ways = [name, names[2] ?? ''].map(folder => `${folder}.nix-generation`);
    expect(it.beside()).toEqual([`${name}.part`, ...ways, ...withMarks(name, ...names)].sort());
    expect(readFileSync(join(it.user, name, 'state/board'), 'utf8')).toBe('old data');
  });
});

test('the folder is a link, and another name than .ferretry: the copies beside the real one', () => {
  const it = computer('data of mine');
  const names = [1, 2, 3, 4].map(n => it.copy(n, 2 * DAY));
  symlinkSync(it.home, join(it.user, 'link'));
  expect(it.run({ FY_HOME: join(it.user, 'link') }).code).toBe(0);
  expect(it.beside()).toEqual(['link', ...withMarks(...names.slice(1))].sort());
});
