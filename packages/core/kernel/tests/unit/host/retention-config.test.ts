import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import {
  RETENTION_DEFAULTS,
  RetentionConfigFile,
  RetentionYamlSchema,
  retentionLoosens,
  retentionRule,
  ruleOf,
} from '../../../contract/index.ts';

const parse = (input: unknown) => RetentionYamlSchema.safeParse(input);
const file = (kinds: Record<string, unknown>) => RetentionYamlSchema.parse({ format: 1, kinds });

describe('retention.yaml', () => {
  test('an empty file keeps every default: ferrets archive after 72 h, nothing is ever deleted', () => {
    const empty = RetentionYamlSchema.parse({});
    expect(ruleOf(empty, 'ferret')).toEqual({ archiveAfter: '72h', deleteAfter: 'off' });
    expect(ruleOf(empty, 'task')).toEqual({ archiveAfter: '7d', deleteAfter: 'off' });
    expect(ruleOf(empty, 'ask')).toEqual({ archiveAfter: '7d', deleteAfter: 'off' });
    for (const kind of Object.keys(RETENTION_DEFAULTS)) expect(ruleOf(empty, kind).deleteAfter).toBe('off');
  });

  test('a kind nobody listed is never touched until the owner names it', () => {
    expect(ruleOf(undefined, 'plugin-made')).toEqual({ archiveAfter: 'off', deleteAfter: 'off' });
    expect(retentionRule(undefined, 'plugin-made')).toEqual({});
  });

  test('a request that changes a time can say what holds for every kind, written or not', () => {
    expect(RetentionConfigFile.inForce?.(undefined, {})).toEqual({ kinds: RETENTION_DEFAULTS });
    expect(
      RetentionConfigFile.inForce?.(file({ ferret: { archiveAfter: '24h' }, shed: { archiveAfter: '7d' } }), {}),
    ).toEqual({
      kinds: {
        ...RETENTION_DEFAULTS,
        ferret: { archiveAfter: '24h', deleteAfter: 'off' },
        shed: { archiveAfter: '7d', deleteAfter: 'off' },
      },
    });
  });

  test('ages are whole hours or days from 1h to 365d, or off', () => {
    expect(parse({ kinds: { ferret: { archiveAfter: '72h' } } }).success).toBe(true);
    expect(parse({ kinds: { ferret: { archiveAfter: '7d' } } }).success).toBe(true);
    for (const bad of ['0h', '1.5d', '72', '400d', '9000h', 'soon', '-3h', '']) {
      expect(parse({ kinds: { ferret: { archiveAfter: bad } } }).success).toBe(false);
    }
  });

  test('durations come out in milliseconds, and off is absent', () => {
    expect(retentionRule(file({ task: { archiveAfter: '72h', deleteAfter: '30d' } }), 'task')).toEqual({
      archiveAfter: milliseconds(72 * 3_600_000),
      deleteAfter: milliseconds(30 * 24 * 3_600_000),
    });
    expect(retentionRule(file({ ferret: { archiveAfter: 'off' } }), 'ferret')).toEqual({});
  });

  test('a ferret follows its deleteAfter like every kind: what comes first is the brake of the kind, not this rule', () => {
    expect(retentionRule(file({ ferret: { archiveAfter: '72h', deleteAfter: '30d' } }), 'ferret')).toEqual({
      archiveAfter: milliseconds(72 * 3_600_000),
      deleteAfter: milliseconds(30 * 24 * 3_600_000),
    });
  });

  test('deleteAfter must be longer than archiveAfter, and needs an archive time', () => {
    expect(parse({ kinds: { ferret: { archiveAfter: '72h', deleteAfter: '72h' } } }).success).toBe(false);
    expect(parse({ kinds: { ferret: { archiveAfter: '72h', deleteAfter: '24h' } } }).success).toBe(false);
    expect(parse({ kinds: { ferret: { archiveAfter: 'off', deleteAfter: '30d' } } }).success).toBe(false);
    expect(parse({ kinds: { ferret: { deleteAfter: '30d' } } }).success).toBe(true); // the default 72h archives first
    expect(parse({ kinds: { ferret: { deleteAfter: '24h' } } }).success).toBe(false);
  });

  test('an unknown key, a bad kind name and an old archive.yaml spelling are refused', () => {
    expect(parse({ kinds: { ferret: { afterHours: 72 } } }).success).toBe(false);
    expect(parse({ afterHours: 72 }).success).toBe(false);
    expect(parse({ kinds: { 'Not A Kind': {} } }).success).toBe(false);
    expect(parse({ format: 2 }).success).toBe(false);
  });
});

describe('what loosens is deleting', () => {
  const none = undefined;
  test('turning deleteAfter on is held; so is shortening it', () => {
    expect(retentionLoosens(none, file({ ferret: { deleteAfter: '30d' } }))).toHaveLength(1);
    expect(retentionLoosens(file({}), file({ ferret: { deleteAfter: '30d' } }))).toHaveLength(1);
    expect(
      retentionLoosens(file({ ferret: { deleteAfter: '60d' } }), file({ ferret: { deleteAfter: '30d' } })),
    ).toHaveLength(1);
  });
  test('for ferrets it says that the owner is told first and that the talk stays; for another kind it does not', () => {
    const stays = "What was said stays on this computer in the agent's own files.";
    const sooner = retentionLoosens(file({ ferret: { deleteAfter: '60d' } }), file({ ferret: { deleteAfter: '30d' } }));
    expect(retentionLoosens(none, file({ ferret: { deleteAfter: '30d' } }))[0]).toEndWith(stays);
    expect(sooner[0]).toEndWith(stays);
    expect(sooner[0]).toContain(
      'First you are told which ones, and nothing goes until 7 days after you said yes there',
    );
    expect(retentionLoosens(none, file({ task: { deleteAfter: '30d' } }))[0]).not.toContain('What was said');
  });
  test('turning it off, lengthening it and any archiveAfter edit are not held', () => {
    expect(
      retentionLoosens(file({ ferret: { deleteAfter: '30d' } }), file({ ferret: { deleteAfter: 'off' } })),
    ).toEqual([]);
    expect(
      retentionLoosens(file({ ferret: { deleteAfter: '30d' } }), file({ ferret: { deleteAfter: '60d' } })),
    ).toEqual([]);
    expect(retentionLoosens(file({}), file({ ferret: { archiveAfter: '24h' } }))).toEqual([]);
    expect(retentionLoosens(none, file({ ferret: { archiveAfter: 'off' } }))).toEqual([]);
  });
  test('the def is retention.yaml, on the configure axis', () => {
    expect(RetentionConfigFile.file).toBe('retention.yaml');
    expect(RetentionConfigFile.axis).toBe('configure');
  });
});
