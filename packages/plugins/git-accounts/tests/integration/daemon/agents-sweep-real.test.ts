/**
 * The boot sweep over REAL processes this file starts and ends itself: the real `/proc` listing, a real SIGTERM by pid, and
 * a `ps` planted earlier on the daemon's `PATH` that must never run. Nothing else on the machine is ever signalled. The
 * cases over a scripted process table are tests/unit/agents-sweep.test.ts.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { bunSpawn } from '@ferretry/kernel/host';
import { psAgentProcesses } from '../../../daemon/adapters/agent-processes.ts';
import { BorrowedAgents, gitAgentPolicy } from '../../../daemon/lib/key-agents.ts';
import { sweepLeftoverAgents } from '../../../daemon/features/ssh-keys/sweep.ts';
import { bareNames, tmpRunFolder } from '../../unit/run-folder.ts';

const quiet = { warn: () => undefined };

const HAVE = ['bash', 'ps', 'sleep'].every(tool => spawnSync('which', [tool], { stdio: 'ignore' }).status === 0);
const getuid = process.getuid?.bind(process);

/**
 * Real processes, started HERE, in temp folders of their own: a `bash` waiting on its stdin whose argv[0] reads like the
 * agent's command line (`bash -c 'exec -a …'`). Nothing else on the machine can match a path inside these temp folders, and each one is
 * stopped by its own pid in `afterEach` whatever happens.
 */
