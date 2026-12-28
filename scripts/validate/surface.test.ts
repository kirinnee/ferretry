import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { registry } from '../../packages/cli/src/generated/commands.ts';
import { runFy } from '../../packages/cli/src/lib/run.ts';
import type { VerbTable } from '../../packages/cli/src/lib/verbs.ts';
import { fakeWorld } from '../../packages/cli/tests/unit/fakes.ts';
import {
  type Removed,
  type Row,
  currentSurface,
  flagNamesOf,
  baseListOf,
  judge,
  originalList,
  carriedByVerb,
  printsLine,
  readBase,
  readRemoved,
  routesOfSnapshot,
  sentenceOf,
  sourcesHold,
} from './surface.ts';

const root = join(import.meta.dir, '..', '..');
const git = (args: readonly string[]): string => {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  } catch {
    return '';
  }
};

const verb = (id: string): Row => ({ kind: 'verb', id });
const flag = (id: string): Row => ({ kind: 'flag', id });
const route = (id: string): Row => ({ kind: 'route', id });
const entry = (words: string, ...flags: string[]) => ({
  words: words.split(' '),
  line: words,
  owner: 'shell',
  options: flags.map(each => ({ flag: each, help: 'x' })),
});
/** A table that knows these verbs (a verb may carry its flags after a bar: "task show|--json"), as the real one resolves them. */
const tableOf = (...verbs: string[]): VerbTable => ({
  entries: verbs.map(each => entry(each.split('|')[0] ?? each, ...each.split('|').slice(1))),
  conflicts: [],
});
const holds = (...sentences: string[]) => ({ held: (sentence: string) => sentences.includes(sentence) });

describe('the flags a declared option line spells', () => {
  test('long and short names, never the placeholder', () => {
    expect(flagNamesOf('-s, --session <id>')).toEqual(['-s', '--session']);
    expect(flagNamesOf('--dry-run')).toEqual(['--dry-run']);
    expect(flagNamesOf('-y, --yes')).toEqual(['-y', '--yes']);
  });
});

