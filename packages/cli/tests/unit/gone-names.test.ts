import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { GONE_NAMES } from '../../src/lib/gone-names.ts';
import { goneWord } from '../../src/lib/gone-words.ts';
import { runFy } from '../../src/lib/run.ts';
import { declaredOptionNames, isSelfValidating } from '../../src/lib/option-guard.ts';
import { buildVerbTable, expandAlias, resolveVerb } from '../../src/lib/verbs.ts';
import { fakeWorld } from './fakes.ts';

/** A verb that got another name is refused with the whole new command, and that command is one the REAL registry has. */
const table = buildVerbTable(registry);

/** What each old line, as a ferret types it from memory, is answered with. */
const TYPED: readonly (readonly [readonly string[], string])[] = [
  [['card', 'show', 'F12'], 'fy task show F12'],
  [['card', 'note', 'F12', "it's done; next: the door"], `fy task note F12 'it'\\''s done; next: the door'`],
  [['card', 'ls'], 'fy board'],
  [['card', 'ls', '--mine'], 'fy board --mine'],
  [['--as-owner', 'card', 'ls'], 'fy board'],
  [['card'], 'fy task --help'],
  [['card', 'frobnicate', 'F12'], 'fy task --help'],
  [['card', 'create', '--title', 'Mend the gate'], "fy task new --title 'Mend the gate'"],
  [['task', 'create', '--kind', 'chore'], 'fy task new --kind chore'],
  [['daemon', 'update', '--check', '--json'], 'fy update --check --json'],
  [['daemon', 'update', '--yes'], 'fy update --yes'],
  [['daemon', 'tunnel'], 'fy tunnel'],
  [['daemon', 'tunnel', 'on'], 'fy tunnel on'],
  [['daemon', 'import', 'codex', '--name', 'smoke'], 'fy runtime link codex --name smoke'],
  [['connector'], 'fy mcp-server'],
  [['connector', 'approve', 'K7Q-2MF'], 'fy mcp-server approve K7Q-2MF'],
  [['connector', 'revoke', 'cg_abcdefghij', '--json'], 'fy mcp-server revoke cg_abcdefghij --json'],
  [['migrate', 'wren', '--agent', 'work'], 'fy ferret move wren --agent work'],
  [['session', 'compact-at', 'wren', '250k'], 'fy compact-at wren 250k'],
  [['import', 'conversations'], 'fy link'],
  [['credentials'], 'fy login ls'],
  [['logins', '--json'], 'fy login ls --json'],
  [['credential', 'signin', 'work'], 'fy login signin work'],
  [['credential', 'remove', 'work'], 'fy login rm work'],
  [['credential', 'show', 'work'], 'fy login ls'],
  [['credential'], 'fy login ls'],
  [['fleet', 'recommend', 'mend the gate'], "fy recommend 'mend the gate'"],
  [['fleet', 'recommend', 'mend it', '--no-usage'], "fy recommend 'mend it'"],
  [['fleet', 'health'], 'fy runtime ls'],
  [['harness', 'status', 'codex'], 'fy harness codex status'],
  [['harness', 'status', 'claude-code', '--json'], 'fy harness claude-code status --json'],
  [['harness', 'status', '--json'], 'fy harness claude-code status --json'],
  [['harness', 'update', 'claude', '--to', 'verified'], 'fy harness claude-code update --to verified'],
  [['harness', 'update', 'codex'], 'fy harness codex update'],
  [['harness', 'update', '--yes'], 'fy harness claude-code update --yes'],
  [['topic', 'agenda', 'ls', '--topic', 'A12'], 'fy topic items T12'],
  [['topic', 'agenda', 'ls', '^A12'], 'fy topic items T12'],
  [['topic', 'agenda', 'ls', '--topic', 'T12', '--state', 'open'], 'fy topic items T12 --state open'],
  [['topic', 'agenda', 'ls', '--before', 'A3', '--topic', 'T12'], 'fy topic items T12 --before A3'],
  [['topic', 'agenda', 'ls', '--topic=#T12'], 'fy topic items T12'],
  [['topic', 'agenda', 'ls', '--json', 'A12'], 'fy topic items T12'],
  [['topic', 'agenda', 'ls'], 'fy topic ls'],
  [['harness', 'update', '--yes', 'codex'], 'fy harness codex update --yes'],
  [['card', 'show', '--json', 'F12'], 'fy task show --json F12'],
];

