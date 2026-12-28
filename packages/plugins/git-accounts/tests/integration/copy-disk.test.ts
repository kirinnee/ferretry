/**
 * The copy's folder work with a REAL git and the kernel's real held roots (only the transport is a stand-in). Every row ends by looking
 * at the disk: what is there, what is not, and that nothing of the person's was replaced or deleted.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { copyWorld, execute } from './copy-world.ts';

const worlds: Awaited<ReturnType<typeof copyWorld>>[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.done();
});
const make = async (options?: Parameters<typeof copyWorld>[0]) => {
  const world = await copyWorld(options);
  worlds.push(world);
  return world;
};
const names = (path: string): string[] => readdirSync(path).sort();
const parts = (path: string): string[] => names(path).filter(name => name.startsWith('.fy-copy-'));

const idOf = (path: string): string => {
  const found = statSync(path);
  return `${String(found.dev)}:${String(found.ino)}`;
};

describe('own folder', () => {
  test('the good end: the repository lies in its own folder, no part folder is left, the move was ONE mv -T', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    const end = await w.disk.ownFolder(w.run(base));
    expect(end).toMatchObject({ kind: 'here', path: join(base, 'home-manager') });
    expect(names(join(base, 'home-manager'))).toEqual(['.git', 'a.txt', 'sub']);
    expect(readFileSync(join(base, 'home-manager', 'a.txt'), 'utf8')).toBe('from the repository');
    expect(parts(base)).toEqual([]);
    const moves = w.calls.filter(call => call.program === 'mv');
    expect(moves).toHaveLength(1);
    expect(moves[0]?.args.slice(0, 3)).toEqual(['-T', '-n', '--']);
  });
  test('an old EMPTY own part folder is taken away when an own-folder copy ends here; the mark of a straight copy and a part with something in it stay', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    const empty = `.fy-copy-${crypto.randomUUID()}`;
    const full = `.fy-copy-${crypto.randomUUID()}`;
    const mark = `.fy-copy-in-${crypto.randomUUID()}`;
    mkdirSync(join(base, empty));
    mkdirSync(join(base, mark));
    mkdirSync(join(base, full));
    writeFileSync(join(base, full, 'theirs.txt'), 'theirs');
    const end = await w.disk.ownFolder(w.run(base));
    expect(end).toMatchObject({ kind: 'here' });
    // the empty own part is gone; the straight copy's mark and a part with something in it stay
    expect(parts(base).sort()).toEqual([full, mark].sort());
    expect(readFileSync(join(base, full, 'theirs.txt'), 'utf8')).toBe('theirs');
  });
  test('a .git that came into the folder since the placement: an own-folder copy is refused with the sentence, no part, no folder, no git', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(join(base, '.git'), { recursive: true });
    const end = await w.disk.ownFolder(w.run(base));
    expect(end).toEqual({
      kind: 'failed',
      words: 'This project is itself a repository, so nothing is copied into it.',
    });
    expect(parts(base)).toEqual([]);
    expect(names(base)).toEqual(['.git']);
    expect(w.calls.some(call => call.program === 'git')).toBe(false);
  });
  test('the FINAL folder name is judged by the gate too: a repository called .ssh in a place whose own .ssh is refused is not copied, nothing is made', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    const end = await w.disk.ownFolder(
      w.run(base, { name: '.ssh', verdict: async real => (real.endsWith('/.ssh') ? 'private' : undefined) }),
    );
    expect(end).toEqual({ kind: 'failed', words: 'That folder holds keys or sign-ins, so nothing is copied into it.' });
    expect(names(base)).toEqual([]);
    expect(w.calls.some(call => call.program === 'git')).toBe(false);
  });
  test('a name taken by a folder of the person: nothing is copied and their folder is untouched', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(join(base, 'home-manager'), { recursive: true });
    writeFileSync(join(base, 'home-manager', 'mine.txt'), 'mine');
    const end = await w.disk.ownFolder(w.run(base));
    expect(end.kind).toBe('failed');
    expect(names(join(base, 'home-manager'))).toEqual(['mine.txt']);
    expect(parts(base)).toEqual([]);
    expect(w.calls.some(call => call.program === 'git')).toBe(false);
  });
  test('a file turning up under the final name between the look and the move is never replaced', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    w.hooks.before = program => {
      if (program === 'mv') writeFileSync(join(base, 'home-manager'), 'a file that is not ours');
      return undefined;
    };
    const end = await w.disk.ownFolder(w.run(base));
    expect(end.kind).toBe('failed');
    expect(readFileSync(join(base, 'home-manager'), 'utf8')).toBe('a file that is not ours');
    expect(parts(base)).toEqual([]);
  });
  test('a folder with a file in it turning up under the final name keeps its file', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    w.hooks.before = program => {
      if (program === 'mv') {
        mkdirSync(join(base, 'home-manager'));
        writeFileSync(join(base, 'home-manager', 'theirs.txt'), 'theirs');
      }
      return undefined;
    };
    const end = await w.disk.ownFolder(w.run(base));
    expect(end.kind).toBe('failed');
    expect(readFileSync(join(base, 'home-manager', 'theirs.txt'), 'utf8')).toBe('theirs');
    expect(names(join(base, 'home-manager'))).toEqual(['theirs.txt']);
  });
  test('Cancel while git runs: git is ended and waited for, the part folder is gone, the base is as before', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    const stop = new AbortController();
    w.hooks.before = (program, args) => {
      if (program === 'git' && args.includes('clone')) {
        setTimeout(() => stop.abort(), 150);
        return 'sleep';
      }
      return undefined;
    };
    const end = await w.disk.ownFolder(w.run(base, { signal: stop.signal }));
    expect(end.kind).toBe('cancelled');
    expect(names(base)).toEqual([]);
  });
  test('the part folder swapped for a link before it is deleted: nothing behind the link is deleted', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    const keep = join(w.outside, 'keep');
    mkdirSync(keep);
    writeFileSync(join(keep, 'precious.txt'), 'precious');
    const job = crypto.randomUUID();
    w.hooks.before = (program, args) => {
      if (program === 'git' && args.includes('clone')) {
        const part = join(base, `.fy-copy-${job}`);
        renameSync(part, `${part}-moved`);
        symlinkSync(keep, part);
        return 'sleep';
      }
      return undefined;
    };
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    const end = await w.disk.ownFolder(w.run(base, { job, signal: stop.signal }));
    expect(end.kind).toBe('cancelled');
    expect(readFileSync(join(keep, 'precious.txt'), 'utf8')).toBe('precious');
    expect(end.words).toContain('left');
  });
  test('our part name swapped for a folder with a file in it: the file is still there afterwards', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    const job = crypto.randomUUID();
    w.hooks.before = (program, args) => {
      if (program === 'git' && args.includes('clone')) {
        const part = join(base, `.fy-copy-${job}`);
        renameSync(part, `${part}-moved`);
        mkdirSync(part);
        writeFileSync(join(part, 'theirs.txt'), 'theirs');
        return 'sleep';
      }
      return undefined;
    };
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    await w.disk.ownFolder(w.run(base, { job, signal: stop.signal }));
    expect(readFileSync(join(base, `.fy-copy-${job}`, 'theirs.txt'), 'utf8')).toBe('theirs');
  });
  test('without mv -T (a Mac) there is no move at all: the final name is made and cloned into', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    const end = await w.disk.ownFolder(w.run(base, { moveT: false }));
    expect(end.kind).toBe('here');
    expect(w.calls.some(call => call.program === 'mv')).toBe(false);
    expect(names(join(base, 'home-manager'))).toEqual(['.git', 'a.txt', 'sub']);
  });
  test('a name beginning with a dot or a hyphen is only ever a relative name behind --', async () => {
    const w = await make();
    const base = join(w.user, 'projects');
    mkdirSync(base);
    const end = await w.disk.ownFolder(w.run(base, { name: '.dotted-name' }));
    expect(end.kind).toBe('here');
    expect(existsSync(join(base, '.dotted-name', 'a.txt'))).toBe(true);
    for (const call of w.calls.filter(each => ['mkdir', 'mv', 'rmdir'].includes(each.program)))
      expect(call.args).toContain('--');
  });
});

describe('straight in', () => {
  const emptyHome = async () => {
    const w = await make();
    const base = join(w.user, 'home-manager');
    mkdirSync(base);
    return { w, base };
  };
  test('the good end: the repository is straight in the empty folder, status is clean, no part folder is left', async () => {
    const { w, base } = await emptyHome();
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end).toMatchObject({ kind: 'here', path: base });
    expect(names(base)).toEqual(['.git', 'a.txt', 'sub']);
    expect((await execute('git', ['status', '--porcelain'], base)).stdout).toBe('');
    expect(w.calls.filter(call => call.program === 'git').some(call => call.args.includes('-f'))).toBe(false);
    expect(w.calls.filter(call => call.program === 'git').some(call => call.args[0] === 'checkout')).toBe(false);
  });
  test('an old EMPTY part folder of a cut-short copy is taken away when a new copy ends here; a part folder with something in it stays', async () => {
    const { w, base } = await emptyHome();
    const old = join(base, `.fy-copy-${crypto.randomUUID()}`);
    mkdirSync(old);
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end).toMatchObject({ kind: 'here', path: base });
    expect(parts(base)).toEqual([]);
  });
  test('an empty repository is "it is empty": done, no error', async () => {
    const w = await make({ commit: false });
    const base = join(w.user, 'home-manager');
    mkdirSync(base);
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end.kind).toBe('here');
    expect(end.words).toContain('empty');
    expect(parts(base)).toEqual([]);
  });
  test('an EMPTY .git folder that is there is refused and no .git/.git is made', async () => {
    const { w, base } = await emptyHome();
    mkdirSync(join(base, '.git'));
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end.kind).toBe('failed');
    expect(names(join(base, '.git'))).toEqual([]);
  });
  test('an empty .git turning up between the look and the move is refused too', async () => {
    const { w, base } = await emptyHome();
    w.hooks.before = (program, args) => {
      if (program === 'mv' && args.some(arg => arg.endsWith('/.git'))) mkdirSync(join(base, '.git'));
      return undefined;
    };
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end.kind).toBe('failed');
    expect(names(join(base, '.git'))).toEqual([]);
    expect(existsSync(join(base, '.git', '.git'))).toBe(false);
  });
  test('a file of the same name in the way is named BEFORE anything is written, .git goes back, the folder is as it was', async () => {
    const { w, base } = await emptyHome();
    w.hooks.before = program => {
      if (program === 'mv') writeFileSync(join(base, 'a.txt'), 'mine');
      return undefined;
    };
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end.kind).toBe('failed');
    expect(end.words).toContain('a.txt');
    expect(readFileSync(join(base, 'a.txt'), 'utf8')).toBe('mine');
    expect(names(base)).toEqual(['a.txt']);
  });
  test('a write in .git after the move (the index replaced) means .git is NOT taken back: everything stays and it is said', async () => {
    const { w, base } = await emptyHome();
    w.hooks.before = (program, args) => {
      if (program === 'mv') writeFileSync(join(base, 'a.txt'), 'mine');
      if (program === 'git' && args[0] === 'status') {
        // someone else writes the index the way git does: a new file, renamed over
        const index = join(base, '.git', 'index');
        writeFileSync(`${index}.other`, readFileSync(index));
        renameSync(`${index}.other`, index);
      }
      return undefined;
    };
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end.kind).toBe('failed');
    expect(end.words).toContain('something wrote in it since');
    expect(existsSync(join(base, '.git'))).toBe(true);
    expect(readFileSync(join(base, 'a.txt'), 'utf8')).toBe('mine');
  });
  test('a folder or a link of the same name in the way is named and kept', async () => {
    for (const kind of ['directory', 'link']) {
      const { w, base } = await emptyHome();
      let fired = false;
      w.hooks.before = program => {
        if (program === 'mv' && !fired) {
          fired = true;
          if (kind === 'directory') {
            mkdirSync(join(base, 'sub'));
            writeFileSync(join(base, 'sub', 'mine.txt'), 'mine');
          } else symlinkSync(w.outside, join(base, 'sub'));
        }
        return undefined;
      };
      const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
      expect(end.kind).toBe('failed');
      expect(end.words).toContain('sub');
      expect(names(base)).toEqual(['sub']);
      if (kind === 'directory') expect(readFileSync(join(base, 'sub', 'mine.txt'), 'utf8')).toBe('mine');
    }
  });
  test('a file written while checkout-index runs stays, and is named as not as in the repository', async () => {
    const { w, base } = await emptyHome();
    w.hooks.before = (program, args) => {
      if (program === 'git' && args[0] === 'checkout-index') writeFileSync(join(base, 'a.txt'), 'written meanwhile');
      return undefined;
    };
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end.kind).toBe('incomplete');
    expect(end.words).toContain('a.txt');
    expect(end.words).not.toContain('you changed');
    expect(readFileSync(join(base, 'a.txt'), 'utf8')).toBe('written meanwhile');
    expect(existsSync(join(base, '.git'))).toBe(true);
  });
  test('Cancel while git clones: the folder is as before and nothing is left', async () => {
    const { w, base } = await emptyHome();
    const stop = new AbortController();
    w.hooks.before = (program, args) => {
      if (program === 'git' && args.includes('clone')) {
        setTimeout(() => stop.abort(), 150);
        return 'sleep';
      }
      return undefined;
    };
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in', signal: stop.signal }));
    expect(end.kind).toBe('cancelled');
    expect(names(base)).toEqual([]);
  });
  test('git ended in the middle of the write, then Try again writes what is missing and keeps what is there', async () => {
    const { w, base } = await emptyHome();
    const stop = new AbortController();
    w.hooks.before = (program, args) => {
      if (program === 'git' && args[0] === 'checkout-index') {
        // the write is cut after one file: a.txt is there (written by hand here), the rest is not
        writeFileSync(join(base, 'a.txt'), 'from the repository');
        setTimeout(() => stop.abort(), 150);
        return 'sleep';
      }
      return undefined;
    };
    const cut = await w.disk.straightIn(w.run(base, { mode: 'straight-in', signal: stop.signal }));
    expect(cut.kind).toBe('incomplete');
    expect(cut.words).toContain('sub/b.txt');
    expect(existsSync(join(base, 'sub'))).toBe(false);
    w.hooks.before = undefined;
    const again = await w.disk.resume(
      w.run(base, { mode: 'straight-in', expectGit: cut.kind === 'incomplete' ? cut.gitId : undefined }),
    );
    expect(again.kind).toBe('here');
    expect(readFileSync(join(base, 'sub', 'b.txt'), 'utf8')).toBe('b');
    expect((await execute('git', ['status', '--porcelain'], base)).stdout).toBe('');
  });
  test('a git lock of an earlier run is only named, never removed', async () => {
    const { w, base } = await emptyHome();
    expect((await w.disk.straightIn(w.run(base, { mode: 'straight-in' }))).kind).toBe('here');
    writeFileSync(join(base, '.git', 'index.lock'), '');
    const again = await w.disk.resume(w.run(base, { mode: 'straight-in', expectGit: idOf(join(base, '.git')) }));
    expect(again.kind).toBe('incomplete');
    expect(again.words).toContain('safe to remove .git/index.lock');
    expect(existsSync(join(base, '.git', 'index.lock'))).toBe(true);
  });
  test('a repository of 25,000 files: git status is several MiB, and the copy still ends as here', async () => {
    const w = await make({ files: 25_000 });
    const base = join(w.user, 'home-manager');
    mkdirSync(base);
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end.kind).toBe('here');
    expect((await execute('git', ['status', '--porcelain'], base)).stdout).toBe('');
    expect(parts(base)).toEqual([]);
  }, 110_000);
  test('Cancel while checkout-index writes: git is waited for, then git status is still asked and the folder says what is missing', async () => {
    const { w, base } = await emptyHome();
    const stop = new AbortController();
    w.hooks.before = (program, args) => {
      if (program === 'git' && args[0] === 'checkout-index') {
        setTimeout(() => stop.abort(), 100);
        return 'sleep';
      }
      return undefined;
    };
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in', signal: stop.signal }));
    expect(end.kind).toBe('incomplete');
    expect(end.words).toContain('a.txt');
    expect(existsSync(join(base, '.git'))).toBe(true);
  });
  test('NO NET is not "no access": a timeout says this computer could not reach GitHub; only GitHub\'s own "Repository not found" is no access', async () => {
    const cases: [string, string, string][] = [
      [
        'ssh: connect to host github.com port 22: Connection timed out\nfatal: Could not read from remote repository.',
        'could not reach GitHub',
        'did not give',
      ],
      [
        'ssh: Could not resolve hostname github.com: Temporary failure in name resolution\nfatal: Could not read from remote repository.',
        'could not reach GitHub',
        'did not give',
      ],
      [
        'ERROR: Repository not found.\nfatal: Could not read from remote repository.',
        'did not give',
        'could not reach',
      ],
    ];
    for (const [say, has, hasNot] of cases) {
      const { w, base } = await emptyHome();
      w.hooks.before = (program, args) => (program === 'git' && args.includes('clone') ? { say } : undefined);
      const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
      expect(end.kind).toBe('failed');
      expect(end.words).toContain(has);
      expect(end.words).not.toContain(hasNot);
    }
  });
  test('Try again writes only into the .git Ferretry moved: another repository in its place stays untouched, index too', async () => {
    const { w, base } = await emptyHome();
    const stop = new AbortController();
    w.hooks.before = (program, args) => {
      if (program === 'git' && args[0] === 'checkout-index') {
        setTimeout(() => stop.abort(), 100);
        return 'sleep';
      }
      return undefined;
    };
    const cut = await w.disk.straightIn(w.run(base, { mode: 'straight-in', signal: stop.signal }));
    expect(cut.kind).toBe('incomplete');
    w.hooks.before = undefined;
    // another repository takes the place of .git
    renameSync(join(base, '.git'), join(base, '.git-was'));
    mkdirSync(join(base, '.git'));
    await execute('git', ['init', '-q'], base);
    const index = existsSync(join(base, '.git', 'index'));
    const again = await w.disk.resume(
      w.run(base, { mode: 'straight-in', expectGit: cut.kind === 'incomplete' ? cut.gitId : undefined }),
    );
    expect(again.kind).toBe('failed');
    expect(again.words).toContain('not the one Ferretry copied');
    expect(existsSync(join(base, 'a.txt'))).toBe(false);
    expect(existsSync(join(base, '.git', 'index'))).toBe(index);
  });
  test('a staged change survives Try again: an index that is there is taken as it is, only what is missing is written', async () => {
    const { w, base } = await emptyHome();
    const stop = new AbortController();
    w.hooks.before = (program, args) => {
      if (program === 'git' && args[0] === 'checkout-index') {
        setTimeout(() => stop.abort(), 100);
        return 'sleep';
      }
      return undefined;
    };
    const cut = await w.disk.straightIn(w.run(base, { mode: 'straight-in', signal: stop.signal }));
    expect(cut.kind).toBe('incomplete');
    w.hooks.before = undefined;
    writeFileSync(join(base, 'mine.txt'), 'staged');
    await execute('git', ['add', 'mine.txt'], base);
    const again = await w.disk.resume(
      w.run(base, { mode: 'straight-in', expectGit: cut.kind === 'incomplete' ? cut.gitId : undefined }),
    );
    expect(['here', 'incomplete']).toContain(again.kind);
    expect((await execute('git', ['diff', '--cached', '--name-only'], base)).stdout).toContain('mine.txt');
    expect(readFileSync(join(base, 'sub', 'b.txt'), 'utf8')).toBe('b');
  });
  test('git-lfs: the copy uses no settings of the computer, so a stored file stays a small POINTER text and the copy still ends here', async () => {
    const w = await make({ lfs: true });
    const base = join(w.user, 'home-manager');
    mkdirSync(base);
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end.kind).toBe('here');
    expect(end.words).toContain('git lfs pull');
    expect(readFileSync(join(base, 'big.bin'), 'utf8')).toBe(
      'version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n',
    );
    expect((await execute('git', ['status', '--porcelain'], base)).stdout).toBe('');
  });
  test('a lone .DS_Store counts as empty and is never deleted', async () => {
    const { w, base } = await emptyHome();
    writeFileSync(join(base, '.DS_Store'), 'note');
    const end = await w.disk.straightIn(w.run(base, { mode: 'straight-in' }));
    expect(end.kind).toBe('here');
    expect(readFileSync(join(base, '.DS_Store'), 'utf8')).toBe('note');
  });
});
