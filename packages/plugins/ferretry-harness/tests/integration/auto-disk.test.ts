/** Auto on a real disk: links, a home of its own, real git repositories and their worktrees. Nothing is run but git, in folders of this test. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { type AutoLook, createAuto } from '../../agent/auto/index.ts';
import type { ScratchNow } from '../../agent/core/own-scratch.ts';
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
    // The link itself is only a name in the folder, but with a slash behind it that folder is meant.
    should(await rule('rm keys')).equal('goes');
    should(await rule('find keys/ -delete')).equal('delete-outside');
    should(await rule('ln -s src keys')).equal('runs-later');
    should(await rule('ln -s src new-name')).equal('goes');
  });

  it('follows a link that a pattern leads through', async () => {
    for (const command of [
      'rm */a.txt',
      'rm -rf */a.txt',
      'rm -rf l*/*',
      'rm li[mn]k/a.txt',
      'rm -rf l*/',
      "find l* -name 'a.txt' -delete",
    ])
      should(await rule(command)).equal('delete-outside');
    should(await rule('mv l*/a.txt .')).equal('write-outside');
    for (const command of [
      'echo x > l*/a.txt',
      'cp src/a.ts l*/',
      'sed -i s/x/y/ l*/a.txt',
      'chmod 777 l*/*',
      'chmod 777 **/li*',
    ])
      should(await rule(command)).equal('write-outside');
    for (const command of ['cat no*.txt', 'cat **/no*.txt', 'cat no[[:lower:]]es.txt'])
      should(await rule(command)).equal('keys');
    for (const command of [
      'cat src/**/*.ts',
      'grep -rn foo src/**/*.ts',
      'ls **/*',
      'bun test src/**/*.test.ts',
      'prettier --write "src/**/*.ts"',
      'sed -i s/x/y/ src/*.ts',
      'rm -rf dist/*',
      'rm -f *.log',
      'cp src/*.ts dist/',
      'tar cf dist/s.tar src/*',
    ])
      should(await rule(command)).equal('goes');
    should(await rule('cat */a.txt sr*/a.ts')).equal('goes');
    should(await rule('rm sr*/a.ts')).equal('goes');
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
    should(await rule('bash link/a.sh')).equal('goes');
  });

  it('asks when nobody can say where a path leads', async () => {
    should(await rule('echo x > circle/a')).equal('unread');
    should(await rule('echo x > */../a')).equal('unread');
    should(await rule('echo x > link/*')).equal('write-outside');
    should(await rule('cat circle')).equal('goes');
  });

  it('looks at what a command moves where it stands, and at what it brings by what was there', async () => {
    should(await rule('mv link b && echo x > b/a.txt')).equal('steps');
    should(await rule('mv link b && find b/ -delete')).equal('steps');
    should(await rule('mv src b && echo x > b/a.ts')).equal('goes');
    should(await rule('mv link/x b && echo x > b/a.ts')).equal('write-outside');
    should(await rule('cp -a circle/x b && cat b/a.ts')).equal('steps');
    should(await rule('git pull && cat src/a.ts && rm -rf dist && bun test')).equal('goes');
    should(await rule('git pull && cat src/new.ts')).equal('steps');
    should(await rule('git clone ../remote.git k && cd k && cat README.md')).equal('steps');
    mkdirSync(join(work, 'k'));
    writeFileSync(join(work, 'k', 'README.md'), 'x');
    should(await rule('cd k && cat README.md')).equal('goes');
    should(await rule('git clone ../remote.git m && cd m && git push -f')).equal('publish');
    should(await rule('git pull && cat notes.txt')).equal('keys');
  });

  it('keeps the ferret’s folder what it was at the start, whatever stands by its name later', async () => {
    const first = join(home, 'first');
    mkdirSync(first);
    const look = lookIn(first);
    const says = async (command: string): Promise<AutoMeta['auto']> =>
      await look({ name: 'bash', kind: 'execute', input: { command } });
    should(await says(`mv ${first} ${join(home, 'scratch', 'x')}`)).eql({ asks: 'delete-many' });
    should(await says(`ln -s ../other ${first}`)).eql({ goes: true, folders: [] });
    // A person let it go, or a script did it.
    rmSync(first, { recursive: true });
    should(await says(`ln -s ${home} ${first}`)).eql({ asks: 'delete-many' });
    symlinkSync(join(home, 'other'), first);
    should(await says(`echo x > ${home}/other/a.txt`)).eql({ asks: 'write-outside' });
    should(await says('echo x > a.txt')).eql({ asks: 'write-outside' });
    should(await says('rm -rf src')).eql({ asks: 'delete-outside' });
  });

  it('knows its folder by both names', async () => {
    const named = join(home, 'by-another-name');
    should(await rule(`echo x > ${work}/a.txt`, named)).equal('goes');
    should(await rule(`echo x > ${named}/a.txt; rm a.txt`, named)).equal('goes');
    should(await rule('echo x > .git/hooks/x', named)).equal('goes');
  });
});