describe('a verb that got another name', () => {
  for (const [typed, now] of TYPED)
    it(`should refuse fy ${typed.join(' ')}, with the whole new command, and ask no daemon`, async () => {
      const { world, io, transport, connects } = fakeWorld({ registry });

      const code = await runFy(typed, world);

      should(code).equal(2);
      should(io.stderr()).startWith('fy: `fy ');
      should(io.stderr()).match(/ is gone\. /u);
      should(io.stderr()).endWith(`Type: ${now}\n`);
      should(io.stdout()).equal('');
      should(connects).be.empty();
      should(transport.sent).be.empty();
    });

  /** Whether the command an old line is answered with runs as it stands, to its LAST word: no second refusal. */
  const runs = (typed: readonly string[]): boolean => {
    const said = goneWord('fy', typed) ?? '';
    const line = said.slice(said.indexOf('Type: fy ') + 'Type: fy '.length);
    should(line).not.match(/[<>|&;$`]/u);
    // A family alone (`fy task`) runs nothing: only its help does, and the row below runs that.
    if (line.endsWith(' --help')) return line === 'task --help';
    const found = resolveVerb(table, line.split(' '));
    return (
      found.kind === 'verb' && ((found.entry.args ?? []).length > 0 || found.rest.every(word => word.startsWith('-')))
    );
  };
  const refusedTwice = (lines: readonly (readonly string[])[]): readonly string[] =>
    lines.filter(line => !runs(line)).map(line => line.join(' '));

  it('should name, for each of them, a command this program runs', () => {
    should(refusedTwice(GONE_NAMES.map(({ words }) => words))).eql([]);
    should(GONE_NAMES.length).be.aboveOrEqual(50);
  });

  it('should name a command it runs also with the words that stood under the old name, and with any other word', () => {
    // Every word that stands second in a verb today, and some that never did.
    const second = [
      ...new Set(table.entries.flatMap(entry => entry.words.slice(1, 2))),
      'ls',
      'show',
      'resolve',
      'F12',
    ];
    should(second.length).be.above(150);
    should(refusedTwice(['card', 'credential', 'fleet'].flatMap(name => second.map(word => [name, word])))).eql([]);
    const lines = [
      ...['status', 'approve K7Q-2MF', 'deny K7Q-2MF', 'revoke cg_abcdefghij'].map(words => `connector ${words}`),
      ...['on', 'off', 'status'].map(word => `daemon tunnel ${word}`),
      ...['claude', 'claude-code', 'codex'].flatMap(name => [`harness status ${name}`, `harness update ${name}`]),
    ];
    should(refusedTwice(lines.map(line => line.split(' ')))).eql([]);
  });

  it('should name only flags the new command knows, for each flag the old one had', () => {
    const old = [
      'migrate wren -a work --agent work --model m --conversation fresh --convert --preview --force-inflight --allow-context-downgrade --request-id r --json',
      'daemon update --check --to 5.1.0 --major --when-idle --switch-to-profile --report f --json --yes -y',
      'daemon import codex --name smoke --only a --dry-run --json --yes',
      'daemon tunnel status --json',
      'fleet recommend mend --no-usage --json',
      'harness status --json',
      'harness update codex --to verified --yes --allow-unverified',
      'session compact-at wren 250k --json',
      'import conversations --since 7d --select a --runtime work --all --start --json',
      'connector approve K7Q-2MF --json',
      'credential add glm --label a --id b --no-sign-in --preset p --cloud-credential c --for claude --from-env --test',
      'credential signin work --force',
      'credential test work --allow-inference',
      'credential disable work --until 3d --reason r',
      'credential label work --clear',
      'credentials --json',
      'topic agenda ls --topic T12 --state open --before A3 --json',
    ];
    const unknown = old.flatMap(line => {
      const said = goneWord('fy', line.split(' ')) ?? '';
      const now = said.slice(said.indexOf('Type: fy ') + 'Type: fy '.length);
      const found = resolveVerb(table, now.split(' '));
      if (found.kind !== 'verb') return [`${line}: ${now}`];
      // A half that checks its own flags declares none of them here.
      if (isSelfValidating(found.entry.owner, found.entry.line)) return [];
      const known = declaredOptionNames(found.entry.options);
      const flags = now.split(' ').filter(word => word.startsWith('-'));
      return flags.filter(flag => !known.has(flag.replace(/^-+/u, ''))).map(flag => `${line}: ${flag}`);
    });
    should(unknown).eql([]);
  });

  it('should print the task commands for `fy task --help`, which `fy card` is answered with', async () => {
    const { world, io, transport } = fakeWorld({ registry });
    should(await runFy(['task', '--help'], world)).equal(0);
    should(io.stdout()).startWith('Usage: fy task <verb>');
    for (const verb of ['new', 'show', 'note']) should(io.stdout()).match(new RegExp(`^ +${verb} `, 'mu'));
    should(transport.sent.filter(request => !request.path.startsWith('/v1/plugins'))).be.empty();
  });

  it('should take none of them as a verb, nor list one in the help', async () => {
    for (const { words } of GONE_NAMES)
      should(table.entries.some(entry => entry.words.join(' ') === words.join(' '))).be.false();
    const { world, io } = fakeWorld({ registry });
    await runFy(['--help'], world);
    should(io.stdout()).not.match(/^ +(?:card|daemon (?:update|tunnel|import)|task create)\b/mu);
  });

  it('should leave a word that never was a verb as the ordinary unknown verb', async () => {
    const { world, io } = fakeWorld({ registry });
    should(await runFy(['frobnicate'], world)).equal(2);
    should(io.stderr()).match(/^fy: unknown verb "frobnicate"/u);
  });
});

describe('a list verb takes both spellings, for good', () => {
  it('should run `project ls` as `project list` and `profile list` as `profile ls`, and list neither in the help', async () => {
    for (const [typed, target] of [
      [['project', 'ls'], 'project list'],
      [['profile', 'list'], 'profile ls'],
    ] as const) {
      const resolved = resolveVerb(table, typed);
      should(resolved.kind === 'verb' && resolved.entry.alias).equal(target);
      should(table.entries.some(entry => entry.line === target && entry.alias === undefined)).be.true();
      should(resolved.kind === 'verb' && expandAlias(resolved.entry, ['--json'])).eql([...target.split(' '), '--json']);
      should(goneWord('fy', typed)).be.undefined();
    }
    const { world, io } = fakeWorld({ registry });
    await runFy(['--help'], world);
    should(io.stdout()).not.match(/project ls\b|profile list\b/u);
  });

  it('should leave `daemon setup` and `setup` two verbs of their own', () => {
    for (const [typed, owner] of [
      [['daemon', 'setup'], 'onboarding'],
      [['setup'], 'shell'],
      [['update'], 'shell'],
      [['tunnel', 'status'], 'connections'],
    ] as const) {
      const resolved = resolveVerb(table, typed);
      should(resolved.kind === 'verb' && resolved.entry.owner).equal(owner);
    }
    should(table.conflicts).eql([]);
  });
});
