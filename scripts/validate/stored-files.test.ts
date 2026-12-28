import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { allowedOf, ALLOWED, judge, ledgerNames, LEDGER, spelledIn } from './stored-files.ts';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ledger = ledgerNames(
  'id\tkind\nboard:answers.json\tfile\nboard:boards/*.json\tfile\nupdates:update/latest.json\tfile\nasks:asks.sqlite#ask_objects.x\tcolumn\n',
);
const at = (path: string) => [{ path, file: 'packages/x.ts' }];

describe('a file kept under state/ is a ledger row or an allowed line with its reason', () => {
  test('a file the ledger names is green at ITS place: plugin and path', () => {
    expect(judge(at('state/board/answers.json'), ledger, new Map())).toEqual([]);
    expect(judge(at('state/board/cards/x.json'), ledger, new Map())).toHaveLength(1);
    expect(judge(at('state/board/boards/*.json'), ledger, new Map())).toEqual([]);
    expect(judge(at('state/board/boards/${id}.json'), ledger, new Map())).toEqual([]);
    expect(judge(at('state/update/latest.json'), ledger, new Map())).toEqual([]);
  });

  test('a NEW file with the name of a known one in the wrong folder is red: the name alone makes nothing known', () => {
    const found = judge(at('state/kernel/answers.json'), ledger, new Map());
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('state/kernel/answers.json (spelled in packages/x.ts)');
    expect(judge(at('state/board/boards/deep/x.json'), ledger, new Map())).toHaveLength(1);
  });

  test('a new file with neither a record nor a line is red, with the place that spells it', () => {
    const found = judge(at('state/kernel/new.json'), ledger, new Map());
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('state/kernel/new.json (spelled in packages/x.ts)');
  });

  test('an allowed line with no reason is red; an allowed line for a file no source spells is red', () => {
    expect(judge(at('state/kernel/new.json'), ledger, new Map([['state/kernel/new.json', '']]))[0]).toContain(
      'with no reason',
    );
    expect(
      judge(
        at('state/kernel/new.json'),
        ledger,
        new Map([
          ['state/kernel/new.json', 'sealed'],
          ['state/gone.json', 'sealed'],
        ]),
      ),
    ).toEqual([`${ALLOWED} names state/gone.json, which no source spells any more: remove the line`]);
  });

  test('the allowed list and the ledger read from their text', () => {
    expect(allowedOf('# h\npath\treason\nstate/a.json\tsealed\n').get('state/a.json')).toBe('sealed');
    expect(LEDGER).toBe('config/store-schemas.tsv');
  });
});

describe('the program, against the ledger and the allowed list', () => {
  test('every file the sources keep under state/ is covered', () => {
    const root = join(import.meta.dir, '..', '..');
    const git = (args: readonly string[]): string => {
      try {
        return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
      } catch {
        return '';
      }
    };
    const spelled = spelledIn(git);
    expect(spelled.length).toBeGreaterThan(50);
    const found = judge(
      spelled,
      ledgerNames(readFileSync(join(root, LEDGER), 'utf8')),
      allowedOf(readFileSync(join(root, ALLOWED), 'utf8')),
    );
    expect(found).toEqual([]);
  });
});
