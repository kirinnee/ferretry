import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { verifyIsolatedDaemon } from '../../src/adapters/update/isolated-probe.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const daemon = JSON.parse(readFileSync(join(ROOT, 'packages/core/kernel/package.json'), 'utf8')) as {
  bin: Record<string, string>;
  version: string;
};
const daemonName = Object.keys(daemon.bin)[0] ?? '';

function compiledDaemon(): string | undefined {
  if (process.env.FYD_BIN) return resolve(ROOT, process.env.FYD_BIN);
  const suffix =
    process.platform === 'linux' && process.arch === 'x64'
      ? 'linux-x64-baseline'
      : process.platform === 'linux' && process.arch === 'arm64'
        ? 'linux-arm64'
        : process.platform === 'darwin' && process.arch === 'arm64'
          ? 'darwin-arm64'
          : undefined;
  if (suffix === undefined) return undefined;
  const folder = process.env.CLI_BIN ? dirname(resolve(ROOT, process.env.CLI_BIN)) : join(ROOT, 'dist/bin');
  const candidate = join(folder, `${daemonName}-${suffix}`);
  return existsSync(candidate) ? candidate : undefined;
}

const binary = compiledDaemon();
const inCi = process.env.CI === 'true' || process.env.CI === '1';
const scratch: string[] = [];
afterAll(async () => {
  for (const folder of scratch.splice(0)) await rm(folder, { recursive: true, force: true });
});

/** CI compiles before SIT; a source-only local run may skip, but CI cannot silently omit the real executable. */
describe.skipIf(binary === undefined && !inCi)('the updater with the real compiled daemon (SIT)', () => {
  test('proves the daemon serves, then ends it before the updater continues', async () => {
    expect(binary, `no compiled ${daemonName} for this host: CI must compile before SIT`).toBeDefined();
    const parent = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'fyp-'));
    scratch.push(parent);
    // Model a normal macOS TMPDIR without adding that long path twice on macOS itself.
    const base = join(parent, 'x'.repeat(Math.max(1, 50 - Buffer.byteLength(parent) - 1)));
    await mkdir(base);
    const pidFile = join(base, 'probe-pid');
    const wrapper = join(base, 'probe');
    const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
    // exec keeps the shell's PID and private stdin pipe: the compiled daemon is the updater's direct child.
    await writeFile(
      wrapper,
      `#!/bin/sh\nprintf '%s' "$$" > ${quote(pidFile)}\nexec ${quote(binary as string)} "$@"\n`,
      { mode: 0o755 },
    );
    await verifyIsolatedDaemon(wrapper, daemon.version, 10_000, process.env.PATH ?? '', base);
    const pid = Number(await readFile(pidFile, 'utf8'));
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrow();
    const directory = (await readdir(base)).find(name => name.startsWith('fy-p-'));
    expect(directory).toBeDefined();
    expect(await readdir(join(base, directory ?? ''))).toEqual([]);
  }, 60_000);
});
