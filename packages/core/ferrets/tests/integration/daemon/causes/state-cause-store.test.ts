import { describe, it } from 'bun:test';
import should from 'should';
import type { StatePort } from '@ferretry/kernel/contract';
import type { CauseRecord } from '../../../../contract/causes.ts';
import { FerretCauseFiles } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { stateCauseStore } from '../../../../daemon/adapters/causes/state-cause-store.ts';

const record: CauseRecord = { at: T0, act: 'stop', actor: { kind: 'owner' }, reason: 'enough', bootId: 'boot-1' };

describe('stateCauseStore', () => {
  it('should append one line to the ferret own causes file, and read its checked lines back in order', async () => {
    // Arrange
    const appended: { file: unknown; entry: unknown; name: unknown }[] = [];
    const state = {
      append: async (file: unknown, entry: unknown, name: unknown) => {
        appended.push({ file, entry, name });
        return { offset: 0, length: 1 };
      },
      tail: async (file: unknown, options: { maxBytes: number; name: string }) => {
        should(file).equal(FerretCauseFiles);
        should(options).deepEqual({ maxBytes: 1024 * 1024, name: 'fern' });
        return { records: [record], unreadable: 1 };
      },
    } as unknown as Pick<StatePort, 'append' | 'tail'>;
    const store = stateCauseStore(state);

    // Act
    await store.append(ferretId('fern'), record);
    const read = await store.read(ferretId('fern'));

    // Assert
    should(appended).deepEqual([{ file: FerretCauseFiles, entry: record, name: 'fern' }]);
    should(read).deepEqual([record]);
  });
});
