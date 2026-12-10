import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkHost, classifyConnectError } from '../../../host/check.ts';
import { nodeFs } from '../../../host/adapters/node-fs.ts';

/**
 * `fyd --check` (R689): the decisions `checkHost` makes, in this process with a probe the test names. What the real `fyd`
 * prints and exits with, as a child process, is `tests/integration/host/fyd-check.test.ts`.
 */
const parents: string[] = [];
afterEach(() => {
  for (const parent of parents.splice(0)) rmSync(parent, { recursive: true, force: true });
});

test('V-0506 R689 --check on a missing home says it would bind a free port, creates nothing and binds nothing', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fyd-check-'));
  parents.push(parent);
  const home = join(parent, 'home');
  const lines: string[] = [];
  const code = await checkHost({
    fs: nodeFs(() => crypto.randomUUID()),
    home,
    host: '127.0.0.1',
    port: 7457,
    daemonName: 'fyd',
    probe: async () => 'free',
    alive: () => false,
    say: line => void lines.push(line),
  });
  expect(code).toBe(0);
  expect(lines.join('\n')).toContain('free — this daemon would bind it');
  expect(existsSync(home)).toBe(false);
});

test('V-0506 R689 a connect error is classified: refused is free, address-class is unusable, anything else is held', () => {
  expect(classifyConnectError('ECONNREFUSED')).toBe('free');
  for (const code of ['EADDRNOTAVAIL', 'ENETUNREACH', 'EACCES', 'ENOTFOUND']) {
    expect(classifyConnectError(code)).toBe('unusable');
  }
  for (const code of ['ECONNRESET', undefined]) expect(classifyConnectError(code)).toBe('held');
});

test('V-0506 R689 --check says an unreachable host cannot be reached from this machine and exits 78, not 69', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fyd-check-'));
  parents.push(parent);
  const lines: string[] = [];
  const code = await checkHost({
    fs: nodeFs(() => crypto.randomUUID()),
    home: join(parent, 'home'),
    host: 'no-such-host.invalid',
    port: 7457,
    daemonName: 'fyd',
    probe: async () => 'unusable',
    alive: () => false,
    say: line => void lines.push(line),
  });
  expect(code).toBe(78);
  expect(lines.join('\n')).toContain('! no-such-host.invalid cannot be reached from this machine');
  expect(lines.join('\n')).not.toContain('not a fyd');
});
