import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownDirenvScript } from '../../../../daemon/lib/own-kill/direnv-script.ts';

/**
 * Ferretry's own `direnv` for a ferret, run as a file on a made-up PATH, beside real git worktrees. The real direnv is a stand-in: its yes
 * is a file named by path and content (as the real one's), a list of trusted folders says "allowed" with no such file, and every other
 * word prints what it was given and ends 7.
 */
let root: string;
let ours: string;
let theirs: string;
let bare: string;
const REAL = `#!/bin/sh
if [ "$1" = status ]; then
  d=$PWD
  while [ -n "$d" ] && [ ! -f "$d/.envrc" ]; do d=\${d%/*}; done
  way=$YES/$(printf '%s' "$d" | cat - "$d/.envrc" | cksum | tr ' ' -)
  echo "Found RC path $d/.envrc"
  if [ -f "$way" ] || [ -f "$YES/trusted" ]; then echo 'Found RC allowed 0'; else echo 'Found RC allowed 1'; fi
  echo "Found RC allowPath $way"
  exit 0
fi
if [ "$1" = yes ]; then : > "$YES/$(printf '%s' "$2" | cat - "$2/.envrc" | cksum | tr ' ' -)"; exit 0; fi
echo "real: $# $* IFS=\${#IFS}"
exit 7
`;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "fy-direnv it's-")));
  ours = join(root, 'ours');
  theirs = join(root, 'their own');
  bare = join(root, 'no git');
  for (const folder of [ours, theirs, bare]) mkdirSync(folder);
  writeFileSync(join(ours, 'direnv'), ownDirenvScript());
  writeFileSync(join(theirs, 'direnv'), REAL);
  for (const folder of [ours, theirs]) chmodSync(join(folder, 'direnv'), 0o755);
  for (const name of ['sh', 'env', 'cat', 'cmp', 'cksum', 'tr']) symlinkSync(Bun.which(name) ?? '', join(bare, name));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PATHS = (): string => `${ours}::/nowhere:${theirs}:${process.env.PATH ?? ''}:/usr/bin:/bin`;
