import { describe, it } from 'bun:test';
import type { StateRead } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import should from 'should';
import { createMemoryHostFs } from '../../../../../core/kernel/host/state/memory-fs.ts';
import { createStatePort } from '../../../../../core/kernel/host/state/state-port.ts';
import { LOGINS_QUOTA_HISTORY } from '../../../contract/index.ts';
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

/**
 * THE FILE OVER THE REAL STATE PORT (the kernel's own, over an in-memory disk): a broken, wrong-shaped or too old file must never
 * take the Logins plugin down for a picture of bars: it reads as none held and the next write replaces it.
 */
describe('the quota history file over the real state port', () => {
  const HOME = '/invented-home';
  const PATH = `${HOME}/state/logins/quota-history.json`;
  const HISTORY = { format: 1 as const, logins: { a: [[5, 10, 0]] as [number, number, number][] } };
  const start = (disk = createMemoryHostFs()) => {
    const port = createStatePort({ home: HOME, pluginId: 'logins', files: [LOGINS_QUOTA_HISTORY], fs: disk });
    return { port, store: new StateQuotaHistory(port), disk };
  };

  it('a file that does not parse reads as none held, takes nothing down, and the next write replaces it', async () => {
    const first = start();
    first.disk.seed(PATH, '{ not json');
    should(await first.store.read()).deepEqual({ format: 1, logins: {} });
    await first.store.write(HISTORY);
    should(JSON.parse((await first.disk.readText(PATH)) ?? '{}')).containEql({ format: 1 });
    should(first.port.damaged()).deepEqual([]);
    should(await start(first.disk).store.read()).deepEqual(HISTORY);
  });

  it('a file of the wrong shape is replaced the same way', async () => {
    const first = start();
    first.disk.seed(PATH, JSON.stringify({ format: 1, logins: { a: 'oops' } }));
    should(await first.store.read()).deepEqual({ format: 1, logins: {} });
    await first.store.write(HISTORY);
    should(await start(first.disk).store.read()).deepEqual(HISTORY);
  });

  it('a disk fault is passed on and a file of a newer Ferretry is never written over', async () => {
    const broken = createMemoryHostFs();
    broken.seed(PATH, '{ not json');
    const fails = start({
      ...broken,
      writeAtomic: async () => {
        throw new Error('invented disk fault');
      },
    });
    await fails.store.write(HISTORY).should.be.rejected();
    should(await broken.readText(PATH)).equal('{ not json');

    const newer = start();
    const text = JSON.stringify({ format: 4, logins: {} });
    newer.disk.seed(PATH, text);
    // The job always reads before it writes: that read is what records the damage the write then refuses.
    should(await newer.store.read()).deepEqual({ format: 1, logins: {} });
    await newer.store.write(HISTORY).should.be.rejected();
    should(await newer.disk.readText(PATH)).equal(text);
  });
});
