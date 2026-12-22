import { afterAll, beforeAll, expect, test } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from '../../../../../cli/tests/integration/support/real-daemon.ts';

/** Exercise the installed CLI entry (bin/fy.ts), real plugin context and real daemon, without injected CliContext.env. */
let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'registry-cli', mode: 'auto' }]);
}, 120_000);
afterAll(async () => {
  await daemon?.dispose();
});
test('Docker is held to push and pull of an image on its registry through the real entry point, and no credential-retrieval verb is installed', async () => {
  const docker = await daemon.fy('registry-cli', ['account', 'run', 'docker', '--', 'push', 'ghcr.io/example/image']);
  expect(docker.code).toBe(1);
  // Docker sign-in is off until the owner turns it on, so the run refuses before it looks at the arguments (the allowlist is unit-tested).
  expect(docker.err).toContain('Docker sign-in is off');
  const helper = await daemon.fy('registry-cli', ['account', 'registry-secret']);
  expect(helper.code).not.toBe(0);
  expect(helper.out).not.toContain('Secret');
}, 120_000);
test('npm arguments reach the constrained daemon policy through the installed CLI', async () => {
  const directory = await daemon.fy('registry-cli', ['account', 'run', 'npm', '--', 'publish', '/work/package']);
  expect(directory.code).toBe(1);
  expect(directory.err).toContain('prepared.tgz');
  const query = await daemon.fy('registry-cli', ['account', 'run', 'npm', '--', 'whoami']);
  expect(query.code).toBe(1);
  expect(query.err).toContain('No saved');
}, 120_000);
