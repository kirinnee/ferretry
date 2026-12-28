import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { VerbTable } from '../../packages/cli/src/lib/verbs.ts';
import {
  type Removed,
  type Row,
  currentSurface,
  flagNamesOf,
  judge,
  readBase,
  readRemoved,
  routesOfSnapshot,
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
const entry = (words: string) => ({ words: words.split(' '), line: words, owner: 'shell' });
/** A table that knows these verbs, as the real one resolves them. */
const tableOf = (...verbs: string[]): VerbTable => ({ entries: verbs.map(entry), conflicts: [] });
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

  test('a removed line whose sentence no source of the program holds is red: the ferret is told nothing', () => {
    const removed: Removed[] = [{ kind: 'flag', id: 'task triage --loop', now: 'fy task show <id>' }];
    const found = judge([flag('task triage --loop')], [], removed, table, holds());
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

  test('a new verb the base list does not know is red until the list is written again', () => {
    const found = judge([verb('task move')], [verb('task move'), verb('task show')], [], table, holds());
    expect(found).toEqual([
      'verb "task show" is new and config/surface.tsv does not know it: run bun scripts/validate/surface.ts --write',
    ]);
  });
});

describe('the program, against the committed base list', () => {
  test('every row the base list holds is still there or is removed with the whole new command; nothing is new', () => {
    const { table, rows } = currentSurface(routesOfSnapshot(root));
    const found = judge(readBase(root), rows, readRemoved(root), table, sourcesHold(root, git));
    expect(found).toEqual([]);
  });
});
