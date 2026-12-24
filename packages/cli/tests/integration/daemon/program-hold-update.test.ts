/**
 * AN UPDATE NEVER STOPS OR ASKS FOR A PROGRAM ALREADY IN USE, on a REAL daemon and its real files. A home is made and used by
 * a daemon: an MCP server and a Claude hook put in by the app's own route, one the owner confirmed after it was written by hand,
 * and its accepted records. The daemon stops; what the build before would have left (no program-hold.json) is made of that
 * home, a server is written by hand while the daemon is down, and another is edited; the daemon of this build starts on it.
 * Every file is still in effect, none waits, and a file that arrives AFTER that start still waits for the owner as designed.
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
const EDITED_APP_MCP = 'command: npx\nargs:\n  - app-mcp\n  - --extra\n';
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

describe('a daemon of this build starting on a home the build before made', () => {
  test('nothing in use waits after the update; a file that arrives later still does', async () => {
    daemon = await startDaemon({ name: 'A', daemon: registry } as never, { version: '5.0.0' });
    // In use before the update: put in by the app's own route (the owner), and one written by hand that the owner confirmed.
    await put(daemon, 'mcp/viaapp.yaml', APP_MCP);
    await put(daemon, 'claude-code/hooks/guard.yaml', HOOK);
    await mkdir(join(daemon.home, 'config', 'mcp'), { recursive: true });
    await writeFile(join(daemon.home, 'config', 'mcp', 'confirmed.yaml'), HAND_MCP);
    await confirmProgram(daemon, 'mcp/confirmed.yaml');
    for (const path of ['mcp/viaapp.yaml', 'claude-code/hooks/guard.yaml', 'mcp/confirmed.yaml'])
      expect(await stateOf(daemon, path)).toBe('ok');

    // The update: stop, take away what only this build writes (state/kernel/program-hold.json), change the folder while nothing runs.
    const home = daemon.home;
    daemon = await daemon.restart(undefined, async () => {
      await rm(join(home, 'state', 'kernel', 'program-hold.json'), { force: true });
      await writeFile(join(home, 'config', 'mcp', 'byhand.yaml'), HAND_MCP);
      await writeFile(join(home, 'config', 'mcp', 'viaapp.yaml'), EDITED_APP_MCP);
    });

    for (const path of ['mcp/viaapp.yaml', 'claude-code/hooks/guard.yaml', 'mcp/confirmed.yaml', 'mcp/byhand.yaml'])
      expect(await stateOf(daemon, path)).toBe('ok');

    // After that start the hold is back: a server written onto the disk now waits for the owner.
    await writeFile(join(daemon.home, 'config', 'mcp', 'late.yaml'), HAND_MCP);
    expect(
      await until(
        async () => await stateOf(daemon as StartedDaemon, 'mcp/late.yaml'),
        state => state === 'pending',
      ),
    ).toBe('pending');
    expect(await stateOf(daemon, 'mcp/viaapp.yaml')).toBe('ok');
  }, 90_000);

  test('a lost record store after the first start adopts nothing: a program written by hand waits, with its sentence', async () => {
    daemon = await startDaemon({ name: 'A', daemon: registry } as never, { version: '5.0.0' });
    await put(daemon, 'mcp/viaapp.yaml', APP_MCP);
    await mkdir(join(daemon.home, 'config', 'mcp'), { recursive: true });
    await writeFile(join(daemon.home, 'config', 'mcp', 'ferret.yaml'), HAND_MCP);
    expect(await until(async () => await stateOf(daemon as StartedDaemon, 'mcp/ferret.yaml'), state => state === 'pending')).toBe(
      'pending',
    );

    // The same-account cheat the hold does not claim to stop is deleting the first-start record too; deleting only the store
    // must not let the file in.
    const home = daemon.home;
    daemon = await daemon.restart(undefined, async () => {
      await rm(join(home, 'state', 'kernel', 'accepted-config'), { recursive: true, force: true });
    });

    expect(await stateOf(daemon, 'mcp/ferret.yaml')).toBe('pending');
  }, 90_000);
});