const run = (line: string, cwd = root, env: Record<string, string> = {}) => {
  const done = Bun.spawnSync(['/bin/sh', '-c', line], {
    cwd,
    env: {
      PATH: PATHS(),
      YES: join(root, 'yes'),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    out: new TextDecoder().decode(done.stdout),
    err: new TextDecoder().decode(done.stderr),
    code: done.exitCode,
  };
};
const ASK = 'Ask them to run it in a terminal of their own.\n';
const refused = (done: ReturnType<typeof run>, why = ''): void => {
  expect({ out: done.out, code: done.code }).toEqual({ out: '', code: 1 });
  expect(done.err).toMatch(/^ferretry: direnv \w+ is the person's to run/u);
  expect(done.err).toContain(why);
  expect(done.err).toEndWith(ASK);
  expect(done.err.split('\n')).toHaveLength(2);
};

let repositories = 0;
/** A repository with one `.envrc` at its top and one below, allowed by the person at the top, and a linked worktree of it. */
function repository(name = 'lantern'): { main: string; tree: string } {
  repositories += 1;
  const at = join(root, `r${repositories}`);
  const main = join(at, name);
  const tree = join(at, 'trees', 'fix');
  mkdirSync(join(main, 'shop'), { recursive: true });
  mkdirSync(join(root, 'yes'), { recursive: true });
  writeFileSync(join(main, '.envrc'), 'PATH_add bin\n');
  writeFileSync(join(main, 'shop/.envrc'), 'PATH_add shop-bin\n');
  const made = run(
    'git init -q . && git add -A && git -c user.name=a -c user.email=a@example.test commit -q -m first && git worktree add -q ../trees/fix && "$REAL" yes "$PWD"',
    main,
    { REAL: join(theirs, 'direnv') },
  );
  if (made.code !== 0) throw new Error(made.err);
  return { main, tree };
}

describe("Ferretry's own direnv", () => {
  for (const line of [
    'direnv allow',
    'direnv permit .',
    'direnv grant',
    'direnv edit',
    'cd / && direnv allow',
    "sh -c 'direnv allow'",
    'direnv allow /nowhere',
    'direnv allow . .',
  ])
    test(`${line}: refused outside a worktree, one sentence, the real one is not started`, () => refused(run(line)));

  test('everything else goes to the real one unchanged, with its exit code', () => {
    expect(run('direnv exec . "a  b"')).toEqual({ out: 'real: 3 exec . a  b IFS=3\n', err: '', code: 7 });
    expect(run('direnv')).toEqual({ out: 'real: 0  IFS=3\n', err: '', code: 7 });
    expect(run('direnv deny').out).toBe('real: 1 deny IFS=3\n');
  });

  test('no real one: as a missing program ends', () => {
    for (const word of ['status', 'allow'])
      expect(run(`direnv ${word}`, root, { PATH: `${ours}:/nowhere` })).toEqual({
        out: '',
        err: 'direnv: command not found\n',
        code: 127,
      });
  });
});

describe('the one yes that passes: a worktree with the very file the person allowed in the main checkout', () => {
  test('passes from the folder, from below it, by its path from elsewhere and by the path of the file, with the exit code of the real one', () => {
    const { tree } = repository();
    mkdirSync(join(tree, 'src'));
    const passed = { out: `real: 2 allow ${tree} IFS=3\n`, err: '', code: 7 };
    expect(run('direnv allow', tree)).toEqual(passed);
    expect(run('direnv allow', join(tree, 'src'))).toEqual(passed);
    expect(run('direnv allow .', tree)).toEqual(passed);
    expect(run(`direnv allow '${tree.replaceAll("'", `'\\''`)}'`, '/')).toEqual(passed);
    expect(run('direnv allow trees/fix/.envrc', join(tree, '../..'))).toEqual(passed);
    expect(run('direnv allow .envrc', tree)).toEqual(passed);
    expect(run('direnv permit', tree).out).toBe(`real: 2 permit ${tree} IFS=3\n`);
    // a git of the command's own surroundings does not say which repository this is
    expect(run('direnv allow', tree, { GIT_DIR: '/nowhere', GIT_WORK_TREE: '/nowhere' })).toEqual(passed);
  });

  test('edit is refused there too', () => refused(run('direnv edit', repository().tree)));

  test('one letter other is refused, and the sentence says where the allowed one is', () => {
    const { main, tree } = repository();
    writeFileSync(join(tree, '.envrc'), 'PATH_add bim\n');
    // the row's own root has a blank and a quote in its name, so the place is said in fixed words
    refused(run('direnv allow', tree), '(its .envrc is not the one the person allowed in the main checkout)');
    expect(main).toContain(' ');
    const plain = realpathSync(mkdtempSync('/tmp/fy-direnv-'));
    try {
      const made = run(
        'mkdir main && cd main && git init -q . && echo a > .envrc && git add -A && git -c user.name=a -c user.email=a@example.test commit -q -m first && git worktree add -q ../tree && echo b > ../tree/.envrc',
        plain,
      );
      expect(made.code).toBe(0);
      refused(
        run('direnv allow', join(plain, 'tree')),
        `(its .envrc is not the one the person allowed in ${plain}/main)`,
      );
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  test('a main checkout that is not allowed, whose yes was taken back or changed since, or that is only on a list of trusted folders: refused', () => {
    const { main, tree } = repository();
    refused(run('direnv allow shop', tree));
    writeFileSync(join(root, 'yes', 'trusted'), '');
    refused(run('direnv allow shop', tree));
    rmSync(join(root, 'yes', 'trusted'));
    expect(run('direnv allow', tree).code).toBe(7);
    for (const folder of [main, tree]) writeFileSync(join(folder, '.envrc'), 'PATH_add other\n');
    refused(run('direnv allow', tree));
  });

  test('a file below the top is compared with the one at the same place', () => {
    const { main, tree } = repository();
    expect(run('"$REAL" yes "$PWD/shop"', main, { REAL: join(theirs, 'direnv') }).code).toBe(0);
    expect(run('direnv allow', join(tree, 'shop'))).toEqual({
      out: `real: 2 allow ${tree}/shop IFS=3\n`,
      err: '',
      code: 7,
    });
  });

  test('a clone, the main checkout itself, a worktree of a repository with no main checkout, and no git at all: refused', () => {
    const { main, tree } = repository();
    const at = join(main, '..');
    expect(
      run(
        'git clone -q lantern copy && git clone -q --bare lantern only.git && git -C only.git worktree add -q ../of-bare',
        at,
      ).code,
    ).toBe(0);
    refused(run('direnv allow', join(at, 'copy')));
    refused(run('direnv allow', main));
    refused(run('direnv allow', join(at, 'of-bare')));
    refused(run('direnv allow', tree, { PATH: `${ours}:${theirs}:${bare}` }));
  });
});
