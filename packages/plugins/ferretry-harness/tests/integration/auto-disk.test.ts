/** Auto on a real disk: links, a home of its own, real git repositories and their worktrees. Nothing is run but git, in folders of this test. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { type AutoLook, createAuto } from '../../agent/auto/index.ts';
import type { AutoMeta } from '../../contract/index.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'fyh-auto-')));
const home = join(root, 'home');
const work = join(home, 'work');
const git = (cwd: string, ...args: readonly string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], {
    encoding: 'utf8',
    env: { PATH: Bun.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const lookIn = (cwd: string): AutoLook =>
  createAuto({ cwd, vars: { HOME: home, FY_HOME: join(home, 'fy') }, scratch: [join(home, 'scratch')] });
const run = (command: string, cwd = work): Promise<AutoMeta['auto']> =>
  lookIn(cwd)({ name: 'bash', kind: 'execute', input: { command } });
const rule = async (command: string, cwd = work): Promise<string> => {
  const said = await run(command, cwd);
  return 'asks' in said ? said.asks : 'goes';
};

beforeAll(() => {
  for (const folder of [work, join(home, '.ssh'), join(home, 'fy'), join(home, 'other', 'src')])
    mkdirSync(folder, { recursive: true });
  writeFileSync(join(home, '.ssh', 'id_rsa'), 'made up');
  writeFileSync(join(home, 'other', 'a.txt'), 'x');
  git(home, 'init', '-q', '-b', 'main', work);
  mkdirSync(join(work, 'src'));
  writeFileSync(join(work, 'src', 'a.ts'), 'x');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'one');
  git(home, 'init', '-q', '--bare', join(home, 'remote.git'));
  git(work, 'remote', 'add', 'origin', join(home, 'remote.git'));
  git(work, 'branch', 'feat/there');
  git(work, 'tag', 'nightly');
  git(work, 'worktree', 'add', '-q', '-b', 'feat/second', join(home, 'second'));
  git(home, 'init', '-q', join(home, 'stranger'));
  symlinkSync(join(home, 'other'), join(work, 'link'));
  symlinkSync(join(home, 'other', 'not-yet'), join(work, 'dangling'));
  symlinkSync(join(home, '.ssh', 'id_rsa'), join(work, 'notes.txt'));
  symlinkSync(join(work, 'circle'), join(work, 'circle'));
  symlinkSync(work, join(home, 'by-another-name'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('links', () => {
  it('follows a link to a key, whatever it is called', async () => {
    should(await rule('cat notes.txt')).equal('keys');
    should(await rule('cat < notes.txt')).equal('keys');
    should(await lookIn(work)({ name: 'read', kind: 'read', input: { filePath: join(work, 'notes.txt') } })).eql({
      asks: 'keys',
    });
    should(await rule('cat src/a.ts')).equal('goes');
  });

  it('writes and removes behind a link where the link leads', async () => {
    symlinkSync(join(home, '.ssh'), join(work, 'keys'));
    should(await rule('echo x > keys/config')).equal('runs-later');
    should(await rule('rm keys/config')).equal('delete-outside');
    should(await rule('cd keys && rm config')).equal('delete-outside');
    // The link itself is only a name in the folder.
    should(await rule('rm keys')).equal('goes');
    should(await rule('ln -s src keys')).equal('runs-later');
    should(await rule('ln -s src new-name')).equal('goes');
  });

  it('takes `..` behind a link from where the link leads', async () => {
    symlinkSync(join(home, 'fy'), join(work, 'deep'));
    should(await rule('echo x > src/../b.txt')).equal('goes');
    should(await rule('echo x > deep/../.bashrc')).equal('runs-later');
    should(await rule('echo x > dangling')).equal('write-outside');
    should(await rule('echo x > link/a.txt')).equal('write-outside');
    should(await rule('rm link/a.txt')).equal('delete-outside');
    should(await rule('rm -rf link/dist')).equal('delete-outside');
    should(await rule('ln -s ../src/a.ts link')).equal('write-outside');
    should(await rule('bash link/a.sh')).equal('unknown');
  });

  it('asks when nobody can say where a path leads', async () => {
    should(await rule('echo x > circle/a')).equal('unread');
    should(await rule('echo x > */../a')).equal('unread');
    should(await rule('echo x > link/*')).equal('write-outside');
    should(await rule('cat circle')).equal('goes');
  });

  it('knows its folder by both names', async () => {
    const named = join(home, 'by-another-name');
    should(await rule(`echo x > ${work}/a.txt`, named)).equal('goes');
    should(await rule(`echo x > ${named}/a.txt; rm a.txt`, named)).equal('goes');
    should(await rule('echo x > .git/hooks/x', named)).equal('runs-later');
  });
});

