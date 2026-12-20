import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import type { CauseRecord } from '../../../../contract/causes.ts';
import { FerretCauseFiles, FerretOwnerStopFiles } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import {
  CAUSES_KEPT_LINES,
  CAUSES_MAX_BYTES,
  stateCauseStore,
} from '../../../../daemon/adapters/causes/state-cause-store.ts';

const record: CauseRecord = { at: T0, act: 'stop', actor: { kind: 'owner' }, reason: 'enough', bootId: 'boot-1' };

interface Calls {
  appended: { file: unknown; entry: unknown; name: unknown }[];
  written: { file: unknown; value: unknown; name: unknown }[];
  removed: { file: unknown; name: unknown }[];
}

/** A state port that lands each append at `landed` and reads `lines` back, and keeps what was written. */
function fakeState(options: {
  landed?: { offset: number; length: number };
  lines?: readonly CauseRecord[];
  held?: unknown;
  failWrite?: boolean;
  /** The lines the state port could not check. */
  unreadable?: number;
  /** No cause file at all. */
  absent?: boolean;
}) {
  const calls: Calls = { appended: [], written: [], removed: [] };
  const state = {
    append: async (file: unknown, entry: unknown, name: unknown) => {
      calls.appended.push({ file, entry, name });
      return options.landed ?? { offset: 0, length: 1 };
    },
    tail: async (file: unknown, tail: { maxBytes: number; name: string }) => {
      expect(file).toBe(FerretCauseFiles);
      expect(tail.name).toBe('fern');
      expect(tail.maxBytes).toBeGreaterThanOrEqual(CAUSES_MAX_BYTES);
      return { records: options.lines ?? [record], unreadable: options.unreadable ?? 1 };
    },
    checkedRecords: async (file: unknown, optionsRead: { maxBytes: number; name: string }) => {
      expect(file).toBe(FerretCauseFiles);
      expect(optionsRead.name).toBe('fern');
      expect(optionsRead.maxBytes).toBeGreaterThanOrEqual(CAUSES_MAX_BYTES);
      return {
        ok: true,
        value:
          options.absent === true
            ? undefined
            : { records: options.lines ?? [record], unreadable: options.unreadable ?? 1 },
      };
    },
    read: async (file: unknown, name: unknown) => {
      expect(file).toBe(FerretOwnerStopFiles);
      expect(name).toBe('fern');
      return options.held;
    },
    write: async (file: unknown, value: unknown, name: unknown) => {
      calls.written.push({ file, value, name });
      if (options.failWrite === true && file === FerretCauseFiles) throw new Error('read-only');
    },
    remove: async (file: unknown, name: unknown) => void calls.removed.push({ file, name }),
  } as unknown as Parameters<typeof stateCauseStore>[0] & StatePort;
  return { calls, store: stateCauseStore(state) };
}

describe('stateCauseStore', () => {
  test('should append one line to the ferret own causes file, and read its checked lines back in order', async () => {
    // Arrange
    const f = fakeState({});

    // Act
    await f.store.append(ferretId('fern'), record);
    const read = await f.store.read(ferretId('fern'));

    // Assert
    expect(f.calls.appended).toEqual([{ file: FerretCauseFiles, entry: record, name: 'fern' }]);
    expect(f.calls.written).toEqual([]);
    expect(read).toEqual([record]);
  });

  test('should tell a ferret with no cause file from one whose lines are unreadable, and count what did not check', async () => {
    // Arrange / Act / Assert
    expect(await fakeState({ absent: true }).store.checked(ferretId('fern'))).toEqual({ kind: 'absent' });
    expect(await fakeState({ unreadable: 2 }).store.checked(ferretId('fern'))).toEqual({
      kind: 'read',
      records: [record],
      unreadable: 2,
    });
    expect(await fakeState({ lines: [], unreadable: 0 }).store.checked(ferretId('fern'))).toEqual({
      kind: 'read',
      records: [],
      unreadable: 0,
    });
  });

  test('should cut the log back to its latest lines once an append takes it past its size', async () => {
    // Arrange
    const lines = Array.from({ length: 500 }, (_, at) => ({ ...record, reason: `line ${at}` }));
    const f = fakeState({ landed: { offset: CAUSES_MAX_BYTES, length: 200 }, lines });

    // Act
    await f.store.append(ferretId('fern'), record);

    // Assert
    expect(f.calls.written).toEqual([{ file: FerretCauseFiles, value: lines.slice(-CAUSES_KEPT_LINES), name: 'fern' }]);
  });

  test('should keep the appended line, and not fail, when the cut cannot be written', async () => {
    // Arrange
    const f = fakeState({ landed: { offset: CAUSES_MAX_BYTES, length: 200 }, failWrite: true });

    // Act / Assert
    await f.store.append(ferretId('fern'), record);
    expect(f.calls.appended).toHaveLength(1);
  });

  test("should read the owner's stop whole from its own document, and say none when there is none", async () => {
    // Arrange / Act / Assert
    expect(await fakeState({ held: { ok: true, value: record } }).store.heldStop(ferretId('fern'))).toEqual(record);
    expect(await fakeState({ held: { ok: true, value: undefined } }).store.heldStop(ferretId('fern'))).toBeUndefined();
  });

  test('should refuse to answer, rather than say none, when the stop document is damaged', async () => {
    // Arrange
    const f = fakeState({ held: { ok: false, error: { reason: 'unparsable' } } });

    // Act / Assert
    await expect(f.store.heldStop(ferretId('fern'))).rejects.toThrow('damaged');
  });

  test('should write the hold whole to its own file and remove it to lift it', async () => {
    // Arrange
    const f = fakeState({});

    // Act
    await f.store.holdStop(ferretId('fern'), record);
    await f.store.liftStop(ferretId('fern'));

    // Assert
    expect(f.calls.written).toEqual([{ file: FerretOwnerStopFiles, value: record, name: 'fern' }]);
    expect(f.calls.removed).toEqual([{ file: FerretOwnerStopFiles, name: 'fern' }]);
  });
});