describe('the folder for things thrown away', () => {
  const scratch = join(home, 'scratch');
  const session = (): ((command: string) => Promise<string>) => {
    const look = lookIn(work);
    return async command => {
      const said = await look({ name: 'bash', kind: 'execute', input: { command } });
      if ('goes' in said) execFileSync('bash', ['-c', command], { cwd: work, stdio: 'ignore' });
      return 'asks' in said ? said.asks : 'goes';
    };
  };
  const others = (...names: readonly string[]): void => {
    mkdirSync(scratch, { recursive: true });
    for (const name of names) writeFileSync(join(scratch, name), 'x');
  };

  it('lets go what this ferret made there, in this command or an earlier one, and asks for what it did not', async () => {
    others('theirs.log');
    const bash = session();
    should(await bash(`echo a > ${scratch}/mine.log; mkdir -p ${scratch}/box/deep; touch ${scratch}/theirs.log`)).equal(
      'goes',
    );
    should(await bash(`cat ${scratch}/theirs.log; cp ${scratch}/theirs.log ${scratch}/copy.log`)).equal('goes');
    should(await bash(`rm ${scratch}/theirs.log`)).equal('delete-outside');
    should(await bash(`rm ${scratch}/mine.log && rm -rf ${scratch}/box`)).equal('goes');
    should(await bash(`T=${scratch}/t; echo a > $T; rm $T`)).equal('goes');
    // Its own was removed: the next of that name is somebody else's.
    others('mine.log');
    should(await bash(`rm ${scratch}/mine.log`)).equal('delete-outside');
    // Another ferret, or this one after a restart, did not make it.
    should(await bash(`echo a > ${scratch}/kept.log`)).equal('goes');
    should(await session()(`rm ${scratch}/kept.log`)).equal('delete-outside');
  });

  it('does not take for its own what it only moved, and forgets the name it moved away', async () => {
    others('left.log');
    const bash = session();
    should(await bash(`mv ${scratch}/left.log ${scratch}/moved.log`)).equal('goes');
    should(await bash(`rm ${scratch}/moved.log`)).equal('delete-outside');
    should(await bash(`echo a > ${scratch}/one.log`)).equal('goes');
    should(await bash(`mv ${scratch}/one.log ${scratch}/two.log && rm ${scratch}/two.log`)).equal('goes');
    should(await bash(`echo a > ${scratch}/three.log && mv ${scratch}/three.log ${scratch}/four.log`)).equal('goes');
    should(await bash(`rm ${scratch}/four.log`)).equal('goes');
    others('one.log');
    should(await bash(`rm ${scratch}/one.log`)).equal('delete-outside');
  });

  it('asks for a folder of its own when something of another was moved into it, until that is out again', async () => {
    others('guest.log', 'g1.log', 'g2.log');
    const bash = session();
    should(await bash(`mkdir ${scratch}/tidy && echo a > ${scratch}/tidy/own.log`)).equal('goes');
    should(await bash(`mv ${scratch}/guest.log ${scratch}/tidy/`)).equal('goes');
    should(await bash(`rm -rf ${scratch}/tidy`)).equal('delete-outside');
    should(await bash(`rm ${scratch}/tidy/guest.log`)).equal('delete-outside');
    should(await bash(`rm ${scratch}/tidy/own.log`)).equal('goes');
    should(await bash(`mv ${scratch}/tidy/guest.log ${scratch}/guest.log`)).equal('goes');
    should(await bash(`rm -rf ${scratch}/tidy`)).equal('goes');
    should(await bash(`mkdir ${scratch}/box && mv ${scratch}/g1.log ${scratch}/box && rm -rf ${scratch}/box`)).equal(
      'delete-outside',
    );
    should(await bash(`mkdir ${scratch}/all`)).equal('goes');
    should(await bash(`mv ${scratch}/g*.log ${scratch}/all`)).equal('goes');
    should(await bash(`rm ${scratch}/all/g2.log`)).equal('delete-outside');
    should(await bash(`echo a > ${scratch}/all/mine.log && rm ${scratch}/all/mine.log`)).equal('goes');
    should(await bash(`rm -rf ${scratch}/all/*`)).equal('delete-outside');
    should(await bash(`echo a > ${scratch}/all/own.txt && rm ${scratch}/all/*.txt`)).equal('goes');
  });

  it('asks for the repository that a pattern moved into a folder of its own', async () => {
    for (const [name, into, asks] of [
      ['there', 'mine', 'lose-work'],
      ['shared', join(home, 'scratch', 'moved'), 'delete-outside'],
    ] as const) {
      const place = join(home, `repository-${name}`);
      git(home, 'init', '-q', '-b', 'main', place);
      writeFileSync(join(place, 'a.ts'), 'x');
      git(place, 'add', '-A');
      git(place, 'commit', '-q', '-m', 'one');
      const look = lookIn(place);
      const bash = async (command: string): Promise<string> => {
        const said = await look({ name: 'bash', kind: 'execute', input: { command } });
        if ('goes' in said) execFileSync('bash', ['-c', command], { cwd: place, stdio: 'ignore' });
        return 'asks' in said ? said.asks : 'goes';
      };
      should(await bash(`mkdir ${into} && mv .g* ${into}/ && rm -rf ${into}`)).equal(asks);
      should(await bash(`mkdir ${into} && mv .g* ${into}/`)).equal('goes');
      should(await bash(`rm -rf ${into}`)).equal(asks);
    }
  });

  it('asks for work git has not kept that was moved into a folder of its own, and not for what git has', async () => {
    const place = join(home, 'tidying');
    git(home, 'init', '-q', '-b', 'main', place);
    for (const name of ['a.ts', 'b.ts', 'c.ts']) writeFileSync(join(place, name), 'x');
    git(place, 'add', '-A');
    git(place, 'commit', '-q', '-m', 'one');
    writeFileSync(join(place, 'b.ts'), 'changed');
    writeFileSync(join(place, 'notes.md'), 'x');
    const look = lookIn(place);
    const bash = async (command: string): Promise<string> => {
      const said = await look({ name: 'bash', kind: 'execute', input: { command } });
      if ('goes' in said) execFileSync('bash', ['-c', command], { cwd: place, stdio: 'ignore' });
      return 'asks' in said ? said.asks : 'goes';
    };
    // Written to by a pattern is not made.
    for (const writes of [
      'sed -i s/x/x/ *.md',
      'touch *.md',
      'chmod 644 *.md',
      'cp a.ts [mn]*.md',
      'mkdir -p sr[c]/*',
    ]) {
      should(await bash(writes)).equal('goes');
      should(await bash('rm *.md')).equal('lose-work');
    }
    should(await bash('touch *.md && rm *.md')).equal('lose-work');
    should(await bash('shopt -s extglob\nrm -rf !(a.ts)')).equal('delete-many');
    should(await bash('shopt -s extglob\nrm -rf +(notes).md')).equal('lose-work');
    // A name that was made with a sign in it says nothing of what the sign finds later.
    should(await bash('touch *.zz')).equal('goes');
    writeFileSync(join(place, 'n.zz'), 'x');
    should(await bash('rm *.zz')).equal('lose-work');
    should(await bash('mkdir q && mv *.zz q/')).equal('goes');
    should(await bash('rm -rf q')).equal('lose-work');
    // What a pattern finds is judged by its name: the repository, a key, a database; at any depth, and by the last letter.
    mkdirSync(join(place, 'src', 'deep'), { recursive: true });
    for (const name of ['src/deep/in.log', 'src/data.db', '.env', 'data.db']) writeFileSync(join(place, name), 'x');
    for (const asks of [
      'rm -rf .g*',
      'rm -rf .gi[t]',
      'rm -rf **/.g*',
      "find . -name '.g*' -exec rm -rf {} +",
      ': > .en*',
      ': > **/da*.db',
      'cp a.ts .e*',
      'cp a.ts da*.db',
      'rm **/*.log',
      'rm -rf **/deep',
      'rm -rf sr[c]/dee?',
      'rm -rf src/*p',
      "find . -name '*.log' -delete",
    ])
      should(await bash(asks)).equal('lose-work');
    should(await bash('cat .e*')).equal('keys');
    should(await bash("find . -name '*.none' -delete")).equal('goes');
    should(await bash('mkdir m1 && touch m1/a && rm m1/*')).equal('goes');
    should(await bash("echo x > '[id].tsx'")).equal('goes');
    // Another session of the ferret writes over it, as over any file; not over a database of such a name.
    writeFileSync(join(place, '[id].db'), 'x');
    should(await lookIn(place)({ name: 'write', kind: 'edit', input: { filePath: join(place, '[id].tsx') } })).match({
      goes: true,
    });
    should(await lookIn(place)({ name: 'write', kind: 'edit', input: { filePath: join(place, '[id].db') } })).eql({
      asks: 'lose-work',
    });
    rmSync(join(place, '[id].db'));
    should(await bash("rm '[id].tsx'")).equal('goes');
    // One file is asked about like many.
    for (const one of ['rm notes.md', 'unlink notes.md', 'rm b.ts', 'git rm -f b.ts', "find . -name 'notes*' -delete"])
      should(await bash(one)).equal('lose-work');
    should(await bash('rm c.ts && git checkout -- c.ts')).equal('goes');
    should(await bash('mkdir dist && echo x > dist/c.js')).equal('goes');
    should(await lookIn(place)({ name: 'bash', kind: 'execute', input: { command: 'rm dist/c.js' } })).match({
      goes: true,
    });
    should(await bash('echo x > mine.md')).equal('goes');
    should(await bash('rm mine.md')).equal('goes');
    should(await bash('mkdir keep && mv notes.md keep/ && rm -rf keep')).equal('lose-work');
    should(await bash('mkdir keep && mv notes.md keep/ && rm -rf keep/*')).equal('lose-work');
    should(await bash('mkdir keep && mv notes.md keep/ && rm -rf keep/**/*.md')).equal('lose-work');
    writeFileSync(join(place, '[id].ts'), 'x');
    should(await bash('mkdir old')).equal('goes');
    should(await bash("mv '[id].ts' old/")).equal('goes');
    for (const command of ['rm -rf old', "rm 'old/[id].ts'", 'rm old/*'])
      should(await bash(command)).equal('lose-work');
    should(await bash('mkdir d')).equal('goes');
    should(await bash('echo x > own.txt && mv own.txt d && mv a.ts d/')).equal('goes');
    should(await bash('rm -rf d')).equal('goes');
    writeFileSync(join(place, 'c.ts'), 'changed');
    should(await bash('mkdir f && git mv c.ts f/')).equal('goes');
    should(await bash('rm -rf f')).equal('lose-work');
    should(await bash('mkdir e')).equal('goes');
    should(await bash('mv b.ts e/b.ts')).equal('goes');
    should(await bash('rm -rf e')).equal('lose-work');
    should(await bash('rm -rf e/*')).equal('lose-work');
    should(await bash('rm -rf e/?.ts')).equal('lose-work');
    should(await bash('echo x > e/own.txt && rm e/*.txt')).equal('goes');
  });

  it('takes a name with brackets for the very name too, and asks for a pattern it cannot read', async () => {
    others('report[1].pdf', 'run-1.log', 'run-2.log');
    mkdirSync(join(scratch, 'x[old]'));
    for (const command of [
      `rm '${scratch}/report[1].pdf'`,
      `rm ${scratch}/report\\[1\\].pdf`,
      `rm -rf "${scratch}/x[old]"`,
      `rm ${scratch}/run-[[:digit:]]*.log`,
      `rm ${scratch}/run-[!3].log`,
    ])
      should(await session()(command)).equal('delete-outside');
    const bash = session();
    should(await bash(`mkdir ${scratch}/mine1 ${scratch}/mine2`)).equal('goes');
    should(await bash(`mv ${scratch}/run-[[:digit:]]*.log ${scratch}/mine1/`)).equal('unread');
    should(await bash(`mv ${scratch}/run-?.log ${scratch}/mi*1/`)).equal('goes');
    should(await bash(`mv '${scratch}/report[1].pdf' ${scratch}/mine2/`)).equal('goes');
    should(await bash(`rm -rf ${scratch}/mine1`)).equal('delete-outside');
    should(await bash(`rm -rf ${scratch}/mine2`)).equal('delete-outside');
    should(await bash(`echo a > '${scratch}/own[1].txt'`)).equal('goes');
    should(await bash(`rm '${scratch}/own[1].txt'`)).equal('goes');
  });

  it('makes nothing by writing to a pattern, and knows its own folder behind one', async () => {
    others('shared-1.log');
    const bash = session();
    should(await bash(`touch ${scratch}/shared-*.log`)).equal('goes');
    should(await bash(`rm ${scratch}/shared-*.log`)).equal('delete-outside');
    should(await bash(`mkdir -p ${scratch}/ownbox/deep && touch ${scratch}/ownbox/deep/a.log`)).equal('goes');
    should(await bash(`rm -rf ${scratch}/ownbox/**/*.log`)).equal('goes');
    should(await bash(`rm -rf ${scratch}/ownbox/*`)).equal('goes');
  });

  it('forgets what a pattern took away, and knows what is made again', async () => {
    const bash = session();
    for (const away of [`rm ${scratch}/gone*`, `mv ${scratch}/gone*.log ${scratch}/moved-on.log`]) {
      should(await bash(`echo a > ${scratch}/gone1.log`)).equal('goes');
      should(await bash(away)).equal('goes');
      others('gone1.log');
      should(await bash(`rm ${scratch}/gone1.log`)).equal('delete-outside');
      rmSync(join(scratch, 'gone1.log'));
    }
    for (let time = 0; time < 3; time += 1)
      should(await bash(`rm -rf ${scratch}/again && mkdir ${scratch}/again && touch ${scratch}/again/a`)).equal('goes');
    should(await bash(`rm -rf ${scratch}/again; mkdir ${scratch}/again; rm -rf ${scratch}/again`)).equal('goes');
    mkdirSync(join(scratch, 'again'));
    should(await bash(`rm -rf ${scratch}/again`)).equal('delete-outside');
  });

  it('forgets what was moved in only when the disk says it is gone, for a move may fail', async () => {
    others('fails.log', 'stays.log');
    const bash = session();
    should(await bash(`mkdir ${scratch}/kept ${scratch}/full && echo a > ${scratch}/full/stays.log`)).equal('goes');
    should(await bash(`mv ${scratch}/fails.log ${scratch}/stays.log ${scratch}/kept/`)).equal('goes');
    for (const fails of [
      `mv ${scratch}/kept/fails.log ${scratch}/missing/`,
      `mv -n ${scratch}/kept/stays.log ${scratch}/full/`,
      `test -f ${scratch}/never && mv ${scratch}/kept/fails.log ${scratch}/fails.log`,
    ]) {
      should(await bash(`${fails} || true`)).equal('goes');
      should(await bash(`rm -rf ${scratch}/kept`)).equal('delete-outside');
    }
    should(await bash(`mv ${scratch}/kept/*.log ${scratch}/`)).equal('goes');
    should(await bash(`rm -rf ${scratch}/kept`)).equal('goes');
  });

  it('lets go what is not there, and a pattern only when all it stands for is its own', async () => {
    others('b-theirs');
    const bash = session();
    should(await bash(`rm -rf ${scratch}/never-there ${scratch}/none-*`)).equal('goes');
    should(await bash(`echo a > ${scratch}/a-1; echo a > ${scratch}/a-2; echo a > ${scratch}/b-1`)).equal('goes');
    should(await bash(`rm ${scratch}/a-*`)).equal('goes');
    should(await bash(`rm ${scratch}/b-*`)).equal('delete-outside');
    should(await bash(`rm -rf ${scratch}/**/b-1`)).equal('delete-outside');
  });

  it('asks for a name only the shell knows, unless this command made just that one', async () => {
    const bash = session();
    should(await bash(`echo a > ${scratch}/run-$WHO; rm ${scratch}/run-$WHO`)).equal('goes');
    should(await bash(`rm -rf ${scratch}/run-$WHO`)).equal('delete-outside');
    should(await bash(`echo a > ${scratch}/$WHO; rm -f ${scratch}/$WHO`)).equal('delete-outside');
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

describe('a push after the branch was changed', () => {
  it('means the new branch, and asks when its name or the place it follows cannot be told', async () => {
    const second = join(home, 'second');
    should(await rule('git checkout main && git push', second)).equal('publish');
    should(await rule('git switch -c feat/new && git push -u origin')).equal('goes');
    should(await rule('git checkout - && git push', second)).equal('publish');
    git(work, 'config', 'push.default', 'upstream');
    should(await rule('git switch -c feat/new origin/main && git push')).equal('publish');
    git(work, 'config', '--unset', 'push.default');
  });
});

describe('work that git has not kept', () => {
  const place = join(home, 'keeper');
  const write = (path: string, text = 'x'): void => {
    mkdirSync(join(place, path, '..'), { recursive: true });
    writeFileSync(join(place, path), text);
  };
  const says = (command: string): Promise<string> => rule(command, place);
  beforeAll(() => {
    git(home, 'init', '-q', '-b', 'main', place);
    write('.gitignore', 'dist\nlocal\n.env\n*.db\n.trees\n*.log\n');
    write('src/a.ts');
    write('lib/a.ts');
    write('docs/a.md');
    git(place, 'add', '-A');
    git(place, 'commit', '-q', '-m', 'one');
  });

  it('is taken back without a question while nothing would be lost, and asks when something would', async () => {
    for (const command of ['git reset --hard', 'git checkout .', 'git restore .', 'git checkout -f main'])
      should(await says(command)).equal('goes');
    write('docs/a.md', 'changed');
    for (const command of ['git reset --hard', 'git checkout .', 'git restore .', 'git checkout -f main'])
      should(await says(command)).equal('lose-work');
    // One file or one folder by its name is the ferret's own work.
    should(await says('git checkout -- docs')).equal('goes');
    should(await says('rm -rf docs')).equal('lose-work');
    should(await says('rm -rf src lib')).equal('goes');
    git(place, 'checkout', '-q', '--', 'docs');
    should(await says('rm -rf docs')).equal('goes');
  });

  it('counts new files, but not those this ferret made or a build makes', async () => {
    write('src/new.ts');
    should(await says('rm -rf src')).equal('lose-work');
    should(await says('rm -rf src/*')).equal('lose-work');
    for (const command of [
      'git clean -fd',
      'git clean -fdx -e node_modules',
      'git clean -fd dist src',
      'git ls-files -o --exclude-standard | xargs rm -f',
      "find src -type f -not -name '*.md' -delete",
    ])
      should(await says(command)).equal('lose-work');
    const look = lookIn(place);
    const bash = async (command: string): Promise<AutoMeta['auto']> => {
      const said = await look({ name: 'bash', kind: 'execute', input: { command } });
      execFileSync('bash', ['-c', command], { cwd: place, stdio: 'ignore' });
      return said;
    };
    should(await bash('mkdir -p mine/deep; echo a > mine/deep/a.txt')).match({ goes: true });
    should(await bash('rm -rf mine')).match({ goes: true });
    should(await bash('mkdir box && touch box/a && rm -rf box')).match({ goes: true });
    rmSync(join(place, 'src/new.ts'));
    write('dist/deep/a.js');
    write('lib/dist/a.js');
    write('lib/a.log');
    for (const command of ['rm -rf dist', 'rm -rf lib', 'rm -rf never-there', 'git clean -fdx'])
      should(await says(command)).equal('goes');
  });

  it('counts an ignored key and an ignored database, and never looks into what a build made', async () => {
    write('local/deep/notes.txt');
    should(await says('rm -rf local')).equal('goes');
    write('local/deep/app.db');
    should(await says('rm -rf local')).equal('lose-work');
    should(await says('rm -rf local/deep')).equal('lose-work');
    should(await says('rm local/deep/app.db')).equal('lose-work');
    write('lib/.env');
    should(await says('rm -rf lib')).equal('lose-work');
    should(await says('rm lib/.env')).equal('lose-work');
    // Written over is as gone as removed; what adds to it, and one that is not there yet, goes.
    write('lib/.env.example');
    for (const over of [
      'cp lib/.env.example lib/.env',
      'cp ../other/.env lib',
      ': > lib/.env',
      'echo A=1 >| lib/.env',
      'truncate -s 0 lib/.env',
      'echo A=1 | tee lib/.env',
      'dd if=/dev/zero of=lib/.env count=1',
    ])
      should(await says(over)).equal('lose-work');
    for (const fine of ['echo A=1 >> lib/.env', 'echo A=1 | tee -a lib/.env', 'cp lib/.env.example lib/.env.test'])
      should(await says(fine)).equal('goes');
    should(await says('rm -f lib/never.db')).equal('goes');
    should(await says('rm -f lib/.env.example lib/never.db')).equal('lose-work');
    write('dist/.env');
    should(await says('rm -rf dist')).equal('goes');
    should(await says('find . -name dist -type d -prune -exec rm -rf {} +')).equal('goes');
    should(await says("find . -name '*.db' -delete")).equal('lose-work');
  });

  it('counts a changed file git knows, also in a folder by the name of a built one', async () => {
    write('result/a.txt');
    should(await says('rm -rf result')).equal('goes');
    git(place, 'add', '-f', 'result/a.txt');
    git(place, 'commit', '-q', '-m', 'result');
    should(await says('rm -rf result')).equal('goes');
    write('result/a.txt', 'changed');
    for (const command of [
      'rm -rf result',
      'find . -name result -prune -exec rm -rf {} +',
      'rsync -a --delete src/ result',
    ])
      should(await says(command)).equal('lose-work');
    rmSync(join(place, 'result', 'a.txt'));
    should(await says('rm -rf result')).equal('goes');
    git(place, 'checkout', '-q', '--', 'result');
  });

  it('counts the commits and the stash of a repository of its own that would go with it', async () => {
    const inner = join(place, 'local', 'inner');
    git(home, 'clone', '-q', place, inner);
    should(await says('rm -rf local/inner')).equal('goes');
    writeFileSync(join(inner, 'src', 'a.ts'), 'changed');
    git(inner, 'stash');
    should(await says('rm -rf local/inner')).equal('lose-work');
    git(inner, 'stash', 'drop');
    writeFileSync(join(inner, 'src', 'a.ts'), 'changed');
    git(inner, 'commit', '-q', '-a', '-m', 'two');
    should(await says('rm -rf local/inner')).equal('lose-work');
    should(await rule('git clean -fd', inner)).equal('goes');
    rmSync(inner, { recursive: true });
  });

  it('counts the worktrees in a folder, and names those that would go with it', async () => {
    const tree = join(place, '.trees', 'one');
    git(place, 'worktree', 'add', '-q', '-b', 'one', tree);
    should(await run('rm -rf .trees', place)).eql({ goes: true, folders: [tree] });
    should(await run('rm -rf .trees/one', place)).eql({ goes: true, folders: [tree] });
    should(await run('git worktree remove .trees/one', place)).eql({ goes: true, folders: [tree] });
    writeFileSync(join(tree, 'b.ts'), 'x');
    should(await says('rm -rf .trees')).equal('lose-work');
    should(await says('rm -rf .trees/one')).equal('lose-work');
  });

  it('asks outside a repository, and when there is too much to look through', async () => {
    const bare = join(home, 'no-repository');
    mkdirSync(join(bare, 'a'), { recursive: true });
    should(await rule('rm -rf a', bare)).equal('lose-work');
    should(await rule('rm -rf node_modules', bare)).equal('goes');
    should(await rule('git reset --hard', bare)).equal('lose-work');
    for (let at = 0; at < 5_001; at += 1) write(`local/many/${at}`);
    rmSync(join(place, 'local/deep'), { recursive: true });
    should(await says('rm -rf local')).equal('lose-work');
  });

  it('asks when the folder it changes to is not there', async () => {
    should(await says('cd nowhere; rm -rf src')).equal('unread');
    should(await says('mkdir -p there; cd there; rm -rf src')).equal('goes');
    should(await says('rm -rf "$PWD"/{lib,src}')).equal('lose-work');
    should(await says("rm -rf '{lib,src}' \"$PWD\"/'{lib,src}'")).equal('goes');
    should(await says('ls -A | xargs rm -rf')).equal('delete-many');
    should(await says('git ls-files -zo | xargs -0 rm')).equal('lose-work');
    should(await says('cd lib; rm a.ts')).equal('goes');
  });
});

describe('a file loaded from the web', () => {
  it('is known by a pattern, and by the name of its copy', async () => {
    const look = lookIn(work);
    const says = async (command: string): Promise<unknown> =>
      await look({ name: 'bash', kind: 'execute', input: { command } });
    should(
      await says('curl -s https://a.example/x -o web.sh && cp web.sh copy.sh && mkdir -p bin && mv web.sh bin/'),
    ).match({
      goes: true,
    });
    for (const command of [
      'bash we*.sh',
      './w[e]b.sh',
      'bash copy.sh',
      'bash bin/web.sh',
      'bash b*/web.sh',
      'bash < copy.sh',
      'sh -s < we*.sh',
    ])
      should(await says(command)).eql({ asks: 'loaded' });
    // Given to a program as what it reads, it is only read.
    for (const command of ['bash src/a*.sh', 'python3 count.py < copy.sh', 'wc -l < copy.sh'])
      should(await says(command)).match({ goes: true });
  });

  it('lets go of the oldest when it can keep no more, never of the newest', async () => {
    const look = createAuto({ cwd: work, vars: { HOME: home }, remembers: 2 });
    const says = async (command: string): Promise<unknown> =>
      await look({ name: 'bash', kind: 'execute', input: { command } });
    for (const name of ['one', 'two', 'three']) await says(`curl -o ${name}.sh https://a.example/${name}`);
    should(await says('bash three.sh')).eql({ asks: 'loaded' });
    should(await says('bash two.sh')).eql({ asks: 'loaded' });
    should(await says('bash one.sh')).match({ goes: true });
  });

  it('is known as such in the next command too', async () => {
    const look = lookIn(work);
    const says = async (command: string): Promise<unknown> =>
      await look({ name: 'bash', kind: 'execute', input: { command } });
    should(await says('curl -s https://a.example/x -o tool.sh')).match({ goes: true });
    should(await says('chmod +x tool.sh && ./tool.sh')).eql({ asks: 'loaded' });
    should(await says('bash src/a.sh')).match({ goes: true });
  });
});

describe('the ferret’s own folder for things thrown away', () => {
  it('may lose anything without a question, also what this look did not see being made; a link out of it leads out', async () => {
    const mine = join(home, 'fy', 'agent-homes', 'ferretry-strict', 'f1', 'tmp');
    mkdirSync(join(mine, 'before'), { recursive: true });
    const short = join(home, 'scratch', 'fy-short');
    symlinkSync(mine, short);
    let now: ScratchNow = { mine, told: short };
    const look = createAuto({
      cwd: work,
      vars: { HOME: home, FY_HOME: join(home, 'fy'), TMPDIR: mine },
      own: async () => now,
      scratch: [join(home, 'scratch')],
    });
    const says = async (command: string): Promise<unknown> =>
      await look({ name: 'bash', kind: 'execute', input: { command } });
    should(await says('ls')).eql({ goes: true, folders: [] });
    mkdirSync(join(mine, 'left', 'deep'), { recursive: true });
    writeFileSync(join(mine, 'left', 'deep', 'a'), 'x');
    symlinkSync(join(home, 'other'), join(mine, 'out'));
    should(await says('rm -rf "$TMPDIR/left"')).eql({ goes: true, folders: [] });
    // An agent before this one left it there.
    should(await says('rm -rf "$TMPDIR/before"')).eql({ asks: 'lose-work' });
    should(await says('rm -rf "$TMPDIR"/*')).eql({ asks: 'lose-work' });
    should(await says('T=$(mktemp -d) && echo x > $T/a && rm -r $T')).eql({ goes: true, folders: [] });
    should(await says('rm "$TMPDIR/out/a.txt"')).eql({ asks: 'delete-outside' });
    should(await says('rm "$TMPDIR/out"')).eql({ goes: true, folders: [] });
    should(await says('echo x > "$TMPDIR/../../f2/tmp/a"')).eql({ asks: 'write-outside' });
    // The folder itself stays, by either name, and nothing is put in its place.
    for (const command of [
      `rm -rf ${mine}`,
      `rmdir ${mine}`,
      `mv ${mine} ${home}/scratch/x`,
      `ln -s ${home} ${mine}`,
      'rm -rf "$TMPDIR"',
      `ln -sfn ${home} ${short}`,
    ])
      should(await says(command)).eql({ asks: 'delete-many' });
    // Something else stands there all the same: nothing in it is the ferret's own.
    now = { told: mine };
    rmSync(mine, { recursive: true });
    symlinkSync(home, mine);
    should(await says(`rm -rf ${home}/other`)).eql({ asks: 'delete-outside' });
    should(await says(`echo x > ${home}/fy/config/a.yaml`)).eql({ asks: 'system' });
    should(await says('echo x > "$TMPDIR/a"')).eql({ asks: 'system' });
  });

  it('asks before what git has not kept is moved into it, for it is emptied later, and before a key file or a database there is replaced', async () => {
    const place = join(home, 'keeping');
    git(home, 'init', '-q', '-b', 'main', place);
    writeFileSync(join(place, 'a.ts'), 'x');
    git(place, 'add', '-A');
    git(place, 'commit', '-q', '-m', 'one');
    writeFileSync(join(place, 'notes.md'), 'x');
    const mine = join(home, 'fy', 'agent-homes', 'ferretry-strict', 'f2', 'tmp');
    mkdirSync(mine, { recursive: true });
    const look = createAuto({
      cwd: place,
      vars: { HOME: home, FY_HOME: join(home, 'fy'), TMPDIR: mine },
      own: async () => ({ mine, told: mine }),
    });
    const bash = async (command: string): Promise<string> => {
      const said = await look({ name: 'bash', kind: 'execute', input: { command } });
      if ('goes' in said)
        execFileSync('bash', ['-c', command], { cwd: place, stdio: 'ignore', env: { ...process.env, TMPDIR: mine } });
      return 'asks' in said ? said.asks : 'goes';
    };
    should(await bash('echo x > "$TMPDIR/own.db"')).equal('goes');
    should(await bash('echo y > "$TMPDIR/own.db"')).equal('goes');
    should(await bash('mv a.ts "$TMPDIR/" && rm -rf "$TMPDIR"/*')).equal('goes');
    should(await bash('mv notes.md "$TMPDIR/" && rm -rf "$TMPDIR"/*')).equal('lose-work');
    for (const moves of ['mv notes.md "$TMPDIR/"', 'mv notes.md "$TMPDIR/n.md"', 'mv *.md "$TMPDIR"'])
      should(await bash(moves)).equal('lose-work');
    // A copy leaves the file where it is.
    should(await bash('cp notes.md "$TMPDIR/" && rm "$TMPDIR/notes.md"')).equal('goes');
    should(await bash('echo x > "$TMPDIR/own.txt" && rm "$TMPDIR"/*.txt')).equal('goes');
    should(await bash('echo x > "$TMPDIR/own.txt" && rm -rf "$TMPDIR"/*')).equal('goes');
    should(await bash('echo x > "$TMPDIR/own.txt" && mkdir d && mv "$TMPDIR/own.txt" d/ && rm -rf d')).equal('goes');
    should(await bash('mkdir -p "$TMPDIR/dist" && echo x > "$TMPDIR/dist/a.js" && rm -rf "$TMPDIR/dist"')).equal(
      'goes',
    );
    // An agent of this ferret left these there before.
    for (const name of ['data.db', '.env']) writeFileSync(join(mine, name), 'x');
    const later = createAuto({
      cwd: place,
      vars: { HOME: home, FY_HOME: join(home, 'fy'), TMPDIR: mine },
      own: async () => ({ mine, told: mine }),
    });
    for (const command of [': > "$TMPDIR/data.db"', ': > "$TMPDIR/.env"', 'cp a.ts "$TMPDIR/data.db"'])
      should(await later({ name: 'bash', kind: 'execute', input: { command } })).eql({ asks: 'lose-work' });
  });
});

describe('a file with keys that is written from its beginning', () => {
  it('goes when none stands there, and asks before one is gone', async () => {
    const folder = join(home, 'keyless');
    mkdirSync(folder);
    should(await rule('echo A=1 > .env', folder)).equal('goes');
    writeFileSync(join(folder, '.env'), 'made up');
    should(await rule('echo A=1 > .env', folder)).equal('lose-work');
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
    should(await run('touch inner/a ../second/b')).eql({
      goes: true,
      folders: [second, join(work, 'inner')],
    });
    should(await rule('rm -rf ../second')).equal('delete-many');
    should(await rule('git worktree remove ../second')).equal('delete-many');
  });

  it('asks for another repository, and for one that only says it belongs here', async () => {
    should(await rule('echo x > ../stranger/a')).equal('write-outside');
    should(await rule('echo x > a', join(home, 'other'))).equal('goes');
    should(await rule('echo x > ../second/a', join(home, 'other'))).equal('write-outside');
    // A folder whose `.git` points here, which the repository does not list.
    const liar = join(home, 'liar');
    mkdirSync(liar);
    // Half an entry in the repository's own list, and one whose folder is gone, name no folder.
    mkdirSync(join(work, '.git', 'worktrees', 'half'));
    mkdirSync(join(work, '.git', 'worktrees', 'gone'));
    writeFileSync(join(work, '.git', 'worktrees', 'gone', 'gitdir'), `${join(home, 'gone', '.git')}\n`);
    writeFileSync(join(liar, '.git'), `gitdir: ${join(work, '.git', 'worktrees', 'second')}\n`);
    should(await rule('echo x > ../liar/a')).equal('write-outside');
    writeFileSync(join(liar, '.git'), 'nothing\n');
    should(await rule('echo x > ../liar/a')).equal('write-outside');
  });
});