describe('a push', () => {
  it('goes when it only adds to a branch nobody lives from, at a remote the project has', async () => {
    should(await rule('git push origin HEAD:refs/heads/feat/x')).equal('goes');
    should(await rule('git push -u origin feat/there')).equal('goes');
    should(await rule('git push', join(home, 'second'))).equal('goes');
    should(await rule('git -C ../second push origin')).equal('goes');
  });

  it('asks for the main branch by its place, for a tag, for a remote nobody knows and outside a repository', async () => {
    should(await rule('git push')).equal('publish');
    should(await rule('git push origin nightly')).equal('publish');
    should(await rule('git push elsewhere HEAD:feat/x')).equal('publish');
    should(await rule('git push origin HEAD:feat/x', join(home, 'other'))).equal('publish');
    git(work, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
    should(await rule('git push origin HEAD:develop')).equal('publish');
  });

  it('asks when a setting of the project sends more than the words say', async () => {
    const second = join(home, 'second');
    for (const [name, value] of [
      ['push.default', 'matching'],
      ['push.followTags', 'true'],
      ['remote.origin.push', '+refs/heads/*:refs/heads/*'],
      ['branch.feat/second.merge', 'refs/heads/main'],
    ] as const) {
      git(work, 'config', name, value);
      should(await rule('git push', second)).equal('publish');
      git(work, 'config', '--unset', name);
    }
    should(await rule('git push', second)).equal('goes');
  });
});

describe('another worktree of the same repository', () => {
  const edit = (filePath: string, cwd: string): Promise<AutoMeta['auto']> =>
    lookIn(cwd)({ name: 'edit', kind: 'edit', input: { filePath } });

  it('is named beside the answer when the ferret’s folder holds it', async () => {
    git(work, 'worktree', 'add', '-q', '-b', 'feat/inner', join(work, 'inner'));
    should(await edit(join(work, 'inner', 'a.ts'), work)).eql({ goes: true, folders: [join(work, 'inner')] });
    should(await edit(join(work, 'src', 'a.ts'), work)).eql({ goes: true, folders: [] });
  });

  it('counts as the ferret’s own when both sides say so, from either side', async () => {
    const second = join(home, 'second');
    should(await edit(join(second, 'a.ts'), work)).eql({ goes: true, folders: [second] });
    should(await edit(join(work, 'a.ts'), second)).eql({ goes: true, folders: [work] });
    should(await run('cd ../second && rm -rf dist && echo x > a.ts', join(work))).eql({
      goes: true,
      folders: [second],
    });
    should(await run('./../second/x.sh; touch inner/a ../second/b')).eql({
      goes: true,
      folders: [second, join(work, 'inner')],
    });
    should(await rule('rm -rf ../second')).equal('delete-many');
    should(await rule('echo x > ../second/.git')).equal('runs-later');
  });

  it('asks for another repository, and for one that only says it belongs here', async () => {
    should(await rule('echo x > ../stranger/a')).equal('write-outside');
    should(await rule('echo x > a', join(home, 'other'))).equal('goes');
    should(await rule('echo x > ../second/a', join(home, 'other'))).equal('write-outside');
    // A folder whose `.git` points here, which the repository does not list.
    const liar = join(home, 'liar');
    mkdirSync(liar);
    writeFileSync(join(liar, '.git'), `gitdir: ${join(work, '.git', 'worktrees', 'second')}\n`);
    should(await rule('echo x > ../liar/a')).equal('write-outside');
    writeFileSync(join(liar, '.git'), 'nothing\n');
    should(await rule('echo x > ../liar/a')).equal('write-outside');
  });
});
