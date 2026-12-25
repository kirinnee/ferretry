import { describe, it } from 'bun:test';
import should from 'should';
import { fsProcSource } from '../../../../daemon/adapters/proc/fs-proc-source.ts';

const linux = process.platform === 'linux';

describe.skipIf(!linux)('fs-proc-source: only "gone" is undefined; everything else throws', () => {
  const missing = '/definitely/not/a/proc/root';

  it('a list that cannot be read throws, never an empty list', async () => {
    let caught: unknown;
    await fsProcSource(missing)
      .list()
      .catch(error => (caught = error));
    should((caught as { code?: string } | undefined)?.code).equal('ENOENT');
  });

  it('a number with no directory is gone: undefined, not an error', async () => {
    should(await fsProcSource(missing).open(4242)).be.undefined();
  });

  it('a root that is a plain file fails with something other than "gone", and that is thrown', async () => {
    let caught: unknown;
    // ENOTDIR is neither "no such file" nor "no such process": a failed read, never a process that left.
    await fsProcSource(import.meta.path)
      .open(1)
      .catch(error => (caught = error));
    should((caught as { code?: string } | undefined)?.code).equal('ENOTDIR');
  });
});
