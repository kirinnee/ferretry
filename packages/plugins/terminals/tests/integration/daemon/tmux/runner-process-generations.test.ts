import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { ChildEnvironment } from '@ferretry/core-vault/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import { paneProcessHost } from '../../../../daemon/adapters/tmux/pane-process-host.ts';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

test.skipIf(process.platform !== 'linux')(
  'real runner process identities survive adoption and change at every new launch',
  async () => {
    const executable = Bun.which('tmux');
    if (executable === null) throw new Error('tmux is required');
    const root = await mkdtemp(join(tmpdir(), 'fy-process-generations-'));
    const socket = join(root, 's');
    const tmux = new BunTmuxProcess(executable, socket);
    cleanups.push(async () => {
      await tmux.execute(['kill-server']);
      await rm(root, { recursive: true, force: true });
    });
    const env = Object.freeze({ names: [] }) as unknown as ChildEnvironment;
    const spawn = bunSpawn(process.env as Record<string, string>, () => ({
      open: candidate => (candidate === env ? { PATH: process.env['PATH'] ?? '/usr/bin:/bin' } : undefined),
      searchPathOf: () => undefined,
    }));
    const make = () =>
      new TmuxRunner({
        tmux,
        spawn,
        socketPath: socket,
        instantOf: () => 'then' as never,
        now: () => 'now' as never,
        processes: paneProcessHost(spawn),
      });
    let runner = make();
    const ferret = ferretId('process-generations');
    const spec = { ferret, command: ['sh', '-c', 'sleep 300'], cwd: fenced(root), env };
    const started = await runner.start(spec);
    if (!started.ok) throw new Error('the invented process did not start');
    let handle = started.value.handle;
    const identities = new Set<string>();
    for (const launch of ['initial', 'resume', 'restart', 'revive', 'login-move']) {
      const identity = await runner.identify(handle, ferret);
      if (identity === undefined || identity === 'gone' || identity.pid === undefined)
        throw new Error('the real process identity is unavailable');
      const stat = await readFile(`/proc/${identity.pid}/stat`, 'utf8');
      expect(identity.processStart).toBe(
        stat
          .slice(stat.lastIndexOf(')') + 2)
          .split(' ')
          .at(19),
      );
      const key = `${identity.handle}:${identity.pid}:${identity.processStart}`;
      expect(identities.has(key)).toBe(false);
      identities.add(key);
      // A new daemon-side runner reads the existing process; no daemon-local counter participates.
      const adopted = make();
      expect(await adopted.identify(handle, ferret)).toEqual(identity);
      if (launch === 'login-move') break;
      await runner.stop(handle, 'now', ferret);
      runner = adopted;
      const next = launch === 'initial' ? await runner.resume(spec, 'invented-conversation') : await runner.start(spec);
      if (!next.ok) throw new Error('the replacement process did not start');
      handle = next.value.handle;
    }
    expect(identities.size).toBe(5);
  },
);