describe.skipIf(!HAVE || getuid === undefined || process.platform !== 'linux')(
  'the real ps listing and SIGTERM, on processes this test starts',
  () => {
    const started: Array<ReturnType<typeof Bun.spawn>> = [];
    const folders: Array<ReturnType<typeof tmpRunFolder>> = [];
    const roots: string[] = [];
    afterEach(() => {
      for (const child of started.splice(0)) child.kill('SIGKILL');
      for (const folder of folders.splice(0)) folder.destroy();
      for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    });

    const fakeAgent = (socket: string) => {
      // A `bash` that waits on its (open) stdin, with the agent's command line as its argv[0] and no other argument.
      const child = Bun.spawn(['bash', '-c', 'exec -a "$0" bash', `ssh-agent -D -a ${socket}`], {
        stdin: 'pipe',
        stdout: 'ignore',
        stderr: 'ignore',
      });
      started.push(child);
      return child;
    };
    const spawn = () => {
      const real = bunSpawn({ PATH: process.env.PATH ?? '' }, () => undefined, {}, { PATH: process.env.PATH ?? '' });
      return { run: real.run.bind(real) };
    };
    const waitFor = async (check: () => boolean | Promise<boolean>) => {
      for (let at = 0; at < 100; at += 1) {
        if (await check()) return true;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return false;
    };

    test('a stale folder plus a live pid: both are gone after the sweep; a folder that is not ours is untouched', async () => {
      const folder = tmpRunFolder();
      folders.push(folder);
      const strangers = mkdtempSync(`${tmpdir()}/e6-other-`);
      roots.push(strangers);
      const ours = fakeAgent(`${folder.path}/pk-0000000000000077.sock`);
      const theirs = fakeAgent(`${strangers}/pk-0000000000000077.sock`);
      // Files as the dead daemon left them: our socket, and a foreign one in the same folder.
      closeSync(openSync(`${folder.path}/pk-0000000000000077.sock`, 'w'));
      closeSync(openSync(`${folder.path}/stranger.sock`, 'w'));
      closeSync(openSync(`${strangers}/pk-0000000000000077.sock`, 'w'));
      const table = psAgentProcesses(spawn());
      // The fake agents are listed under their command lines before the sweep…
      expect(
        await waitFor(async () => {
          const listed = (await table.list()) ?? [];
          // By command line too: until `bash` has `exec`ed, its pid is listed under the `bash -c …` it started with.
          return [
            [ours.pid, `${folder.path}/pk-0000000000000077.sock`],
            [theirs.pid, `${strangers}/pk-0000000000000077.sock`],
          ].every(([pid, socket]) =>
            listed.some(entry => entry.pid === pid && entry.args === `ssh-agent -D -a ${socket as string}`),
          );
        }),
      ).toBe(true);
      const swept = new BorrowedAgents({
        lend: () => undefined,
        spawn: {
          run: async () => ({ exitCode: 1, signal: null, stdout: '', stderr: '' }),
          start: () => {
            throw new Error('no agent here');
          },
        },
        clock: { after: () => () => undefined, sleep: delay => new Promise(resolve => setTimeout(resolve, delay)) },
        log: quiet,
        folder,
        programs: bareNames,
        policy: gitAgentPolicy,
        processes: table,
        uid: getuid?.() ?? -1,
        self: process.pid,
      });
      await swept.sweepLeftovers();
      // …and after it: ours ended and its socket gone; the other folder's process, its socket and ours-but-not-an-agent stay.
      expect(await waitFor(() => ours.exitCode !== null || ours.signalCode !== null)).toBe(true);
      expect(existsSync(`${folder.path}/pk-0000000000000077.sock`)).toBe(false);
      expect(existsSync(`${folder.path}/stranger.sock`)).toBe(true);
      expect(theirs.exitCode).toBeNull();
      expect(theirs.signalCode).toBeNull();
      expect(existsSync(`${strangers}/pk-0000000000000077.sock`)).toBe(true);
      expect(((await table.list()) ?? []).some(entry => entry.pid === theirs.pid)).toBe(true);
    }, 30_000);
  },
);

/**
 * A `ps` planted EARLIER on the daemon's `PATH` (a shim folder, another install's shims, a symlink alias) must never be
 * run: it would name any same-user pid as "ours" and the sweep would SIGTERM it. Everything here is a temp folder and a
 * decoy this test started itself; no process of the machine is ever signalled.
 */
describe.skipIf(!HAVE || getuid === undefined || process.platform !== 'linux')(
  'a planted ps earlier on PATH is not used (Linux reads /proc, runs nothing)',
  () => {
    const cleanup: Array<() => void> = [];
    afterEach(() => {
      for (const undo of cleanup.splice(0)) undo();
    });

    test('the sweep does not run the planted ps and the decoy it names is NOT signalled', async () => {
      const folder = tmpRunFolder();
      const planted = mkdtempSync(`${tmpdir()}/e6-plant-`);
      // The decoy: a process of ours that is NOT an agent (its command line is plain `sleep`).
      const decoy = Bun.spawn(['sleep', '300'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
      cleanup.push(() => {
        decoy.kill('SIGKILL');
        folder.destroy();
        rmSync(planted, { recursive: true, force: true });
      });
      const marker = `${planted}/ran`;
      // The fake `ps` records that it ran and claims the decoy is this plugin's own agent.
      writeFileSync(
        `${planted}/ps`,
        `#!/bin/sh\n: > '${marker}'\nprintf '%s %s %s\\n' ${decoy.pid} ${getuid?.() ?? 0} 'ssh-agent -D -a ${folder.path}/pk-0000000000000077.sock'\n`,
      );
      chmodSync(`${planted}/ps`, 0o755);
      const path = `${planted}:${process.env.PATH ?? ''}`;
      const real = bunSpawn({ PATH: path }, () => undefined, {}, { PATH: path });
      const table = psAgentProcesses({ run: real.run.bind(real) });
      const swept = await sweepLeftoverAgents({
        leftovers: { table, uid: getuid?.() ?? -1, self: process.pid },
        folder: folder.path,
        remove: async () => undefined,
        clock: { sleep: async () => undefined },
        log: quiet,
      });
      expect(existsSync(marker)).toBe(false);
      expect(swept).toBe(0);
      expect(decoy.exitCode).toBeNull();
      expect(decoy.signalCode).toBeNull();
    }, 30_000);
  },
);
