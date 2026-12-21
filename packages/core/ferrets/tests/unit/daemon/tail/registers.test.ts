import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { ApprovalAsk, RegisterOp } from '../../../../contract/index.ts';
import {
  type RegisterTable,
  createRegisterTable,
  newerVersion,
  parseSavedRegisters,
  savedRegisters,
} from '../../../../daemon/lib/tail/registers.ts';

const at = instantFromEpochMs(1_000);
/** The arrival time the older tests use: after every `since` they write. */
const arrived = instantFromEpochMs(2_000);
const apply = (table: RegisterTable, ops: readonly RegisterOp[], arrival = arrived) => table.apply(ops, arrival);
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

    expect(apply(table, [turn('working', 't1')])).toEqual(['turn']);
    expect(apply(table, [turn('idle')])).toEqual(['turn']);
    expect(apply(table, [{ register: 'usage', value: { inputTokens: 3, at } }])).toEqual(['usage']);

    const snapshot = table.snapshot();
    expect(snapshot.turn?.version).toEqual({ boot: 'boot-a', n: 2 });
    expect(snapshot.turn?.value.state).toBe('idle');
    expect(snapshot.usage?.version).toEqual({ boot: 'boot-a', n: 1 });
  });

  test('writing the value a register already holds changes nothing and bumps no version', () => {
    const table = createRegisterTable('b');
    apply(table, [turn('working', 't1')]);
    expect(apply(table, [turn('working', 't1')])).toEqual([]);
    expect(table.snapshot().turn?.version.n).toBe(1);
  });

  test('approvals: an ask is added, replaced by its id, and removed by it', () => {
    const table = createRegisterTable('b');
    expect(apply(table, [{ register: 'approvals', upsert: ask('a') }])).toEqual(['approvals']);
    apply(table, [{ register: 'approvals', upsert: ask('b') }]);
    apply(table, [{ register: 'approvals', upsert: ask('a', 'run rm') }]);
    expect(table.snapshot().approvals?.value.map(a => [a.id, a.summary])).toEqual([
      ['a', 'run rm'],
      ['b', 'run ls'],
    ]);

    expect(apply(table, [{ register: 'approvals', remove: 'a' }])).toEqual(['approvals']);
    expect(apply(table, [{ register: 'approvals', remove: 'zzz' }])).toEqual([]);
    expect(apply(table, [{ register: 'approvals', upsert: ask('b'), remove: 'zzz' }])).toEqual([]);
    expect(table.snapshot().approvals?.value.map(a => a.id)).toEqual(['b']);
  });

  test('partial holds the whole text, or null once its record exists', () => {
    const table = createRegisterTable('b');
    apply(table, [{ register: 'partial', value: { recordId: 'r1', text: 'hel' } }]);
    expect(table.snapshot().partial?.value).toEqual({ recordId: 'r1', text: 'hel' });
    expect(apply(table, [{ register: 'partial', value: null }])).toEqual(['partial']);
    expect(table.snapshot().partial?.value).toBeNull();
  });

  test('a new boot starts from the saved values, every one re-stamped (boot, 1); a half-written partial is dropped', () => {
    // Arrange
    const old = createRegisterTable('boot-a');
    apply(old, [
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
    expect(apply(table, [turn('working', 't2')])).toEqual(['turn']);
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

/** Seconds after a fixed minute: the times the order rule is read in (3:41:12 is `sec(12)`). */
const sec = (n: number) => instantFromEpochMs(1_000_000 + n * 1_000);
const turnAt = (state: 'working' | 'idle' | 'waiting_approval', since: number, turnId?: string): RegisterOp => ({
  register: 'turn',
  value: { state, since: sec(since), ...(turnId === undefined ? {} : { turnId }) },
});

describe('the order rule: a turn never goes back in time', () => {
  test('a file line written before a look, read after it, is dropped', () => {
    // Arrange: working from 3:41:10, then an idle look at 3:41:12
    const table = createRegisterTable('b');
    apply(table, [turnAt('working', 10)], sec(10));
    apply(table, [turnAt('idle', 12)], sec(12));

    // Act: a line stamped 3:41:11 is read at 3:41:15
    const changed = apply(table, [turnAt('working', 11)], sec(15));

    // Assert
    expect(changed).toEqual([]);
    expect(table.snapshot().turn?.value).toEqual({ state: 'idle', since: sec(12) });
  });

  test('a newer line makes the ferret working again, and its own time is the new since', () => {
    const table = createRegisterTable('b');
    apply(table, [turnAt('idle', 12)], sec(12));

    expect(apply(table, [turnAt('working', 20, 't2')], sec(20))).toEqual(['turn']);
    expect(table.snapshot().turn?.value).toEqual({ state: 'working', since: sec(20), turnId: 't2' });
  });

  test('evidence that repeats the state moves only the evidence time: no change, no version, since stays', () => {
    // Arrange: idle since 3:41:12, then the same idle seen again at 3:41:40
    const table = createRegisterTable('b');
    apply(table, [turnAt('idle', 12)], sec(12));
    const before = table.snapshot().turn;

    // Act
    const again = apply(table, [turnAt('idle', 40)], sec(40));
    const late = apply(table, [turnAt('working', 15)], sec(41));

    // Assert: the late line stamped 3:41:15 is older than the evidence of 3:41:40, so it changes nothing
    expect(again).toEqual([]);
    expect(late).toEqual([]);
    expect(table.snapshot().turn).toEqual(before);
    expect(table.snapshot().turn?.value.since).toBe(sec(12));
    // and a line after the evidence still counts
    expect(apply(table, [turnAt('working', 50)], sec(50))).toEqual(['turn']);
    expect(table.snapshot().turn?.value.since).toBe(sec(50));
  });

  test('a stamp later than the arrival counts as the arrival, so a clock running ahead cannot freeze the turn', () => {
    const table = createRegisterTable('b');

    // Act: a stamp a minute ahead of its arrival
    apply(table, [turnAt('working', 80)], sec(20));
    expect(table.snapshot().turn?.value.since).toBe(sec(20));

    // Assert: the next real line (3:41:25) is still newer than what was held
    expect(apply(table, [turnAt('idle', 25)], sec(25))).toEqual(['turn']);
    expect(table.snapshot().turn?.value).toEqual({ state: 'idle', since: sec(25) });
  });

  test('a tie goes to the later arrival', () => {
    const table = createRegisterTable('b');
    apply(table, [turnAt('working', 10)], sec(10));

    expect(apply(table, [turnAt('idle', 10)], sec(10))).toEqual(['turn']);
    expect(table.snapshot().turn?.value.state).toBe('idle');
  });

  test('a new turn id in the same state is a change, not a repeat', () => {
    const table = createRegisterTable('b');
    apply(table, [turnAt('working', 10, 't1')], sec(10));

    expect(apply(table, [turnAt('working', 20, 't2')], sec(20))).toEqual(['turn']);
    expect(table.snapshot().turn?.value.turnId).toBe('t2');
  });

  test('a new boot does not lift the rule: the restored since is the evidence time', () => {
    // Arrange
    const old = createRegisterTable('boot-a');
    apply(old, [turnAt('idle', 12)], sec(12));
    const table = createRegisterTable('boot-b', parseSavedRegisters(savedRegisters(old.snapshot())));

    // Act
    const late = apply(table, [turnAt('working', 11)], sec(50));

    // Assert
    expect(late).toEqual([]);
    expect(table.snapshot().turn?.value).toEqual({ state: 'idle', since: sec(12) });
    expect(apply(table, [turnAt('working', 13)], sec(51))).toEqual(['turn']);
  });

  test('waiting_approval follows the same rule', () => {
    const table = createRegisterTable('b');
    apply(table, [turnAt('idle', 30)], sec(30));

    expect(apply(table, [turnAt('waiting_approval', 20)], sec(31))).toEqual([]);
    expect(apply(table, [turnAt('waiting_approval', 35)], sec(35))).toEqual(['turn']);
    // the next look that ends it (newer) wins over the approval
    expect(apply(table, [turnAt('working', 36)], sec(36))).toEqual(['turn']);
    expect(table.snapshot().turn?.value.state).toBe('working');
  });

  test('a fork keeps the evidence time and moves it on its own: the original is not touched until the fork is taken', () => {
    const table = createRegisterTable('b');
    apply(table, [turnAt('idle', 12)], sec(12));
    const staged = table.fork();
    apply(staged, [turnAt('idle', 40)], sec(40));

    expect(apply(staged, [turnAt('working', 20)], sec(41))).toEqual([]);
    expect(apply(table, [turnAt('working', 20)], sec(41))).toEqual(['turn']);
  });

  test('registers other than the turn ignore the arrival', () => {
    const table = createRegisterTable('b');
    expect(apply(table, [{ register: 'usage', value: { inputTokens: 1, at: sec(99) } }], sec(1))).toEqual(['usage']);
  });
});
