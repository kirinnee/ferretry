import { describe, expect, test } from 'bun:test';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SecretServiceKeySource } from '../../../../daemon/adapters/secrets/secret-service-key-source.ts';
import type { KeyCommand } from '../../../../daemon/lib/secrets/key-source.ts';

// The normal offline suite needs no desktop packages. The feature's required real-adapter proof runs this suite
// with gjs supplied by the test server's nix shell; a missing tool is reported as skipped, never credited as proof.
const gjs = Bun.which('gjs');
const dbus = Bun.which('dbus-daemon');
// A dbus-daemon from a nix shell looks for /etc/dbus-1/session.conf, which a test server need not have: use the
// session configuration shipped beside the binary when there is one, else the system's.
const sessionConfig =
  dbus === null ? undefined : join(dirname(dirname(realpathSync(dbus))), 'share', 'dbus-1', 'session.conf');
const busConfig =
  sessionConfig !== undefined && existsSync(sessionConfig) ? `--config-file=${sessionConfig}` : '--session';
const KEY = Buffer.alloc(32, 7).toString('base64');
const fixture = new URL('../../../support/secret-service-fixture.js', import.meta.url).pathname;

describe.skipIf(gjs === null || dbus === null)('real gjs/Gio on a private session bus', () => {
  async function world(mode: string) {
    const bus = Bun.spawn([dbus as string, busConfig, '--nofork', '--print-address=1'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const reader = bus.stdout.getReader();
    const first = await reader.read();
    reader.releaseLock();
    const address = new TextDecoder().decode(first.value).trim().split('\n')[0];
    if (!address) {
      bus.kill();
      throw new Error('private bus did not start');
    }
    const env = { PATH: '/usr/bin:/bin', DBUS_SESSION_BUS_ADDRESS: address };
    const server = Bun.spawn([gjs as string, fixture, mode], { env, stdout: 'pipe', stderr: 'pipe' });
    const ready = server.stdout.getReader();
    const announced = await ready.read();
    ready.releaseLock();
    if (!new TextDecoder().decode(announced.value).includes('READY')) {
      server.kill();
      bus.kill();
      throw new Error('fixture did not start');
    }
    const run: KeyCommand = async (program, args, stdin) => {
      const child = Bun.spawn([program, ...args], {
        env,
        stdin: stdin === undefined ? 'ignore' : new Blob([stdin]),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { exitCode, stdout, stderr };
    };
    const source = new SecretServiceKeySource(gjs as string, 'real-fixture', run);
    return {
      source,
      stop: async () => {
        server.kill();
        bus.kill();
        await Promise.all([server.exited, bus.exited]);
        expect(await new Response(server.stderr).text()).not.toContain('FORBIDDEN');
      },
    };
  }
  test('locked matching item refuses without calling Unlock or Prompt', async () => {
    const w = await world('locked');
    try {
      await expect(w.source.read()).rejects.toThrow('locked');
      await expect(w.source.write(KEY)).rejects.toThrow('locked');
    } finally {
      await w.stop();
    }
  });
  test('a locked collection refuses creation without an unlock prompt', async () => {
    const w = await world('collection-locked');
    try {
      await expect(w.source.write(KEY)).rejects.toThrow('locked');
    } finally {
      await w.stop();
    }
  });
  test('a dismissed/prompt-required creation refuses; Prompt is never called', async () => {
    const w = await world('dismissed');
    try {
      await expect(w.source.write(KEY)).rejects.toThrow('prompt-required');
    } finally {
      await w.stop();
    }
  });
  test('an empty service is usable and the first key is create-only and reads back', async () => {
    const w = await world('empty');
    try {
      expect(await w.source.available()).toBe(true);
      expect(await w.source.read()).toBeUndefined();
      await w.source.write(KEY);
      expect(await w.source.read()).toBe(KEY);
      await expect(w.source.write(Buffer.alloc(32, 9).toString('base64'))).rejects.toThrow('already-exists');
      expect(await w.source.read()).toBe(KEY);
    } finally {
      await w.stop();
    }
  });
});
