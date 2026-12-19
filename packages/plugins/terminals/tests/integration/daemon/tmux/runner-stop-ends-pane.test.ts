import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import {
  StateTerminalPanes,
  type TerminalsStateFile,
} from '../../../../daemon/adapters/terminal/state-surface-events.ts';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import manifest from '../../../../manifest.ts';

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** A runner over a real `terminals.json` and a tmux whose `kill-session` answers `killed`. */
async function world(killed: { code: number; stderr: string }, ended?: (ferret: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'core1c-stop-'));
  homes.push(home);
  const port = state.createStatePort({
    home,
    pluginId: 'terminals',
    files: manifest.data.state,
    fs: state.createNodeHostFs(),
  });
  const panes = new StateTerminalPanes(port, manifest.data.state[1] as TerminalsStateFile);
  await panes.recordScope('fy-own', 'ferretry-agent-own-1.scope');
  const told: string[] = [];
  const warned: string[] = [];
  const runner = new TmuxRunner({
    scopes: panes,
    ended:
      ended ??
      (async ferret => {
        told.push(ferret);
      }),
    log: { warn: message => void warned.push(message) },
    tmux: {
      execute: async args => ({
        code: args[0] === 'kill-session' ? killed.code : 0,
        stderr: args[0] === 'kill-session' ? killed.stderr : '',
        stdout: args[0] === 'display-message' ? '%5|10|0|fy-own|1\n' : '',
      }),
    },
    spawn: {} as SpawnPort,
    socketPath: join(home, 'unused-private.sock'),
    now: () => 'now' as never,
    instantOf: () => 'then' as never,
    treeEnd: { stepMs: 0, pollMs: 1 },
  });
  return { panes, told, warned, stop: async () => await runner.stop('%5' as RunnerHandle, 'now', ferretId('own')) };
}

test('a stop that ended the session tells Terminals and clears the launch scope', async () => {
  const w = await world({ code: 0, stderr: '' });
  await w.stop();
  expect(w.told).toEqual(['own']);
  expect(await w.panes.scopeOf('fy-own')).toBeUndefined();
});

test('a stop that could not end the session drops nothing', async () => {
  const w = await world({ code: 1, stderr: 'protocol error' });
  await expect(w.stop()).rejects.toThrow();
  expect(w.told).toEqual([]);
  expect(await w.panes.scopeOf('fy-own')).toBe('ferretry-agent-own-1.scope');
});

test('a failure while dropping the pane never fails the stop; it is logged', async () => {
  const w = await world({ code: 0, stderr: '' }, async () => {
    throw new Error('disk full');
  });
  await w.stop();
  expect(w.warned).toEqual(['could not drop an ended pane from terminals.json']);
});
