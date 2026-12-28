import { execFileSync } from 'node:child_process';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  baseKeys,
  byHandOf,
  currentKeys,
  handFindings,
  judge,
  keysOf,
  LIST,
  readList,
  readRemoved,
  stands,
} from './browser-keys.ts';

const root = join(import.meta.dir, '..', '..');

describe('the names a browser keeps a choice under are a list that only grows', () => {
  test('a name read from localKey calls, a constant owner and a whole typed text', () => {
    const text = [
      "const OWNER = 'board';",
      "const a = localKey(OWNER, 'item-work-index');",
      "const b = localKey(APP_OWNER, 'theme');",
      "const c = localKey('usage', 'pack-how', daemon);",
      "const d = 'fy:app:trail';",
      'const e = localKey(owner, name, key);',
      'const f = localKey(props.owner, name);',
      "const k = 'fy-board-view-v1'; const cls = 'fy-a2m__cap'; const tag = 'fy-quiet';",
      "localStorage.setItem('fy.start.v1', x); localStorage.getItem(CARRIER); localStorage.getItem(`${NUDGE}${id}`); sessionStorage.removeItem('fy-theme-v1:');",
      "const db = databaseName('access'); const dbw = databaseName(who);",
    ].join('\n');
    const global = new Map([
      ['CARRIER', new Set(['fy-carrier-preference-v1'])],
      ['NUDGE', new Set(['fy-passkey-nudge-dismissed-v1'])],
    ]);
    expect([...keysOf('x.ts', text, global)].sort()).toEqual([
      'fy-carrier-preference-v1',
      'fy-passkey-nudge-dismissed-v1',
      'fy-theme-v1',
      'fy.start.v1',
      'fy:?:? (x.ts)',
      'fy:app:theme',
      'fy:app:trail',
      'fy:board:item-work-index',
      'fy:usage:pack-how',
      'idb:fy-? (x.ts)',
      'idb:fy-access',
    ]);
    // a text that only looks like a name (a CSS class, a tag) is not one: it is not handed to a store
    expect(keysOf('x.tsx', "const cls = 'fy-machine-rtt'")).toEqual([]);
  });

  test('a name gone with no line is red; a line that says where it went makes it green; a line with no sentence is red', () => {
    const base = ['fy:app:theme', 'fy:app:density'];
    expect(judge(base, base, ['fy:app:theme'], [])[0]).toContain('"fy:app:density" is gone from the program');
    expect(judge(base, base, ['fy:app:theme'], [{ key: 'fy:app:density', now: 'moved to fy:app:spacing' }])).toEqual(
      [],
    );
    expect(judge(base, base, ['fy:app:theme'], [{ key: 'fy:app:density', now: ' ' }])[0]).toContain('with no sentence');
  });

  test('a list edited by hand cannot hide it: the base of the change still has the name', () => {
    expect(judge(['fy:app:theme', 'fy:app:density'], ['fy:app:theme'], ['fy:app:theme'], [])).toHaveLength(1);
  });

  test('a line for a name still there or never there is red; a new name is red until the list is written', () => {
    expect(judge(['fy:a:b'], ['fy:a:b'], ['fy:a:b'], [{ key: 'fy:a:b', now: 'x' }])[0]).toContain('still has it');
    expect(judge([], [], [], [{ key: 'fy:a:c', now: 'x' }])[0]).toContain('was never in');
    expect(judge(['fy:a:b'], ['fy:a:b'], ['fy:a:b', 'fy:a:new'], [])[0]).toContain('is new and');
  });

  test('a named base that is not in this clone is red with a sentence; the first copy stands in where the base has no list', () => {
    const run = (args: readonly string[]): string =>
      args[0] === 'log' ? 'aaa\n' : args[0] === 'show' ? '# h\nkey\nfy:a:b\n' : '';
    expect(baseKeys(run, 'origin/gone').problem).toContain('the base origin/gone is not in this clone');
    expect(baseKeys(run, undefined).keys).toEqual(['fy:a:b']);
  });
});

describe('names put in by hand, for the ones that reach the store through a wrapper', () => {
  const rows = byHandOf('# h\nkey\tfile\thow\nfy-machine-rtt\ta.ts\tthrough the rtt store\n');
  test('a row that still stands in its file is green; a rename, a missing file or a row with no how is red', () => {
    expect(handFindings(rows, () => "export const KEY = 'fy-machine-rtt';")).toEqual([]);
    expect(handFindings(rows, () => "export const KEY = 'fy-machine-latency';")[0]).toContain(
      'no longer stands in a.ts',
    );
    // a name only made LONGER is another name: the old one no longer stands
    expect(handFindings(rows, () => "export const KEY = 'fy-machine-rtt-v2';")[0]).toContain(
      'no longer stands in a.ts',
    );
    expect(stands('`fy.pulls.viewed.${scope}`', 'fy.pulls.viewed')).toBe(true);
    expect(stands("'fy.pulls.viewed2'", 'fy.pulls.viewed')).toBe(false);
    expect(handFindings(rows, () => undefined)[0]).toContain('which is not there');
    expect(handFindings(byHandOf('fy-x\ta.ts\t \n'), () => 'fy-x')[0]).toContain('says not how');
  });
});

describe('the program, against the list', () => {
  test('every name the sources keep is in the list, and none went without a line', () => {
    const current = currentKeys(root);
    expect(current.length).toBeGreaterThan(30);
    const git = (args: readonly string[]): string => {
      try {
        return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
      } catch {
        return '';
      }
    };
    const against = baseKeys(git, process.env.FY_CHECK_BASE || undefined);
    expect(against.problem).toBeUndefined();
    expect(judge(against.keys, readList(root), current, readRemoved(root))).toEqual([]);
    expect(LIST).toBe('config/browser-keys.tsv');
  });
});
