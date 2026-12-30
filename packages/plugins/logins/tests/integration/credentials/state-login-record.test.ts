import { describe, it } from 'bun:test';
import should from 'should';
import { createMemoryHostFs } from '../../../../../core/kernel/host/state/memory-fs.ts';
import { createStatePort } from '../../../../../core/kernel/host/state/state-port.ts';
import { LOGINS_RECORD } from '../../../contract/index.ts';
import { StateLoginRecord } from '../../../daemon/adapters/credentials/state-login-record.ts';

/**
 * THE RECORD FILE OVER THE REAL STATE PORT (the kernel's own, over an in-memory disk): a broken, wrong-shaped or too old file reads
 * as "never read" and never takes the Logins plugin down; the next read replaces it. A disk fault, or a file of a newer Ferretry,
 * is passed on and never written over.
 */
describe('the login record file over the real state port', () => {
  const HOME = '/invented-home';
  const PATH = `${HOME}/state/logins/record.json`;
  const READ = {
    readAt: 1_000,
    readBy: 'anthropic-usage' as const,
    fiveHour: { usedPercent: 18 },
    weekly: { usedPercent: 40, resetAt: 9_000 },
  };
  const start = (disk = createMemoryHostFs()) => {
    const port = createStatePort({ home: HOME, pluginId: 'logins', files: [LOGINS_RECORD], fs: disk });
    return { port, store: new StateLoginRecord(port), disk };
  };

  it('keeps what it is given, and a new store over the same disk reads it back', async () => {
    const first = start();
    should(await first.store.read('work')).equal(undefined);
    await first.store.write('work', READ);
    should(JSON.parse((await first.disk.readText(PATH)) ?? '{}')).containEql({ format: 1, logins: { work: READ } });
    should(await start(first.disk).store.read('work')).deepEqual(READ);
  });

  it('reads a file that does not parse, or has the wrong shape, as never read, and the next write replaces it', async () => {
    for (const broken of ['{ not json', JSON.stringify({ format: 1, logins: { work: 'oops' } })]) {
      const first = start();
      first.disk.seed(PATH, broken);
      should(await first.store.read('work')).equal(undefined);
      await first.store.write('work', READ);
      should(first.port.damaged()).deepEqual([]);
      should(await start(first.disk).store.read('work')).deepEqual(READ);
    }
  });

  it('keeps the other logins when one is written again, and writes one at a time', async () => {
    const first = start();
    await Promise.all([
      first.store.write('a', READ),
      first.store.write('b', { ...READ, readBy: 'codex-usage' }),
      first.store.write('a', { ...READ, readAt: 2_000 }),
    ]);
    const again = start(first.disk).store;
    should((await again.read('a'))?.readAt).equal(2_000);
    should((await again.read('b'))?.readBy).equal('codex-usage');
  });

  it('forgets one login and keeps the others, over the same file', async () => {
    const first = start();
    await first.store.write('a', READ);
    await first.store.write('b', READ);
    await first.store.forget('a');
    await first.store.forget('never-read');
    const again = start(first.disk).store;
    should(await again.read('a')).equal(undefined);
    should(await again.read('b')).deepEqual(READ);
  });

  it('passes a disk fault on and never writes over a file of a newer Ferretry', async () => {
    const broken = createMemoryHostFs();
    broken.seed(PATH, '{ not json');
    const fails = start({
      ...broken,
      writeAtomic: async () => {
        throw new Error('invented disk fault');
      },
    });
    await fails.store.write('work', READ).should.be.rejected();
    // The damaged file was found when the document was read, so it was cleared before the write that the disk refused: it reads as never read.

    const newer = start();
    const text = JSON.stringify({ format: 4, logins: {} });
    newer.disk.seed(PATH, text);
    should(await newer.store.read('work')).equal(undefined);
    await newer.store.write('work', READ).should.be.rejected();
    should(await newer.disk.readText(PATH)).equal(text);
  });
});
