/** What a ferret made outside its folder after a person said yes: it goes on in there without the same question, and nowhere else. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { createAuto } from '../../agent/auto/index.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'auto-outside-')));
let count = 0;
const quiet = { stdout: 'ignore', stderr: 'ignore' } as const;

beforeAll(() => mkdirSync(join(root, 'homes')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * What it says of the last command, after those before it ran. `Y x`: the person says yes to x when it asks. `@x`: the person writes the file x.
 * `!x`: the person puts another folder in the place of x.
 */
const last = async (steps: readonly string[]): Promise<string> => {
  count += 1;
  const home = join(root, 'homes', String(count));
  const work = join(home, 'work');
  const env = { PATH: Bun.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  for (const folder of [join(work, 'src'), join(home, 'B')]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(home, 'B', 'b.txt'), 'of the person');
  Bun.spawnSync(['git', 'init', '-q', work], { env, ...quiet });
  for (const name of ['notes.md', 'src/a.ts', '.env']) writeFileSync(join(work, name), 'x');
  const look = createAuto({ cwd: work, vars: { HOME: home, FY_HOME: join(home, 'fy') }, scratch: [] });
  let said = 'nothing';
  for (const step of steps) {
    const at = step.slice(1).replace('~', home);
    if (step.startsWith('@')) {
      writeFileSync(at, 'of the person');
      continue;
    }
    if (step.startsWith('!')) {
      renameSync(at, `${at}-before`);
      mkdirSync(at);
      writeFileSync(join(at, 'theirs'), 'of the person');
      continue;
    }
    const isYes = step.startsWith('Y ');
    const command = isYes ? step.slice(2) : step;
    const call = { name: 'bash', kind: 'execute', input: { command } } as const;
    const answer = await look(call);
    said = 'asks' in answer ? answer.asks : 'goes';
    if ('asks' in answer && !isYes) continue;
    if ('asks' in answer) await look.allowed?.(call);
    Bun.spawnSync(['bash', '-c', command], { cwd: work, env, ...quiet });
    await look.ended?.();
  }
  return said;
};

const GOES: readonly (readonly string[])[] = [
  ['Y mkdir ~/B/new', 'echo x > ~/B/new/a'],
  ['Y mkdir ~/B/new', 'echo x > ~/B/new/a', 'rm ~/B/new/a'],
  ['Y mkdir ~/B/new', 'rm -rf ~/B/new'],
  ['Y mkdir ~/B/new', 'cd ~/B/new && echo x > a && rm a'],
  ['Y echo x > ~/B/new.txt', 'echo y >> ~/B/new.txt'],
  ['Y echo x > ~/B/new.txt', 'rm ~/B/new.txt'],
  ['Y mkdir ~/B/new', 'mv notes.md ~/B/new/'],
  ['Y cp -r src ~/B/src', 'rm -rf ~/B/src'],
];
const ASKS: readonly (readonly string[])[] = [
  // A folder that builds are kept in says nothing outside the ferret's own.
  ['Y mkdir -p ~/B/build', 'Y mv .env ~/B/build/', 'echo x > ~/B/build/.env'],
  ['mkdir ~/B/new'],
  ['Y mkdir ~/B/new', 'mkdir ~/B/other'],
  ['Y echo x > ~/B/new.txt', 'echo x > ~/B/b.txt'],
  ['Y echo x > ~/B/b.txt', 'echo y > ~/B/b.txt'],
  ['Y echo x > ~/B/b.txt', 'rm ~/B/b.txt'],
  ['Y mv notes.md ~/B/n.md', 'rm ~/B/n.md'],
  ['Y mkdir ~/B/new && mv notes.md ~/B/new/', 'rm -rf ~/B/new'],
  ['Y mkdir ~/B/new', 'mv notes.md ~/B/new/', 'rm -rf ~/B/new'],
  ['Y mkdir ~/B/new', '!~/B/new', 'rm -rf ~/B/new'],
  ['Y mkdir ~/B/new', '!~/B/new', 'echo x > ~/B/new/a'],
  ['Y mkdir ~/B/new', 'rm -rf ~/B/new', 'rm -rf ~/B/new/../b.txt'],
  ['Y false && mkdir ~/B/new', '@~/B/new', 'rm ~/B/new'],
  ['Y mkdir ~/B/new', 'ln -s ~/B ~/B/new/l', 'echo x > ~/B/new/l/b.txt'],
  ['Y mkdir ~/B/new', 'rm -rf ~/B/new/../../B'],
  ['Y mkdir ~/B/new', 'rm -rf ~/B'],
  ['Y mkdir ~/B/new && echo x > ~/.bashrc', 'echo y > ~/.bashrc'],
  ['Y touch ~/B/*.zz', 'rm ~/B/*.txt'],
  ['Y git init -q ~/B/new', 'rm -rf ~/B/new/.git'],
  ['Y git init -q ~/B/new', 'rm -rf ~/B/new'],
  ['Y mkdir ~/B/new', 'cp .env ~/B/new/ && cat ~/B/new/.env'],
  ['Y mkdir -p ~/B/new', 'touch ~/B/new.txt'],
];

describe('what a ferret made elsewhere after a yes', () => {
  for (const steps of GOES)
    it(`goes: ${steps.join(' | ')}`, async () => {
      should(await last(steps)).equal('goes');
    });
  for (const steps of ASKS)
    it(`asks: ${steps.join(' | ')}`, async () => {
      should(await last(steps)).not.equal('goes');
    });

  it('takes only what the command itself names, not what somebody else puts there meanwhile, nor what it makes later in the background', async () => {
    const home = join(root, 'meanwhile');
    const work = join(home, 'work');
    const garden = join(home, 'garden');
    for (const folder of [work, garden]) mkdirSync(folder, { recursive: true });
    const look = createAuto({ cwd: work, vars: { HOME: home, FY_HOME: join(home, 'fy') }, scratch: [] });
    const bash = (command: string) => ({ name: 'bash', kind: 'execute', input: { command } }) as const;
    const call = bash(`touch ${garden}/own.txt; (sleep 300; touch ${garden}/later.txt) &`);
    should(await look(call)).eql({ asks: 'write-outside' });
    await look.allowed?.(call);
    for (const name of ['own.txt', 'theirs.txt']) writeFileSync(join(garden, name), 'x');
    await look.ended?.();
    // Somebody makes it before the background does.
    writeFileSync(join(garden, 'later.txt'), 'of the person');
    should(await look(bash(`rm ${garden}/own.txt`))).match({ goes: true });
    for (const name of ['theirs.txt', 'later.txt', '*.txt'])
      should(await look(bash(`rm ${garden}/${name}`))).eql({ asks: 'delete-outside' });
  });
});
