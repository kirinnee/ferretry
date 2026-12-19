import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { ApprovalAsk, RegisterOp } from '../../../../contract/index.ts';
import {
  createRegisterTable,
  newerVersion,
  parseSavedRegisters,
  savedRegisters,
} from '../../../../daemon/lib/tail/registers.ts';

const at = instantFromEpochMs(1_000);
const turn = (state: 'working' | 'idle', turnId?: string): RegisterOp => ({
  register: 'turn',
  value: { state, since: at, ...(turnId === undefined ? {} : { turnId }) },
});
const ask = (id: string, summary = 'run ls'): ApprovalAsk => ({
  id,
  kind: 'command',
  summary,
  options: ['accept', 'decline'],
});

describe('registers', () => {
  test('a register starts absent and takes version (boot, 1) on its first write, then counts its own changes', () => {
    const table = createRegisterTable('boot-a');
    expect(table.snapshot()).toEqual({});

    expect(table.apply([turn('working', 't1')])).toEqual(['turn']);
    expect(table.apply([turn('idle')])).toEqual(['turn']);
    expect(table.apply([{ register: 'usage', value: { inputTokens: 3, at } }])).toEqual(['usage']);

    const snapshot = table.snapshot();
    expect(snapshot.turn?.version).toEqual({ boot: 'boot-a', n: 2 });
    expect(snapshot.turn?.value.state).toBe('idle');
    expect(snapshot.usage?.version).toEqual({ boot: 'boot-a', n: 1 });
  });

  test('writing the value a register already holds changes nothing and bumps no version', () => {
    const table = createRegisterTable('b');
    table.apply([turn('working', 't1')]);
    expect(table.apply([turn('working', 't1')])).toEqual([]);
    expect(table.snapshot().turn?.version.n).toBe(1);
  });

  test('approvals: an ask is added, replaced by its id, and removed by it', () => {
    const table = createRegisterTable('b');
    expect(table.apply([{ register: 'approvals', upsert: ask('a') }])).toEqual(['approvals']);
    table.apply([{ register: 'approvals', upsert: ask('b') }]);
    table.apply([{ register: 'approvals', upsert: ask('a', 'run rm') }]);
    expect(table.snapshot().approvals?.value.map(a => [a.id, a.summary])).toEqual([
      ['a', 'run rm'],
      ['b', 'run ls'],
    ]);

    expect(table.apply([{ register: 'approvals', remove: 'a' }])).toEqual(['approvals']);
    expect(table.apply([{ register: 'approvals', remove: 'zzz' }])).toEqual([]);
    expect(table.apply([{ register: 'approvals', upsert: ask('b'), remove: 'zzz' }])).toEqual([]);
    expect(table.snapshot().approvals?.value.map(a => a.id)).toEqual(['b']);
  });

  test('partial holds the whole text, or null once its record exists', () => {
    const table = createRegisterTable('b');
    table.apply([{ register: 'partial', value: { recordId: 'r1', text: 'hel' } }]);
    expect(table.snapshot().partial?.value).toEqual({ recordId: 'r1', text: 'hel' });
    expect(table.apply([{ register: 'partial', value: null }])).toEqual(['partial']);
    expect(table.snapshot().partial?.value).toBeNull();
  });

  test('a new boot starts from the saved values, every one re-stamped (boot, 1); a half-written partial is dropped', () => {
    // Arrange
    const old = createRegisterTable('boot-a');
    old.apply([
      turn('working', 't1'),
      turn('idle'),
      { register: 'partial', value: { recordId: 'r', text: 'half' } },
      { register: 'approvals', upsert: ask('a') },
      { register: 'usage', value: { outputTokens: 9, at } },
    ]);
    const saved = parseSavedRegisters(savedRegisters(old.snapshot()));

    // Act
    const table = createRegisterTable('boot-b', saved);
    const snapshot = table.snapshot();

    // Assert
    expect(snapshot.turn).toEqual({ version: { boot: 'boot-b', n: 1 }, value: { state: 'idle', since: at } });
    expect(snapshot.approvals?.version).toEqual({ boot: 'boot-b', n: 1 });
    expect(snapshot.approvals?.value.map(a => a.id)).toEqual(['a']);
    expect(snapshot.usage?.version).toEqual({ boot: 'boot-b', n: 1 });
    expect(snapshot.partial).toBeUndefined();
    expect(table.apply([turn('working', 't2')])).toEqual(['turn']);
    expect(table.snapshot().turn?.version).toEqual({ boot: 'boot-b', n: 2 });
  });

  test('saved text that is not a snapshot restores nothing and never throws', () => {
    expect(parseSavedRegisters('not json')).toEqual({});
    expect(parseSavedRegisters('{"turn":{"version":{"boot":1},"value":3}}')).toEqual({});
    expect(parseSavedRegisters('{}')).toEqual({});
  });

  test('a version is newer when its boot differs (a snapshot replaces) or its count is higher in the same boot', () => {
    expect(newerVersion({ boot: 'b', n: 3 }, { boot: 'b', n: 2 })).toBe(true);
    expect(newerVersion({ boot: 'b', n: 2 }, { boot: 'b', n: 2 })).toBe(false);
    expect(newerVersion({ boot: 'b', n: 1 }, { boot: 'b', n: 2 })).toBe(false);
    expect(newerVersion({ boot: 'new', n: 1 }, { boot: 'old', n: 99 })).toBe(true);
  });
});
