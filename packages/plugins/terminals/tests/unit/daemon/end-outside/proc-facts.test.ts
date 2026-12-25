import { describe, it } from 'bun:test';
import should from 'should';
import {
  baseName,
  parseStat,
  programOf,
  readProcFacts,
  readProcTable,
  uidOf,
} from '../../../../daemon/lib/end-outside/proc-facts.ts';
import { fakeSource, mutableSource, statText } from './fixture.ts';

describe('proc-facts: one process, read from one pinned directory', () => {
  it('reads the number, the start, the parent, the short name, the group, the program and the owner', async () => {
    const facts = await readProcFacts(
      fakeSource([
        {
          pid: 500,
          ppid: 40,
          comm: 'worker',
          start: '9001',
          cgroup: '/user.slice/a.scope',
          exe: '/opt/bin/worker',
          uid: 4001,
        },
      ]),
      500,
    );
    should(facts).eql({
      pid: 500,
      start: '9001',
      ppid: 40,
      comm: 'worker',
      state: 'S',
      cgroup: '/user.slice/a.scope',
      exe: '/opt/bin/worker',
      uid: 4001,
    });
  });

  it('a name with spaces and brackets is read from the LAST bracket, and cut to 15 letters with control signs out', () => {
    const stat = statText({ pid: 7, ppid: 3, comm: 'a (b) c\u0007long-name-over-fifteen' }, '77');
    const parsed = parseStat(stat);
    should(parsed?.ppid).equal(3);
    should(parsed?.start).equal('77');
    should(parsed?.comm.length ?? 99).belowOrEqual(15);
    should(parsed?.comm ?? '').not.containEql(String.fromCharCode(7));
  });

  it('a number used again between the two reads of its start is not that process', async () => {
    should(await readProcFacts(fakeSource([{ pid: 8, start: '100', startAfter: '101' }]), 8)).be.undefined();
  });

  it('a zombie, a gone number and an impossible one are not there', async () => {
    const source = fakeSource([{ pid: 9, state: 'Z' }]);
    should(await readProcFacts(source, 9)).be.undefined();
    should(await readProcFacts(source, 10)).be.undefined();
    should(await readProcFacts(source, 0)).be.undefined();
    should(await readProcFacts(source, -3)).be.undefined();
  });

  it('keeps no command line, environment or path of the process: only the fields it names', async () => {
    const facts = await readProcFacts(fakeSource([{ pid: 11 }]), 11);
    should(Object.keys(facts ?? {}).sort()).eql(['cgroup', 'comm', 'exe', 'pid', 'ppid', 'start', 'state', 'uid']);
  });

  it('a group that cannot be read is undefined, not a guess', async () => {
    should((await readProcFacts(fakeSource([{ pid: 12 }]), 12))?.cgroup).be.undefined();
  });
});

describe('proc-facts: the table and the small readers', () => {
  it('holds every process that could be read, and leaves out one that was gone or used again', async () => {
    const table = await readProcTable(
      fakeSource([{ pid: 2 }, { pid: 3 }, { pid: 4, state: 'Z' }, { pid: 5, start: '1', startAfter: '2' }]),
      2,
    );
    should([...table.keys()].sort()).eql([2, 3]);
  });

  it('reads the owner from the first Uid field and refuses nothing else', () => {
    should(uidOf('Name:\tx\nUid:\t1234\t1234\t0\t0\n')).equal(1234);
    should(uidOf('Name:\tx\n')).be.undefined();
    should(uidOf(undefined)).be.undefined();
  });

  it('a program file is its last step, with the kernel deleted mark taken off', () => {
    should(baseName('/nix/store/aaaa-x/bin/fyd')).equal('fyd');
    should(baseName('/opt/fyd (deleted)')).equal('fyd');
    should(baseName(undefined)).be.undefined();
    should(baseName('/')).be.undefined();
  });
});

describe('proc-facts: a read that FAILS is not a process that is gone', () => {
  it('a number that cannot be opened for a reason other than "gone" throws', async () => {
    const world = mutableSource([{ pid: 20 }]);
    world.fail(20, 'EMFILE');
    let caught: unknown;
    await readProcFacts(world.source, 20).catch(error => (caught = error));
    should((caught as { code?: string } | undefined)?.code).equal('EMFILE');
  });

  it('one failing process makes the whole table fail: there is no partial table', async () => {
    const world = mutableSource([{ pid: 30 }, { pid: 31 }, { pid: 32 }]);
    world.fail(31, 'EMFILE');
    let caught = false;
    await readProcTable(world.source, 2).catch(() => (caught = true));
    should(caught).be.true();
  });

  it('a process that LEFT is still just missing from the table', async () => {
    const world = mutableSource([{ pid: 40 }, { pid: 41 }]);
    world.remove(41);
    should([...(await readProcTable(world.source)).keys()]).eql([40]);
  });
});

describe('proc-facts: a stat text that cannot be read is not a process that is gone', () => {
  it('no file is gone, but a text that is not a stat line throws (no hole in the table)', async () => {
    const garbage = {
      list: async () => [77],
      open: async () => ({
        file: async (name: 'stat' | 'cgroup' | 'status') => (name === 'stat' ? 'this is not a stat line' : undefined),
        exe: async () => undefined,
        close: async () => undefined,
      }),
    };
    let caught = false;
    await readProcFacts(garbage, 77).catch(() => (caught = true));
    should(caught).be.true();
    const absent = { ...garbage, open: async () => ({ ...(await garbage.open()), file: async () => undefined }) };
    should(await readProcFacts(absent, 77)).be.undefined();
  });

  it('a program Nix wrapped twice keeps its real name', () => {
    should(programOf('/nix/store/h/bin/.tmux-wrapped_')).equal('tmux');
    should(programOf('/nix/store/h/bin/.fyd-wrapped')).equal('fyd');
    should(programOf('/nix/store/h/bin/.x-unwrapped_')).equal('x');
  });
});
