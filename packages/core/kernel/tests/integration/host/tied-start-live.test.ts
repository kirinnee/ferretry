/**
 * A tied child keeps its own pid, output and exit code while its owner lives, and a hostile child environment never reaches the watcher: the long-running cases of tied-start.test.ts, split out so each file stays inside the 30 s a test file may take.
 */
import { afterEach, describe, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { bunSpawn } from '../../../host/adapters/process.ts';
import { restrictSpawn } from '../../../host/permissions.ts';
import {
  cleanUp,
  OWNER,
  roots,
  pids,
  alive,
  until,
  numberIn,
  watched,
  watcherOf,
  env,
  owner,
} from './fixtures/tied-support.ts';

describe('a child started tied to the process that started it', () => {
  afterEach(cleanUp);

  it('should keep the program’s own pid, output and exit code, and run on while its owner lives', async () => {
    const spawn = restrictSpawn('tied-test', ['sh'], bunSpawn(env));
    const child = spawn.start('sh', ['-c', 'echo "$$ $1"; sleep 5; exit 7', 'x', 'a b'], { tied: true });
    pids.push(child.pid);
    const began = Date.now();
    const said = await new Response(child.stdout).text();
    should(said.trim()).equal(`${child.pid} a b`);
    should(await child.exited).equal(7);
    should(Date.now() - began).be.above(4_000);
    // Its streams closed with it: the watcher holds neither.
    should(await until(() => !watched(child.pid), 5_000)).be.true();
  }, 40_000);

  it.skipIf(process.platform !== 'linux')(
    'should give the watcher nothing of a hostile child environment, and the child all of it',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'tied-'));
      roots.push(root);
      const marker = join(root, 'ran');
      // Stand-ins for everything a watcher might look up by name, and a file a shell might source on start.
      for (const name of ['sh', 'sleep', 'ps', 'kill', 'cat']) {
        writeFileSync(join(root, name), `#!/bin/sh\necho ${name} >> ${marker}\nexit 1\n`);
        chmodSync(join(root, name), 0o755);
      }
      writeFileSync(join(root, 'rc'), `echo rc >> ${marker}\n`);
      const hostile = {
        PATH: root,
        IFS: '0123456789',
        ENV: join(root, 'rc'),
        BASH_ENV: join(root, 'rc'),
        LD_LIBRARY_PATH: root,
        LD_PRELOAD: join(root, 'absent.so'),
      };
      // The daemon is a process of its own here, so the test can kill it: it starts the program with that environment.
      const file = join(root, 'pid');
      const daemon = Bun.spawn([process.execPath, OWNER, file, '/bin/sh', '-c', 'exec /bin/sleep 300'], {
        env: { ...process.env, TIED_CHILD_ENV: JSON.stringify(hostile) },
        stdout: 'ignore',
        stderr: 'inherit',
      });
      pids.push(daemon.pid);
      should(await until(() => numberIn(file) > 0, 10_000)).be.true();
      const child = numberIn(file);
      pids.push(child);
      should(await until(() => watcherOf(child) !== undefined, 5_000)).be.true();
      const watcher = watcherOf(child) as number;

      const names = readFileSync(`/proc/${watcher}/environ`, 'utf8')
        .split('\0')
        .filter(Boolean)
        .map(entry => entry.slice(0, entry.indexOf('=')))
        .sort();
      should(names).deepEqual(['LC_ALL', 'TZ']);
      should(readFileSync(`/proc/${child}/environ`, 'utf8')).containEql(`BASH_ENV=${hostile.BASH_ENV}`);
      // The daemon dies, and the watcher ends the child with its own helpers: no stand-in is ever run.
      process.kill(daemon.pid, 'SIGKILL');
      should(await until(() => !alive(child), 20_000)).be.true();
      should(existsSync(marker)).be.false();
    },
    60_000,
  );
});
