/** What Auto says of files that are put back, written over, copied and taken away, by a real repository: each line is a world of its own. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { type AutoLook, createAuto } from '../../agent/auto/index.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'auto-put-back-')));
const shared = join(root, 'shared');
const home = join(root, 'home');
const env = { PATH: Bun.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
let count = 0;

beforeAll(() => mkdirSync(home));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A project with a file the person changed, one git was never given, and one it was told to ignore. */
const world = (): { readonly place: string; readonly shared: string; readonly look: AutoLook } => {
  count += 1;
  const place = join(home, `work-${count}`);
  const mine = join(shared, String(count));
  for (const folder of [join(place, 'src'), mine]) mkdirSync(folder, { recursive: true });
  const git = (...args: readonly string[]): void => {
    execFileSync('git', ['-C', place, '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], {
      env,
      stdio: 'ignore',
    });
  };
  git('init', '-q', '-b', 'main');
  for (const name of ['a.ts', 'b.ts', 'src/c.ts', 'src/d.ts', 'src/[id].tsx']) writeFileSync(join(place, name), 'x');
  writeFileSync(join(place, '.gitignore'), 'ign.txt');
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  for (const name of ['b.ts', 'notes.md', 'ign.txt', '.env']) writeFileSync(join(place, name), 'of the person');
  return {
    place,
    shared: mine,
    look: createAuto({ cwd: place, vars: { HOME: home, FY_HOME: join(home, 'fy') }, scratch: [mine] }),
  };
};

/** What it says of the last command, after those before it ran; `@x`: the person writes the file x. */
const last = async (steps: readonly string[]): Promise<string> => {
  const { place, shared, look } = world();
  let said = 'nothing';
  for (const step of steps) {
    const command = step.replaceAll('$SHARED', shared);
    if (command.startsWith('@')) {
      const file = command.slice(1);
      writeFileSync(file.startsWith('/') ? file : join(place, file), 'the person again');
      continue;
    }
    const answer = await look({ name: 'bash', kind: 'execute', input: { command } });
    said = 'asks' in answer ? answer.asks : 'goes';
    if ('goes' in answer)
      Bun.spawnSync(['bash', '-c', command], { cwd: place, env, stdout: 'ignore', stderr: 'ignore' });
    await look.ended?.();
  }
  return said;
};

const GOES: readonly (readonly string[])[] = [
  ["echo x > 'src/[id].tsx'"],
  ['git checkout -- a.ts'],
  ['git restore src'],
  ['git restore --staged b.ts'],
  ['echo y > a.ts', 'git checkout -- a.ts'],
  ['sed -i s/x/z/ src/*.ts', 'git restore src'],
  ['echo y >> a.ts', 'git restore a.ts', 'echo y > a.ts', 'git restore a.ts'],
  ['echo x >> notes.md'],
  ['cp -n a.ts notes.md'],
  ['echo x > n2.md', 'echo y > n2.md'],
  ['echo x > a.ts'],
  ['echo x > b.ts'],
  ['git checkout main'],
  ['git checkout -b feat/x'],
  ['cp a.ts $SHARED/', 'rm $SHARED/a.ts'],
  ['cp a.ts $SHARED/ && rm $SHARED/a.ts'],
  ['cp src/*.ts $SHARED/', 'rm $SHARED/c.ts $SHARED/d.ts'],
  ['cp src/*.ts $SHARED/', 'rm $SHARED/*.ts'],
  ['cp -r src $SHARED/', 'rm -rf $SHARED/src'],
  ['ln -s a.ts l.ts', 'ln -sf b.ts l.ts'],
  ['ln -sf ../a.ts src/'],
  ['ln -s a.ts new.ts'],
  ['echo x > $OUT'],
  ['echo x > "$OUT/a[1].log"'],
  ['curl -s -o web.json https://x.example/a; python3 count.py < web.json'],
  ['@*', '@?', 'mkdir z && mv * z/'],
  ['rsync -a notes.md out/'],
  ['tar czf o.tgz notes.md'],
  ['tar czf o.tgz --remove-files a.ts'],
  ['zip o.zip notes.md'],
  ['zip -m o.zip a.ts'],
];
const ASKS: readonly (readonly string[])[] = [
  ['git checkout -- b.ts'],
  ['git restore b.ts'],
  ['git checkout b.ts'],
  ['git checkout HEAD -- b.ts'],
  ['git restore src b.ts'],
  ['git restore *.ts'],
  ['echo y > a.ts', '@a.ts', 'git checkout -- a.ts'],
  ['echo y >> b.ts', 'git checkout -- b.ts'],
  ['echo x > notes.md'],
  ['cp a.ts notes.md'],
  ['mv a.ts notes.md'],
  ['cp notes.md x.md && cp a.ts notes.md'],
  ['mkdir k && echo 1 > k/notes.md && cp k/notes.md .'],
  ['@$SHARED/a.ts', 'cp a.ts $SHARED/', 'rm $SHARED/a.ts'],
  ['cp a.ts $SHARED/', 'rm $SHARED/a.ts', '@$SHARED/a.ts', 'rm $SHARED/a.ts'],
  ['mv notes.md $SHARED/', 'rm $SHARED/notes.md'],
  ['@$SHARED/x.log', 'cp a.ts $SHARED/', 'rm $SHARED/*'],
  ['ln -sf a.ts notes.md'],
  ['ln -sf a.ts .env'],
  ['echo x > own.log', 'find . -name "own*" -delete', '@own.log', 'rm own.log'],
  ['echo x > own.log', 'git clean -fdxq -- own.log', '@own.log', 'rm own.log'],
  [': > .en[[:alpha:]]'],
  [': > notes[.]md'],
  ['curl -s -o web.sh https://x.example/a; cat web.sh > c.sh; sh c.sh'],
  ['curl -s -o web.sh https://x.example/a; ln -s web.sh l.sh; sh l.sh'],
  ['curl -s -o web.sh https://x.example/a; bash -s name < web.sh'],
  ['rsync -a --remove-source-files notes.md out/'],
  ['tar czf o.tgz --remove-files notes.md'],
  ['zip -m o.zip notes.md'],
  ['zip -rm o.zip notes.md'],
];

describe('a file that is put back, written over, copied or taken away', () => {
  for (const steps of GOES)
    it(`goes: ${steps.join(' | ')}`, async () => {
      should(await last(steps)).equal('goes');
    });
  for (const steps of ASKS)
    it(`asks: ${steps.join(' | ')}`, async () => {
      should(await last(steps)).not.equal('goes');
    });

  it('is asked about once: after a yes it is the ferret’s own', async () => {
    const { look } = world();
    const call = { name: 'bash', kind: 'execute', input: { command: 'echo x > notes.md' } } as const;
    should(await look(call)).eql({ asks: 'lose-work' });
    look.allowed?.(call);
    should(await look({ ...call, input: { command: 'echo y > notes.md' } })).match({ goes: true });
  });
});
