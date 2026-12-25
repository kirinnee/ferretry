/**
 * AN UPDATE NEVER STOPS OR ASKS FOR A PROGRAM ALREADY IN USE, on a REAL daemon and its real files: a home made by a daemon (an
 * MCP server and a Claude hook put in by the app's own route, one written by hand and confirmed) comes back in effect after a
 * restart with no press, because every file in effect has its accepted record; a file written while no daemon ran has none and
 * waits; and a lost record store leaves every program waiting for the owner, never silently on and never silently off.
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import type { DaemonRegistry } from '../../../../../scripts/test/two-release/releases.ts';
import { type StartedDaemon, startDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { confirmProgram } from '../support/confirm-program.ts';

let registry: DaemonRegistry;
let daemon: StartedDaemon | undefined;

beforeAll(async () => {
  registry = await realDaemonRegistry();
});

afterEach(async () => {
  await daemon?.stop().catch(() => undefined);
  daemon = undefined;
});

const APP_MCP = 'command: npx\nargs:\n  - app-mcp\n';
const HAND_MCP = 'command: npx\nargs:\n  - hand-mcp\n';
const HOOK = 'hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: echo done\n';

async function put(started: StartedDaemon, path: string, text: string): Promise<void> {
  const response = await fetch(`${started.url}/v1/config/file`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${await started.adminToken()}`,
      'x-ferretry-client': 'cli',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ path, text }),
  });
  if (response.status >= 400)
    throw new Error(`PUT ${path} answered ${String(response.status)}: ${await response.text()}`);
}

async function stateOf(started: StartedDaemon, path: string): Promise<string> {
  const response = await fetch(`${started.url}/v1/config/file?path=${encodeURIComponent(path)}`, {
    headers: { authorization: `Bearer ${await started.adminToken()}` },
  });
  if (!response.ok) return `HTTP ${String(response.status)}`;
  return ((await response.json()) as { state: string }).state;
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

describe('a daemon of this build starting on a home an earlier daemon made', () => {
  test('every program in use stays in effect after the restart; one written while no daemon ran waits', async () => {
    daemon = await startDaemon({ name: 'A', daemon: registry } as never, { version: '5.0.0' });
    // In use before: put in by the app's own route (the owner), and one written by hand that the owner confirmed.
    await put(daemon, 'mcp/viaapp.yaml', APP_MCP);
    await put(daemon, 'claude-code/hooks/guard.yaml', HOOK);
    await mkdir(join(daemon.home, 'config', 'mcp'), { recursive: true });
    await writeFile(join(daemon.home, 'config', 'mcp', 'confirmed.yaml'), HAND_MCP);
    await confirmProgram(daemon, 'mcp/confirmed.yaml');
    for (const path of ['mcp/viaapp.yaml', 'claude-code/hooks/guard.yaml', 'mcp/confirmed.yaml'])
      expect(await stateOf(daemon, path)).toBe('ok');

    // The restart: a server is written by hand while nothing runs.
    const home = daemon.home;
    daemon = await daemon.restart(undefined, async () => {
      await writeFile(join(home, 'config', 'mcp', 'whiledown.yaml'), HAND_MCP);
    });

    for (const path of ['mcp/viaapp.yaml', 'claude-code/hooks/guard.yaml', 'mcp/confirmed.yaml'])
      expect(await stateOf(daemon, path)).toBe('ok');
    expect(await stateOf(daemon, 'mcp/whiledown.yaml')).toBe('pending');
  }, 90_000);

  test('a lost record store keeps nothing in effect without the owner: every program waits', async () => {
    daemon = await startDaemon({ name: 'A', daemon: registry } as never, { version: '5.0.0' });
    await put(daemon, 'mcp/viaapp.yaml', APP_MCP);
    await mkdir(join(daemon.home, 'config', 'mcp'), { recursive: true });
    await writeFile(join(daemon.home, 'config', 'mcp', 'ferret.yaml'), HAND_MCP);
    expect(
      await until(
        async () => await stateOf(daemon as StartedDaemon, 'mcp/ferret.yaml'),
        state => state === 'pending',
      ),
    ).toBe('pending');

    const home = daemon.home;
    daemon = await daemon.restart(undefined, async () => {
      await rm(join(home, 'state', 'kernel', 'accepted-config'), { recursive: true, force: true });
    });

    expect(await stateOf(daemon, 'mcp/ferret.yaml')).toBe('pending');
    expect(await stateOf(daemon, 'mcp/viaapp.yaml')).toBe('pending');
  }, 90_000);
});
