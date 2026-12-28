import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import {
  baseChanges,
  baseRecords,
  changesOf,
  CHANGES,
  type Declared,
  declaredNow,
  gitIn,
  judge,
  parseRecord,
  readChanges,
  readRecords,
  recordText,
  sentenceHeldIn,
} from './settings-files.ts';

const root = resolve(import.meta.dir, '..', '..');
const file = (id: string, properties: Record<string, unknown>, required: string[] = []): Declared => ({
  id,
  kind: 'file',
  json: { type: 'object', additionalProperties: false, properties, ...(required.length > 0 ? { required } : {}) },
});
const holds = (...sentences: string[]) => ({ held: (sentence: string): boolean => sentences.includes(sentence) });
const before = file('voice.yaml', { model: { type: 'string' }, speed: { type: 'integer', maximum: 10 } });

describe('the breaking gate is red when a settings file a person wrote stops being right', () => {
  const same = (list: readonly Declared[]): readonly Declared[] => list;
  test('a key gone, a value no longer allowed, a new key that must be there, a tighter limit: each is red', () => {
    const cases: [string, Declared][] = [
      ['key gone', file('voice.yaml', { model: { type: 'string' } })],
      [
        'value no longer allowed',
        file('voice.yaml', { model: { type: 'string', enum: ['a'] }, speed: { type: 'integer', maximum: 10 } }),
      ],
      [
        'new required key',
        file(
          'voice.yaml',
          { model: { type: 'string' }, speed: { type: 'integer', maximum: 10 }, mic: { type: 'string' } },
          ['mic'],
        ),
      ],
      ['tighter limit', file('voice.yaml', { model: { type: 'string' }, speed: { type: 'integer', maximum: 5 } })],
    ];
    for (const [name, now] of cases) {
      const found = judge([before], same([now]), [now], [], holds());
      expect(
        found.some(line => line.includes('"voice.yaml"') && line.includes('is not wider than before')),
        name,
      ).toBe(true);
    }
  });

  test('a new optional key, a wider limit, a new settings file: green', () => {
    const wider = file('voice.yaml', {
      model: { type: 'string' },
      speed: { type: 'integer', maximum: 20 },
      mic: { type: 'string' },
    });
    const fresh = file('extra.yaml', { a: { type: 'string' } });
    expect(judge([before], [wider, fresh], [wider, fresh], [], holds())).toEqual([]);
  });

  test('a settings file gone from the program is red; a line that says the new way, held by a source, makes it green', () => {
    const none: Declared[] = [];
    expect(judge([before], none, none, [], holds())[0]).toContain('is gone from the program');
    const line = [{ id: 'voice.yaml', now: 'Use config/speech.yaml instead' }];
    expect(judge([before], none, none, line, holds())[0]).toContain('no source of the program holds the sentence');
    expect(judge([before], none, none, line, holds('Use config/speech.yaml instead'))).toEqual([]);
    expect(judge([before], none, none, [{ id: 'voice.yaml', now: ' ' }], holds())[0]).toContain('with no sentence');
  });

  test('a line the base already has freed its own change and is dead for the next: the same file narrowed a second time with the old line is red', () => {
    const line = [{ id: 'voice.yaml', now: 'Use config/speech.yaml instead' }];
    const later = file('voice.yaml', { model: { type: 'string' } });
    const first = file('voice.yaml', { model: { type: 'string' }, speed: { type: 'integer', maximum: 10 } });
    const wider = file('voice.yaml', { model: { type: 'string' } });
    expect(judge([first], [wider], [wider], line, holds('Use config/speech.yaml instead'))).toEqual([]);
    const red = judge([first], [later], [later], line, holds('Use config/speech.yaml instead'), line);
    expect(red[0]).toContain('add a NEW line');
    const fresh = [{ id: 'voice.yaml', now: 'Use config/speech.yaml and config/mic.yaml instead' }];
    expect(
      judge(
        [first],
        [later],
        [later],
        [...line, ...fresh],
        holds('Use config/speech.yaml and config/mic.yaml instead'),
        line,
      ),
    ).toEqual([]);
  });

  test('a record that is not what the program says is red until --write; a line for a file never there is red', () => {
    const now = file('voice.yaml', {
      model: { type: 'string' },
      speed: { type: 'integer', maximum: 10 },
      mic: { type: 'string' },
    });
    expect(judge([before], [before], [now], [], holds())[0]).toContain(
      'run bun scripts/validate/settings-files.ts --write',
    );
    expect(judge([], [], [], [{ id: 'nothing.yaml', now: 'x' }], holds())[0]).toContain('was never a settings file');
  });

  test('a settings folder whose item-name pattern changes is red', () => {
    const was: Declared = { id: 'mcp', kind: 'collection', name: '^[a-z]+$', json: { type: 'object' } };
    const now: Declared = { ...was, name: '^[a-z]{1,3}$' };
    expect(judge([was], [now], [now], [], holds())[0]).toContain('changed the pattern of its item names');
  });

  test('the lines of the base are read from its tsv; none at the first landing', () => {
    expect(baseChanges(() => '', undefined)).toEqual([]);
    expect(changesOf('# h\nid\tnow\nvoice.yaml\tUse x\n')).toEqual([{ id: 'voice.yaml', now: 'Use x' }]);
  });

  test('a record parses back to what it was written from', () => {
    expect(parseRecord(recordText(before))).toEqual(before);
    expect(parseRecord('not json')).toBeUndefined();
  });

  test('the records of the base: a named base that is not in this clone is red with a sentence; the first copy stands in at the first landing', () => {
    const run = (args: readonly string[]): string => {
      if (args[0] === 'ls-tree') return 'config/settings-files/voice.yaml.json\n';
      if (args[0] === 'show') return recordText(before);
      if (args[0] === 'log') return 'aaa\n';
      return '';
    };
    expect(baseRecords(run, 'origin/gone').problem).toContain('the base origin/gone is not in this clone');
    expect(baseRecords(run, undefined).rows).toEqual([before]);
  });
});

describe('the program, against the committed records', () => {
  test('every settings file the manifests declare has its record and none is narrower than the base; the count is the 64 of the landed 22 or more', async () => {
    const now = await declaredNow(root);
    expect(now.length).toBeGreaterThanOrEqual(64);
    // The BASE of the change, never the branch's own records: a record deleted with its settings file must stay red.
    const git = gitIn(root);
    const named = process.env.FY_CHECK_BASE || undefined;
    const against = baseRecords(git, named);
    expect(against.problem).toBeUndefined();
    const found = judge(
      against.rows,
      readRecords(root),
      now,
      readChanges(root),
      { held: sentenceHeldIn(git) },
      baseChanges(git, named),
    );
    expect(found).toEqual([]);
    expect(CHANGES).toBe('config/settings-changes.tsv');
  });
});
