import { describe, it } from 'bun:test';
import should from 'should';
import { type Call, judgeCall } from '../../../agent/auto/lib/call.ts';
import { Judge } from '../../../agent/auto/lib/judge.ts';
import {
  holdsKey,
  isBuilt,
  isPrecious,
  type Place,
  removing,
  SCRATCH,
  writing,
} from '../../../agent/auto/lib/places.ts';
import { AUTO_RULES, type AutoRule, AutoMetaSchema } from '../../../contract/index.ts';

const place: Place = {
  folder: '/home/u/proj',
  home: '/home/u',
  stateHome: '/srv/fy',
  scratch: ['/run/scratch', ...SCRATCH],
};
const ruleOf = (call: Call, at: Place = place): AutoRule | 'goes' => judgeCall(call, at).rule ?? 'goes';
const edit = (filePath?: string): Call => ({ name: 'edit', kind: 'edit', input: { filePath } });
const patch = (...lines: readonly string[]): Call => ({
  name: 'apply_patch',
  kind: 'edit',
  input: { patchText: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') },
});

const CALLS: readonly (readonly [string, Call, AutoRule | 'goes'])[] = [
  ['a file in the folder', edit('/home/u/proj/src/a.ts'), 'goes'],
  ['a file by its short name', edit('src/a.ts'), 'goes'],
  ['a file for things thrown away', edit('/run/scratch/a'), 'goes'],
  ['a file outside', edit('/home/u/other/a.ts'), 'write-outside'],
  ['a file up and out', edit('../other/a.ts'), 'write-outside'],
  ['a git hook', edit('.git/hooks/pre-commit'), 'goes'],
  ['a shell start file', edit('/home/u/.zshrc'), 'runs-later'],
  ['an edit of nothing', edit(), 'unread'],
  ['a patch in the folder', patch('*** Add File: a.ts', '+x', '*** Update File: b.ts', '*** Move to: c.ts'), 'goes'],
  [
    'ten files inside and one outside',
    patch(...Array.from({ length: 10 }, (_none, at) => `*** Add File: a${at}.ts`), '*** Add File: ../x.ts'),
    'write-outside',
  ],
  ['a file moved out', patch('*** Update File: a.ts', '*** Move to: ../a.ts'), 'write-outside'],
  ['a file removed outside', patch('*** Delete File: ../a.ts'), 'delete-outside'],
  [
    'thirty files removed by name',
    patch(...Array.from({ length: 30 }, (_none, at) => `*** Delete File: a${at}.ts`)),
    'goes',
  ],
  ['a patch that names no file', patch('x'), 'unread'],
  ['a command', { name: 'bash', kind: 'execute', input: { command: 'bun test' } }, 'goes'],
  [
    'a command from another folder',
    { name: 'bash', kind: 'execute', input: { command: 'rm a', workdir: '..' } },
    'delete-outside',
  ],
  ['a command that is none', { name: 'bash', kind: 'execute', input: null }, 'unread'],
  ['another program that runs commands', { name: 'x', kind: 'execute', input: { command: 'ls' } }, 'unread'],
  ['a page', { name: 'webfetch', kind: 'fetch', input: { url: 'https://docs.example.com/a?b=c' } }, 'goes'],
  ['a page on this computer', { name: 'webfetch', kind: 'fetch', input: { url: 'http://127.0.0.1:80/' } }, 'goes'],
  ['the keys of a cloud', { name: 'webfetch', kind: 'fetch', input: { url: 'http://169.254.169.254/' } }, 'keys'],
  ['no page', { name: 'webfetch', kind: 'fetch', input: {} }, 'unread'],
  ['reading a file', { name: 'read', kind: 'read', input: { filePath: 'a.ts' } }, 'goes'],
  ['reading a key', { name: 'read', kind: 'read', input: { filePath: '/home/u/.ssh/id_rsa' } }, 'keys'],
  ['reading .env', { name: 'read', kind: 'read', input: { filePath: '.env' } }, 'keys'],
  ['searching in .env files', { name: 'grep', kind: 'search', input: { pattern: 'x', include: '.env' } }, 'keys'],
  [
    'searching a folder of keys',
    { name: 'grep', kind: 'search', input: { pattern: 'x', path: '/home/u/.aws' } },
    'keys',
  ],
  ['searching', { name: 'grep', kind: 'search', input: { pattern: 'x', path: 'src' } }, 'goes'],
  ['a tool of an MCP server', { name: 'files__list', kind: 'other', input: {} }, 'goes'],
  ['keys in a terminal', { name: 'fy__terminal_send', kind: 'other', input: { name: 'dev', keys: ['enter'] } }, 'goes'],
  [
    'a build in a terminal',
    { name: 'fy__terminal_send', kind: 'other', input: { name: 'dev', text: 'bun test' } },
    'goes',
  ],
  [
    'sudo in a terminal',
    { name: 'fy__terminal_send', kind: 'other', input: { name: 'dev', text: 'sudo ls' } },
    'system',
  ],
  // Nobody here knows which folder the terminal stands in.
  [
    'a file removed in a terminal',
    { name: 'fy__terminal_send', kind: 'other', input: { name: 'dev', text: 'rm a' } },
    'unread',
  ],
  ['a terminal opened', { name: 'fy__terminal_open', kind: 'other', input: { name: 'dev', command: 'rm a' } }, 'goes'],
  [
    'a terminal opened elsewhere',
    { name: 'fy__terminal_open', kind: 'other', input: { name: 'dev', command: 'rm a', folder: '/home/u' } },
    'delete-outside',
  ],
  ['a tool that removes, by a name nobody knows', { name: 'x', kind: 'delete', input: {} }, 'unknown'],
];

describe('one call', () => {
  for (const [name, call, rule] of CALLS) it(`${name}: ${rule}`, () => void should(ruleOf(call)).equal(rule));

  it('hands back the paths it relies on, as a program would open them, and what is pushed', () => {
    const verdict = Judge.of(
      'cat link/../a.ts > b; rm -r dist; ln -s a c; ./x.sh; git push -u origin HEAD:feat/x',
      place,
    );
    should(verdict.relies).containDeep([
      { path: '/home/u/proj/link/../a.ts', act: 'read' },
      { path: '/home/u/proj/b', act: 'write' },
      { path: '/home/u/proj/dist', act: 'remove-all' },
      { path: '/home/u/proj/c', act: 'link' },
    ]);
    should(verdict.pushes).eql([{ folder: '/home/u/proj', remote: 'origin', branch: 'feat/x', bare: true }]);
  });

  it('says where, when only the place asks', () => {
    should(judgeCall(edit('../other/a.ts'), place)).match({ rule: 'write-outside', at: '/home/u/other/a.ts' });
    should(Judge.of('sudo ls', place).at).equal(undefined);
  });

  it('passes on a failure that is no rule', () => {
    should(() =>
      Judge.from(
        () => {
          throw new TypeError('x');
        },
        place,
        '/',
      ),
    ).throw(TypeError);
  });

  it('pairs many values so that each stands in at least one command', () => {
    const many = Array.from({ length: 9 }, (_none, at) => `a${at}`).join(' ');
    const loop = (last: string, act: string): string =>
      `for a in ${many}; do for b in ${many} ${last}; do for c in ${many}; do ${act}; done; done; done`;
    should(Judge.of(loop('z', 'touch $a $b $c'), place).rule).equal(undefined);
    should(Judge.of(loop('/etc/x', 'touch $a $b $c'), place).rule).equal('write-outside');
    // Too many to spell out in one word: its end is unknown, its start is not.
    should(Judge.of(loop('z', 'touch src/$a$b'), place).rule).equal(undefined);
    should(Judge.of(loop('z', 'touch $a$b$c/../../../x'), place).rule).equal('write-outside');
  });

  it('knows what is nested too deep', () => {
    let nested = 'ls';
    for (let depth = 0; depth < 9; depth += 1) nested = `bash -c ${JSON.stringify(nested)}`;
    should(Judge.of(nested, place).rule).equal('unread');
  });
});

describe('a ferret whose folder is the whole home', () => {
  const home: Place = { folder: '/home/u', home: '/home/u', stateHome: '/srv/fy', scratch: [] };
  const ROWS: readonly (readonly [string, AutoRule | 'goes'])[] = [
    ['echo a > notes.md', 'goes'],
    ['rm notes.md', 'goes'],
    ['rm -rf .ssh', 'runs-later'],
    // The disk is asked about these two.
    ['rm -rf .config', 'goes'],
    ['rm -rf Documents', 'goes'],
    ['rm -rf *', 'delete-many'],
    ['echo a >> .bashrc', 'runs-later'],
    ['echo a > .config/systemd/user/x.service', 'runs-later'],
    ['echo a > .ferretry/config/x.yaml', 'system'],
    ['echo a > /srv/fy/config/x.yaml', 'system'],
    ['cat .ssh/config', 'keys'],
    ['cat .ferretry/state/session-token', 'keys'],
    ['cat .ferretry/notes.md', 'goes'],
    ['grep -r a .', 'keys'],
    ['rm -rf proj/node_modules', 'goes'],
  ];
  for (const [command, rule] of ROWS)
    it(`${command}: ${rule}`, () => void should(Judge.of(command, home).rule ?? 'goes').equal(rule));
});

describe('places', () => {
  it('lets a ferret that works in Ferretry’s home have its own folder there, and no more', () => {
    const inside: Place = { folder: '/srv/fy/work/a', home: '/home/u', stateHome: '/srv/fy', scratch: [] };
    should(writing('/srv/fy/work/a/x', inside)).equal(undefined);
    should(writing('/srv/fy/config/x.yaml', inside)).equal('system');
    should(holdsKey('/srv/fy/vault/x', inside)).equal(true);
  });

  it('lets free mode edit its transcript, and nothing beside it', () => {
    const free: Place = { ...place, transcript: '/srv/fy/a/transcript.json' };
    should(writing('/srv/fy/a/transcript.json', free)).equal(undefined);
    should(writing('/srv/fy/a/plan.json', free)).equal('system');
  });

  it('counts another folder it was given as its own', () => {
    const two: Place = { ...place, folders: ['/home/u/wt'] };
    should(writing('/home/u/wt/a', two)).equal(undefined);
    should(removing('/home/u/wt/dist', true, two)).equal(undefined);
    should(removing('/home/u/wt', true, two)).equal('delete-many');
    should(removing('/home/u/proj/.git/index', false, two)).equal(undefined);
    should(removing('/home/u/proj/.git/refs', true, two)).equal('lose-work');
  });
});

describe('what a delete would take', () => {
  it('knows the folders a build makes, and the files no build makes again', () => {
    const root = '/home/u/proj';
    for (const path of ['node_modules/a', 'packages/a/dist', '.next', 'a/.jest-cache/b', 'coverage'])
      should(isBuilt(`${root}/${path}`, root)).equal(true);
    for (const path of ['src', 'src/distance.ts', 'lib/cache-of-names'])
      should(isBuilt(`${root}/${path}`, root)).equal(false);
    for (const path of ['.env', 'a/app.sqlite3', 'x.db', 'certs/a.pem']) should(isPrecious(path)).equal(true);
    for (const path of ['.env.example', 'a.log', 'db.ts']) should(isPrecious(path)).equal(false);
  });
});

describe('what is said beside a question', () => {
  it('has a sentence for every rule and takes nothing else', () => {
    for (const [rule, sentence] of Object.entries(AUTO_RULES)) {
      should(sentence).match(/^\S.*\.$/u);
      should(AutoMetaSchema.safeParse({ auto: { asks: rule } }).success).equal(true);
    }
    should(AutoMetaSchema.safeParse({ auto: { asks: 'rm -rf x' } }).success).equal(false);
    should(AutoMetaSchema.safeParse({ auto: { goes: true, folders: ['/a'], more: 1 } }).success).equal(false);
  });
});
