import { describe, it } from 'bun:test';
import type { StateRead } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import should from 'should';
import { StateQuotaHistory } from '../../../daemon/adapters/credentials/state-quota-history.ts';

/** The one declared file, in memory: enough of the kernel's state port for the record to be read and written. */
function memoryState(
  options: { readonly failRead?: boolean; readonly refuseRead?: boolean; readonly failWrite?: boolean } = {},
) {
  let held: unknown;
  return {
    read: async () => {
      if (options.failRead === true) throw new Error('unreadable');
      if (options.refuseRead === true) return err('damaged') as unknown as StateRead<never>;
      return ok(held) as StateRead<never>;
    },
    write: async (_file: unknown, value: unknown) => {
      if (options.failWrite === true) throw new Error('refused');
      held = value;
    },
    get held() {
      return held;
    },
  };
}

describe('the quota history, held in state', () => {
  it('should keep what it is given in the one declared document, and read it back', async () => {
    // Arrange
    const state = memoryState();
    const store = new StateQuotaHistory(state as never);
    should(await store.read()).deepEqual({ format: 1, logins: {} });

    // Act
    await store.write({ format: 1, logins: { a: [[5, 10, 0]] } });

    // Assert
    should(state.held).deepEqual({ format: 1, logins: { a: [[5, 10, 0]] } });
    should(await store.read()).deepEqual({ format: 1, logins: { a: [[5, 10, 0]] } });
  });

  it('should read an unreadable or damaged document as none held, and say so when a write was refused', async () => {
    // Arrange / Act / Assert
    should(await new StateQuotaHistory(memoryState({ failRead: true }) as never).read()).deepEqual({
      format: 1,
      logins: {},
    });
    should(await new StateQuotaHistory(memoryState({ refuseRead: true }) as never).read()).deepEqual({
      format: 1,
      logins: {},
    });
    await new StateQuotaHistory(memoryState({ failWrite: true }) as never)
      .write({ format: 1, logins: {} })
      .should.be.rejected();
  });
});
