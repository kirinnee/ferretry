/**
 * A tied child that ignores SIGTERM is killed outright after the watcher grace, and a supervisor finishes its own escalation: the slow cases of tied-start.test.ts, split out so each file stays inside the 30 s a test file may take.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { cleanUp, OWNER, roots, pids, alive, until, numberIn, owner } from './fixtures/tied-support.ts';

describe('a child started tied to the process that started it', () => {
  afterEach(cleanUp);

  it('should be killed outright when it ignores SIGTERM', async () => {
    const started = await owner("trap '' TERM; while :; do sleep 1; done");
    process.kill(started.owner, 'SIGKILL');
    should(await until(() => !alive(started.child), 20_000)).be.true();
  }, 40_000);

  it('should let a supervisor finish its own escalation: the program it supervises is killed too, and nothing is left', async () => {
    const timeout = Bun.which('timeout');
    if (timeout === null)
      throw new Error('❌ no `timeout` on this host; GNU coreutils are the supervisor Browsers uses');
    const root = mkdtempSync(join(tmpdir(), 'tied-'));
    roots.push(root);
    const file = join(root, 'pid');
    // The supervised program ignores TERM, as an x11vnc that has hung would: only the supervisor's KILL ends it.
    const supervised = `trap '' TERM; echo $$ > ${file}.inner; while :; do sleep 1; done`;
    const started = Bun.spawn(
      [process.execPath, OWNER, file, timeout, '--signal=TERM', '--kill-after=3', '300', 'sh', '-c', supervised],
      { stdout: 'ignore', stderr: 'inherit' },
    );
    pids.push(started.pid);
    should(await until(() => numberIn(`${file}.inner`) > 0, 10_000)).be.true();
    const inner = numberIn(`${file}.inner`);
    pids.push(inner);

    process.kill(started.pid, 'SIGKILL');

    should(await until(() => !alive(inner), 20_000)).be.true();
  }, 60_000);
});
