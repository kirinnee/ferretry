import { describe, it } from 'bun:test';
import should from 'should';
import { bootSecondsReader, selfChain } from '../../../../daemon/adapters/proc/end-outside.ts';
import { type FakeProc, mutableSource } from './fixture.ts';

const procs: readonly FakeProc[] = [
  { pid: 1, ppid: 0, comm: 'init', start: '1' },
  { pid: 90, ppid: 1, comm: 'mgr', start: '900' },
  { pid: 3000, ppid: 90, comm: 'bun', start: '3000' },
  { pid: 3001, ppid: 3000, comm: 'fyd', start: '3001' },
];

describe('the daemon chain (its own number and every parent up to 1)', () => {
  it('lists the daemon and every parent by number and start, not 1', async () => {
    const { source } = mutableSource(procs);
    should(await selfChain(source, 3001)).eql([
      { pid: 3001, start: '3001' },
      { pid: 3000, start: '3000' },
      { pid: 90, start: '900' },
    ]);
  });

  it('a read that fails THROWS: a short chain would leave a dev daemon (shown as bun) out of the protected set', async () => {
    const world = mutableSource(procs);
    world.fail(3000, 'EACCES');
    await selfChain(world.source, 3001).then(
      () => should.fail('', '', 'a chain', '!='),
      () => undefined,
    );
  });

  it('a parent that is gone before it is read THROWS, and so does a chain that does not reach 1', async () => {
    const world = mutableSource(procs);
    world.remove(90);
    await selfChain(world.source, 3001).then(
      () => should.fail('', '', 'a chain', '!='),
      () => undefined,
    );
    const loop = mutableSource([
      { pid: 10, ppid: 11, comm: 'a', start: '1' },
      { pid: 11, ppid: 10, comm: 'b', start: '2' },
    ]);
    await selfChain(loop.source, 10).then(
      () => should.fail('', '', 'a chain', '!='),
      () => undefined,
    );
  });
});

describe('the machine boot time', () => {
  it('is read once and waited for, however many ask', async () => {
    let reads = 0;
    const boot = bootSecondsReader(async () => {
      reads += 1;
      return 'cpu 1 2 3\nbtime 1700000000\nprocesses 5\n';
    });
    const [one, two] = await Promise.all([boot(), boot()]);
    should([one, two, reads]).eql([1_700_000_000, 1_700_000_000, 1]);
  });

  it('is never guessed: an unreadable or malformed one throws, and a later ask reads again', async () => {
    let reads = 0;
    const boot = bootSecondsReader(async () => {
      reads += 1;
      if (reads === 1) throw new Error('no /proc/stat');
      if (reads === 2) return 'cpu 1 2 3\n';
      return 'btime 1700000000\n';
    });
    await boot().then(
      () => should.fail('', '', 'a time', '!='),
      () => undefined,
    );
    await boot().then(
      () => should.fail('', '', 'a time', '!='),
      () => undefined,
    );
    should(await boot()).equal(1_700_000_000);
  });
});
