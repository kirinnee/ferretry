import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { GONE_NAMES } from '../../src/lib/gone-names.ts';
import { goneWord } from '../../src/lib/gone-words.ts';
import { runFy } from '../../src/lib/run.ts';
import { buildVerbTable, resolveVerb } from '../../src/lib/verbs.ts';
import { fakeWorld } from './fakes.ts';

/** A verb that got another name is refused with the whole new command, and that command is one the REAL registry has. */
const table = buildVerbTable(registry);

/** What each old line, as a ferret types it from memory, is answered with. */
const TYPED: readonly (readonly [readonly string[], string])[] = [
  [['card', 'show', 'F12'], 'fy task show F12'],
  [['card', 'note', 'F12', "it's done; next: the door"], `fy task note F12 'it'\\''s done; next: the door'`],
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
  [['fleet', 'recommend', 'mend the gate'], "fy recommend 'mend the gate'"],
  [['fleet', 'health'], 'fy runtime ls'],
  [['harness', 'status', '--json'], 'fy harness claude-code status --json'],
  [['harness', 'update', 'claude', '--to', 'verified'], 'fy harness claude-code update --to verified'],
  [['harness', 'update', 'codex'], 'fy harness codex update'],
  [['harness', 'update', '--yes'], 'fy harness claude-code update --yes'],
  [['topic', 'agenda', 'ls', '--topic', 'A12'], 'fy topic items T12'],
  [['topic', 'agenda', 'ls', '^A12'], 'fy topic items T12'],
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

  it('should name, for each of them, a verb this program has', () => {
    for (const { words } of GONE_NAMES) {
      const said = goneWord('fy', words) ?? '';
      const line = said.slice(said.indexOf('Type: fy ') + 'Type: fy '.length);
      const named = line.split(' ');
      const found = resolveVerb(table, named);
      should(line).not.match(/[<>|&;$`]/u);
      should([words.join(' '), found.kind === 'unknown' ? found.kind : 'a verb']).eql([words.join(' '), 'a verb']);
    }
    should(GONE_NAMES.length).be.aboveOrEqual(16);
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
      const { world, io } = fakeWorld({ registry });
      await runFy(typed, world);
      should(io.stderr()).not.containEql('is gone');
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
