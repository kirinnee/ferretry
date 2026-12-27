/**
 * The rows both update scripts share about large files: `nix-update.sh` and `update.sh` leave a ferret's large files
 * (`state/ferrets/sessions/<ferret>/attachments/large`) and unfinished uploads (`.../uploads`) out of the copy, out of the room asked
 * for, and move the large ones over to the older data on the way back. Each test file hands in its own rig (its own stubs and its own
 * way to start the script); the rows are the same, so the two scripts are held to one meaning. All names, sizes and words are made up.
 */
import { expect } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { nodeFs } from '../../../packages/core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../packages/core/kernel/host/roots.ts';

export interface Ran {
  readonly code: number;
  readonly text: string;
  readonly last: string;
}

/** What a test file gives: a made-up machine whose script can update, go back, and whose `mv` can be told to fail. */
export interface Rig {
  readonly home: string;
  /** kB the script asks for on top of twice the data (the installer's own room in update.sh). */
  readonly roomBase: number;
  update(): Ran;
  back(): Ran;
  /** A `mv` that fails when the words of its call hold `word`. */
  failMove(word: string): void;
  restoreMove(): void;
}

export type Make = (options?: { readonly freeKb?: number }) => Rig;

const ONE = 'a'.repeat(1_000_000);
const TWO = 'b'.repeat(3_000_000);

const sessions = (home: string): string => join(home, 'state/ferrets/sessions');
const large = (home: string, ferret: string): string => join(sessions(home), ferret, 'attachments/large');
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

/** Ferret f1: two large files (1 MB and 3 MB), an unfinished upload, a small file, and a folder of the same name in its own work. */
export const seed = (home: string, ferret = 'f1'): void => {
  put(join(large(home, ferret), 'idA/clip.bin'), ONE);
  put(join(large(home, ferret), 'idB/film.bin'), TWO);
  put(join(sessions(home), ferret, 'uploads/half.bin'), 'half of a file');
  put(join(sessions(home), ferret, 'notes.txt'), 'small file');
  put(join(sessions(home), ferret, 'work/attachments/large/x/own.txt'), "a person's own work");
};

export const copyOf = (home: string): string => {
  const names = readdirSync(dirname(home)).filter(name =>
    new RegExp(`^${basename(home)}-before-\\d{8}-\\d{6}$`, 'u').test(name),
  );
  return join(dirname(home), names.at(-1) ?? 'no-copy');
};
export const newerOf = (home: string): string[] =>
  readdirSync(dirname(home))
    .filter(name => name.startsWith(`${basename(home)}-newer-`))
    .sort()
    .map(name => join(dirname(home), name));

/** The file as the daemon's own root handle reads it: the internal `sessions` root, scoped to the ferret. */
export const readByRoot = async (home: string, ferret: string, relative: string): Promise<string> => {
  const roots = rootsPortFor(
    nodeFs(() => 'r'),
    { home, plugin: 'ferrets' as never, worktrees: `${home}-worktrees` },
    ['sessions'],
    () => undefined,
    { random: () => 'r' },
  );
  const root = roots.root('sessions', { subfolder: ferret });
  const path = root.resolve(relative);
  if (!path.ok) throw new Error(`the root refused the name: ${String(path.error)}`);
  return await root.readText(path.value, 8_000_000);
};

const ok = (ran: Ran): Ran => {
  expect(ran.text).not.toContain('NOT done');
  expect(ran.code).toBe(0);
  return ran;
};

