import { afterEach, describe, it } from 'bun:test';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { ProcPaneProcesses } from '../../../../daemon/adapters/cgroups/proc-pane-processes.ts';

/**
 * What the kernel says of a process and of a cgroup's members, read for real: this test's own process and a `sleep` it
 * started. Only the cgroup tree is a fixture (a temporary directory), because a test may not write the live one.
 */

const children: ChildProcess[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

describe.skipIf(process.platform !== 'linux')('the pane process reader on the live kernel', () => {
  it('should say who this process’s parent is, when it started and what it runs', async () => {
    // Arrange
    const subject = new ProcPaneProcesses();

    // Act
    const seen = await subject.identity(process.pid);

    // Assert
    should(seen?.ppid).equal(process.ppid);
    should(seen?.start).match(/^[0-9]+$/u);
    should((seen?.comm ?? '').length).be.above(0);
  });

  it('should see a child the test started, with this process as its parent', async () => {
    // Arrange
    const child = spawn('sleep', ['30'], { stdio: 'ignore' });
    children.push(child);
    if (child.pid === undefined) throw new Error('sleep did not start');

    // Act
    const seen = await new ProcPaneProcesses().identity(child.pid);

    // Assert
    should(seen?.ppid).equal(process.pid);
    should(seen?.comm).equal('sleep');
  });

  it('should say nothing of a number that is not a process, or not a number at all', async () => {
    // Arrange
    const subject = new ProcPaneProcesses();

    // Act and Assert
    should(await subject.identity(4_194_000)).equal(undefined);
    should(await subject.identity(0)).equal(undefined);
    should(await subject.identity(1.5)).equal(undefined);
  });

  it('should list the members of a cgroup, leaving out init and anything that is not a number', async () => {
    // Arrange
    const root = await mkdtemp(join(tmpdir(), 'fy-cgroup-members-'));
    folders.push(root);
    await mkdir(join(root, 'user.slice', 'one.scope'), { recursive: true });
    await writeFile(join(root, 'user.slice', 'one.scope', 'cgroup.procs'), '1\n4242\nnot-a-number\n 4243 \n\n');
    const subject = new ProcPaneProcesses('/proc', root);

    // Act
    const members = await subject.members('/user.slice/one.scope');

    // Assert
    should(members).deepEqual([4242, 4243]);
  });

  it('should list nothing for a cgroup that is missing, relative or climbs out of the tree', async () => {
    // Arrange
    const root = await mkdtemp(join(tmpdir(), 'fy-cgroup-members-'));
    folders.push(root);
    const subject = new ProcPaneProcesses('/proc', root);

    // Act and Assert
    should(await subject.members('/user.slice/missing.scope')).deepEqual([]);
    should(await subject.members('user.slice/one.scope')).deepEqual([]);
    should(await subject.members('/user.slice/../../etc')).deepEqual([]);
  });
});