describe('the breaking gate is red for a command, a flag or a route that goes without a word', () => {
  const base = [
    verb('task loop'),
    flag('task triage --loop'),
    route('POST /v1/board/tasks/:taskId/loop'),
    verb('task move'),
  ];
  const table = tableOf('task move', 'task show');

  test('a verb, a flag and a route gone with no removed line: one sentence each', () => {
    const found = judge(base, [verb('task move')], [], table, holds());
    expect(found).toHaveLength(3);
    expect(found[0]).toContain('verb "task loop" is gone from the program');
    expect(found[1]).toContain('flag "task triage --loop" is gone');
    expect(found[2]).toContain('route "POST /v1/board/tasks/:taskId/loop" is gone');
    expect(found.join('\n')).toContain('add one with what to type instead');
  });

  test('a removed line that names a whole new command that exists and that the program says passes', () => {
    const removed: Removed[] = [{ kind: 'verb', id: 'task loop', now: 'fy task move <id> work' }];
    const found = judge(
      [verb('task loop'), verb('task move')],
      [verb('task move')],
      removed,
      table,
      holds('fy task move <id> work'),
    );
    expect(found).toEqual([]);
  });

  test('a removed line with no new command, or one that is no command of this program, is red', () => {
    const noWay: Removed[] = [{ kind: 'verb', id: 'task loop', now: '' }];
    expect(judge([verb('task loop')], [], noWay, table, holds())).toEqual([
      'verb "task loop" is removed with no new command: say the whole command to type instead',
    ]);
    const unknown: Removed[] = [{ kind: 'verb', id: 'task loop', now: 'fy task spin' }];
    const found = judge([verb('task loop')], [], unknown, table, holds('fy task spin'));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('is not a command of this program');
  });

  test('a removed ROUTE with a command needs no source (nothing prints it: it is a 404); with "nothing: why" the sentence must stand in a source', () => {
    const removed: Removed[] = [{ kind: 'route', id: 'GET /v1/old', now: 'fy task show <id>' }];
    expect(judge([route('GET /v1/old')], [], removed, table, holds())).toEqual([]);
    const said: Removed[] = [{ kind: 'route', id: 'GET /v1/old', now: 'nothing: the old app was the only one' }];
    const found = judge([route('GET /v1/old')], [], said, table, holds());
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('no source of the program holds the sentence');
  });

  test('a removed line for something the program still has, or never had, is red', () => {
    expect(
      judge(
        [verb('task move')],
        [verb('task move')],
        [{ kind: 'verb', id: 'task move', now: 'fy task show' }],
        table,
        holds(),
      ),
    ).toEqual([
      'verb "task move" is in config/surface-removed.tsv but the program still has it: remove the line, or take the verb out',
    ]);
    const never = judge([], [], [{ kind: 'verb', id: 'old thing', now: 'fy task show' }], table, holds('fy task show'));
    expect(never).toEqual([
      'verb "old thing" is in config/surface-removed.tsv but was never in config/surface.tsv: remove the line',
    ]);
  });

  test('a flag of the new command that the verb does not have is red: the ferret that types it would fail', () => {
    const t = tableOf('agenda add|--title <text>');
    const removed: Removed[] = [{ kind: 'flag', id: 'agenda add --kind', now: 'fy agenda add --page <file>' }];
    const found = judge([flag('agenda add --kind')], [], removed, t, holds('fy agenda add --page <file>'));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('uses --page, which "agenda add" does not have');
    const ok: Removed[] = [{ kind: 'flag', id: 'agenda add --kind', now: 'fy agenda add --title <text>' }];
    expect(judge([flag('agenda add --kind')], [], ok, t, holds('fy agenda add --title <text>'))).toEqual([]);
  });

  test('a row deleted by hand from the list together with its verb is still red, by the oldest copy of the list', () => {
    const found = judge([verb('task move')], [verb('task move')], [], table, holds(), [
      verb('task loop'),
      verb('task move'),
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('verb "task loop" is gone from the program');
  });

  test('a round that takes one verb out and brings one in: the removed line is still of a row the list knows', () => {
    const removed: Removed[] = [{ kind: 'verb', id: 'task loop', now: 'fy task move <id> work' }];
    const list = [verb('task loop'), verb('task move')];
    const found = judge(list, [verb('task move'), verb('task show')], removed, table, holds('fy task move <id> work'));
    expect(found).toEqual([
      'verb "task show" is new and config/surface.tsv does not know it: run bun scripts/validate/surface.ts --write',
    ]);
  });

  test('the oldest committed copy of the list is read from the commit that added it', () => {
    const calls: string[][] = [];
    const run = (args: readonly string[]): string => {
      calls.push([...args]);
      return args[0] === 'log' ? 'bbb\naaa\n' : '# head\nkind\tid\nverb\ttask loop\n';
    };
    expect(originalList(run)).toEqual([{ kind: 'verb', id: 'task loop' }]);
    expect(calls[1]).toEqual(['show', 'aaa:config/surface.tsv']);
    expect(originalList(() => '')).toEqual([]);
  });

  test('a verb of a later round deleted with its row: the list of the base still has it, so it is red', () => {
    const run = (args: readonly string[]): string => {
      if (args[0] === 'rev-parse') return 'abc\n';
      if (args[0] === 'show' && args[1] === 'origin/rebuild/5.0-after:config/surface.tsv')
        return '# h\nkind\tid\nverb\ttask move\nverb\ttask later\n';
      if (args[0] === 'log') return 'aaa\n';
      return '# h\nkind\tid\nverb\ttask move\n';
    };
    const against = baseListOf(run, undefined);
    expect(against.problem).toBeUndefined();
    const found = judge([verb('task move')], [verb('task move')], [], table, holds(), against.rows);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('verb "task later" is gone from the program');
  });

  test('a base that is named and not in this clone is red with a sentence; an unnamed one falls back to the first copy', () => {
    const none = (args: readonly string[]): string =>
      args[0] === 'log' ? 'aaa\n' : args[0] === 'show' ? '# h\nkind\tid\nverb\ttask move\n' : '';
    expect(baseListOf(none, 'origin/gone').problem).toContain('the base origin/gone is not in this clone');
    expect(baseListOf(none, undefined).problem).toBeUndefined();
    expect(baseListOf(none, undefined).rows).toEqual([{ kind: 'verb', id: 'task move' }]);
  });

  test('where the base has no list yet (its first landing), the first commit of the list stands in', () => {
    const run = (args: readonly string[]): string =>
      args[0] === 'rev-parse'
        ? 'abc\n'
        : args[0] === 'log'
          ? 'aaa\n'
          : args[1] === 'aaa:config/surface.tsv'
            ? '# h\nkind\tid\nverb\ttask loop\n'
            : '';
    expect(baseListOf(run, 'origin/x').rows).toEqual([{ kind: 'verb', id: 'task loop' }]);
  });

  test('a new verb the base list does not know is red until the list is written again', () => {
    const found = judge([verb('task move')], [verb('task move'), verb('task show')], [], table, holds());
    expect(found).toEqual([
      'verb "task show" is new and config/surface.tsv does not know it: run bun scripts/validate/surface.ts --write',
    ]);
  });
});

describe('something may go with nothing in its place, and says why in one sentence', () => {
  const table = tableOf('task move');
  test('a "nothing:" line needs a sentence, and the program must hold it; no command is looked for', () => {
    const removed: Removed[] = [
      { kind: 'route', id: 'GET /v1/old', now: 'nothing: the old app was the only one that asked' },
    ];
    expect(judge([route('GET /v1/old')], [], removed, table, holds('the old app was the only one that asked'))).toEqual(
      [],
    );
    expect(judge([route('GET /v1/old')], [], removed, table, holds())).toHaveLength(1);
    const bare: Removed[] = [{ kind: 'route', id: 'GET /v1/old', now: 'nothing:' }];
    expect(judge([route('GET /v1/old')], [], bare, table, holds())[0]).toContain(
      'nothing in its place and no sentence',
    );
    expect(sentenceOf('nothing: gone for good')).toBe('gone for good');
    expect(sentenceOf('fy task move <id>')).toBe('fy task move <id>');
  });
});

describe('a verb that goes takes its flags along, and a refusal built from what was typed holds its line', () => {
  test('the line of the verb stands for every flag row under its words, and for no other verb', () => {
    const removed: Removed[] = [{ kind: 'verb', id: 'task loop', now: 'fy task move <id> work' }];
    expect(carriedByVerb(removed, flag('task loop --why'))).toBe(true);
    expect(carriedByVerb(removed, flag('task loopy --why'))).toBe(false);
    expect(carriedByVerb(removed, verb('task loop show'))).toBe(false);
    expect(carriedByVerb(removed, flag('task loop show --why'))).toBe(false);
    const found = judge(
      [verb('task loop'), flag('task loop --why'), flag('task loop --said')],
      [],
      removed,
      tableOf('task move'),
      holds(),
    );
    expect(found).toEqual([]);
  });

  test('a command is held when every word of it that is no placeholder was printed, in any order of the rest', () => {
    expect(printsLine("Try: fy agenda add --file - <<'E'\nbody\nE", "fy agenda add --file - <<'E'")).toBe(true);
    expect(printsLine('type fy task move 7 work now.', 'fy task move <id> work')).toBe(true);
    expect(printsLine('type fy task show 7', 'fy task move <id> work')).toBe(false);
    expect(printsLine('there is nothing to type: gone for good.', 'nothing: gone for good')).toBe(true);
  });
});

/**
 * What a person who still knows the old word types: the old words, a task where the new command wants one, every flag the new command
 * names with a value, and (for a flag row) the gone flag with a value. A refusal is built from what was typed, so only these words can come back.
 */
const typedFor = (row: Removed, words: readonly string[]): readonly string[] => {
  const tokens = row.now
    .trim()
    .replace(/^fy\s+/u, '')
    .split(/\s+/u);
  const placeholder = (token: string): boolean => token.includes('<') || token.includes('[');
  const flags: string[] = [];
  let positionals = 0;
  let skip = false;
  tokens.forEach((token, index) => {
    if (skip) {
      skip = false;
      return;
    }
    if (token.startsWith('--') || (token.startsWith('-') && token.length > 1)) {
      const value = tokens[index + 1];
      const takes = value !== undefined && !(value.startsWith('--') || (value.startsWith('-') && value.length > 1));
      flags.push(token, takes && !placeholder(value) ? value : 'x');
      skip = takes;
    } else if (placeholder(token)) positionals += 1;
  });
  const old = row.kind === 'verb' ? words : words.slice(0, -1);
  const gone = row.kind === 'verb' ? [] : [words.at(-1) ?? '', 'x'];
  const given = Array.from({ length: positionals }, (_, index) => (index === 0 ? 'F12' : 'x'));
  return [...old, ...given, ...flags, ...gone];
};

describe('the refusal itself: every removed verb and flag, typed through the real parser of fy', () => {
  test('each ends not 0 and prints what its line says', async () => {
    const failures: string[] = [];
    for (const row of readRemoved(root)) {
      if (row.kind === 'route' || carriedByVerb(readRemoved(root), row)) continue;
      const words = row.id.split(' ');
      // Typed as the old word alone, and as it with the flags the new command names: a refusal built from what was typed may need either.
      const attempts = [
        [
          ...words.slice(0, row.kind === 'verb' ? words.length : -1),
          ...(row.kind === 'verb' ? [] : [words.at(-1) ?? '', 'x']),
        ],
        typedFor(row, words),
      ];
      const tried: string[] = [];
      let ok = false;
      for (const argv of attempts) {
        const { world, io } = fakeWorld({ registry });
        const code = await runFy(argv, world);
        const said = `${io.stdout()}${io.stderr()}`;
        if (code === 0) {
          // A word that still runs is a failure at once, whatever another try says.
          tried.push('still ENDS 0 when typed');
          ok = false;
          break;
        }
        if (code === 2 && printsLine(said, row.now)) ok = true;
        else tried.push(code === 2 ? 'refused but did not print the line' : `ended ${code}, not 2`);
      }
      if (!ok)
        failures.push(
          `${row.kind} "${row.id}": ${tried.join('; ')} (every refusal of an old word ends 2 and prints "${sentenceOf(row.now)}")`,
        );
    }
    expect(failures).toEqual([]);
  });
});

describe('the program, against the committed base list', () => {
  test('every row the base list holds is still there or is removed with the whole new command; nothing is new', () => {
    const { table, rows } = currentSurface(routesOfSnapshot(root));
    const against = baseListOf(git, process.env.FY_CHECK_BASE || undefined);
    expect(against.problem).toBeUndefined();
    const found = judge(readBase(root), rows, readRemoved(root), table, sourcesHold(git), against.rows);
    expect(found).toEqual([]);
  });
});