/** The rows. `test` and `describe` are the file's own (skipped off Linux). */
export const largeFileRows = (
  describe: (name: string, body: () => void) => void,
  test: (name: string, body: () => void | Promise<void>) => void,
  make: Make,
): void => {
  describe('large files and unfinished uploads stay out of the copy and come back with back', () => {
    // FIRST of all: not only `test -f`, but the daemon's own root handle, which refuses a file with two names.
    test('after back the large file is in the home with one name, and the root handle of the daemon reads it', async () => {
      const it = make();
      seed(it.home);
      ok(it.update());
      ok(it.back());
      const file = join(large(it.home, 'f1'), 'idA/clip.bin');
      expect(readFileSync(file, 'utf8')).toBe(ONE);
      expect(statSync(file).nlink).toBe(1);
      expect(statSync(join(large(it.home, 'f1'), 'idB/film.bin')).nlink).toBe(1);
      expect(await readByRoot(it.home, 'f1', 'attachments/large/idA/clip.bin')).toBe(ONE);
      expect(await readByRoot(it.home, 'f1', 'attachments/large/idB/film.bin')).toBe(TWO);
      // Nothing was copied, so nothing of it lies in the copy, and nothing is left in the folder put aside.
      expect(existsSync(large(copyOf(it.home), 'f1'))).toBe(false);
      expect(existsSync(join(newerOf(it.home)[0] ?? '', 'state/ferrets/sessions/f1/attachments/large'))).toBe(false);
    });

    test('a large file and an unfinished upload are not in the copy; a small file and a folder of the same name deeper in the work are', () => {
      const it = make();
      seed(it.home);
      ok(it.update());
      const session = join(sessions(copyOf(it.home)), 'f1');
      expect(existsSync(join(session, 'attachments/large'))).toBe(false);
      expect(existsSync(join(session, 'uploads'))).toBe(false);
      expect(readFileSync(join(session, 'notes.txt'), 'utf8')).toBe('small file');
      expect(readFileSync(join(session, 'work/attachments/large/x/own.txt'), 'utf8')).toBe("a person's own work");
      // They stay where they were.
      expect(readFileSync(join(large(it.home, 'f1'), 'idB/film.bin'), 'utf8')).toBe(TWO);
      expect(existsSync(join(sessions(it.home), 'f1/uploads/half.bin'))).toBe(true);
    });

    test('the room asked for does not count them: what would not fit twice does not stop the update', () => {
      // Room for the rest of the data twice and a little more, not for the 4 MB of large files twice.
      const it = make();
      const tight = make({ freeKb: it.roomBase + 1500 });
      seed(tight.home);
      expect(ok(tight.update()).last).toStartWith('✅');
      // The same room, with the large files counted as files of the work: the update is refused.
      const counted = make({ freeKb: it.roomBase + 1500 });
      put(join(sessions(counted.home), 'f1/work/big.bin'), ONE + TWO);
      const ran = counted.update();
      expect(ran.code).toBe(1);
      expect(ran.text).toContain('not enough free disk space');
    });

    test('says before the copy how many large files stay and how big they are, only when there are any', () => {
      const two = make();
      seed(two.home);
      expect(ok(two.update()).text).toContain(
        '2 large files (4.0 MB) are not in the copy. They stay in your Ferretry folder.',
      );
      const one = make();
      seed(one.home);
      rmSync(join(large(one.home, 'f1'), 'idB'), { recursive: true });
      expect(ok(one.update()).text).toContain(
        '1 large file (1.0 MB) is not in the copy. It stays in your Ferretry folder.',
      );
      const none = make();
      put(join(sessions(none.home), 'f1/notes.txt'), 'small file');
      expect(ok(none.update()).text).not.toContain('not in the copy');
    });

    test('a name that is there already stays, and the other one stays in the folder put aside', () => {
      const it = make();
      seed(it.home);
      ok(it.update());
      put(join(large(copyOf(it.home), 'f1'), 'idA/clip.bin'), 'the older one');
      ok(it.back());
      expect(readFileSync(join(large(it.home, 'f1'), 'idA/clip.bin'), 'utf8')).toBe('the older one');
      expect(readFileSync(join(large(it.home, 'f1'), 'idB/film.bin'), 'utf8')).toBe(TWO);
      expect(readFileSync(join(large(newerOf(it.home)[0] ?? '', 'f1'), 'idA/clip.bin'), 'utf8')).toBe(ONE);
    });

    test('a ferret made since the copy stays whole in the folder put aside', () => {
      const it = make();
      seed(it.home);
      ok(it.update());
      seed(it.home, 'f3');
      ok(it.back());
      expect(existsSync(join(sessions(it.home), 'f3'))).toBe(false);
      const aside = newerOf(it.home)[0] ?? '';
      expect(readFileSync(join(large(aside, 'f3'), 'idA/clip.bin'), 'utf8')).toBe(ONE);
      expect(readFileSync(join(large(aside, 'f3'), 'idB/film.bin'), 'utf8')).toBe(TWO);
      expect(readFileSync(join(large(it.home, 'f1'), 'idB/film.bin'), 'utf8')).toBe(TWO);
    });

    test('a link in the place of large, or of a session folder, is not followed', () => {
      const it = make();
      seed(it.home);
      seed(it.home, 'f2');
      ok(it.update());
      const copy = copyOf(it.home);
      const elsewhere = join(dirname(it.home), 'elsewhere');
      const other = join(dirname(it.home), 'other');
      mkdirSync(elsewhere);
      mkdirSync(other);
      mkdirSync(join(sessions(copy), 'f1/attachments'), { recursive: true });
      symlinkSync(elsewhere, large(copy, 'f1'));
      rmSync(join(sessions(copy), 'f2'), { recursive: true });
      symlinkSync(other, join(sessions(copy), 'f2'));
      ok(it.back());
      expect(readdirSync(elsewhere)).toEqual([]);
      expect(readdirSync(other)).toEqual([]);
      expect(lstatSync(large(it.home, 'f1')).isSymbolicLink()).toBe(true);
      expect(readlinkSync(large(it.home, 'f1'))).toBe(elsewhere);
      const aside = newerOf(it.home)[0] ?? '';
      expect(readFileSync(join(large(aside, 'f1'), 'idB/film.bin'), 'utf8')).toBe(TWO);
      expect(readFileSync(join(large(aside, 'f2'), 'idB/film.bin'), 'utf8')).toBe(TWO);
    });

    test('a move that fails does not stop the way back: the last line names the folder and how many files still lie there', () => {
      const it = make();
      seed(it.home);
      ok(it.update());
      mkdirSync(large(copyOf(it.home), 'f1'), { recursive: true });
      it.failMove('idB');
      const ran = ok(it.back());
      const aside = newerOf(it.home)[0] ?? '';
      expect(ran.last).toStartWith('✅ You are back.');
      expect(ran.last).toContain(`1 large file still lies in ${aside}`);
      expect(readFileSync(join(large(it.home, 'f1'), 'idA/clip.bin'), 'utf8')).toBe(ONE);
      expect(existsSync(join(large(it.home, 'f1'), 'idB'))).toBe(false);
      expect(readFileSync(join(large(aside, 'f1'), 'idB/film.bin'), 'utf8')).toBe(TWO);
    });

    test('cut off in the middle and run again: the rest comes from the first folder put aside', () => {
      const it = make();
      seed(it.home);
      ok(it.update());
      mkdirSync(large(copyOf(it.home), 'f1'), { recursive: true });
      it.failMove('idB');
      ok(it.back());
      const first = newerOf(it.home)[0] ?? '';
      it.restoreMove();
      // The stamp of a folder put aside is the second it was made in.
      Bun.sleepSync(1100);
      const again = ok(it.back());
      expect(newerOf(it.home)).toHaveLength(2);
      expect(readFileSync(join(large(it.home, 'f1'), 'idA/clip.bin'), 'utf8')).toBe(ONE);
      expect(readFileSync(join(large(it.home, 'f1'), 'idB/film.bin'), 'utf8')).toBe(TWO);
      expect(existsSync(join(large(first, 'f1'), 'idB'))).toBe(false);
      expect(again.last).not.toContain('still lie');
    });

    test('a move that fails where find fails too (a folder nobody may read) does not stop the way back either', () => {
      const it = make();
      seed(it.home);
      ok(it.update());
      mkdirSync(large(copyOf(it.home), 'f1'), { recursive: true });
      it.failMove('idB');
      const locked = join(large(it.home, 'f1'), 'idB');
      chmodSync(locked, 0o000);
      try {
        const ran = ok(it.back());
        const aside = newerOf(it.home)[0] ?? '';
        expect(ran.last).toStartWith('✅ You are back.');
        expect(ran.last).toContain(`1 large file still lies in ${aside}`);
        expect(readFileSync(join(large(it.home, 'f1'), 'idA/clip.bin'), 'utf8')).toBe(ONE);
      } finally {
        for (const aside of newerOf(it.home))
          if (existsSync(join(large(aside, 'f1'), 'idB'))) chmodSync(join(large(aside, 'f1'), 'idB'), 0o755);
        if (existsSync(locked)) chmodSync(locked, 0o755);
      }
    });

    test('a large file that lies in the copy (made by an older line) comes back, and so does the one beside it', () => {
      const it = make();
      seed(it.home);
      ok(it.update());
      put(join(large(copyOf(it.home), 'f1'), 'idOld/old.bin'), 'in the copy');
      ok(it.back());
      expect(readFileSync(join(large(it.home, 'f1'), 'idOld/old.bin'), 'utf8')).toBe('in the copy');
      expect(readFileSync(join(large(it.home, 'f1'), 'idA/clip.bin'), 'utf8')).toBe(ONE);
      expect(statSync(join(large(it.home, 'f1'), 'idOld/old.bin')).nlink).toBe(1);
    });
  });
};
