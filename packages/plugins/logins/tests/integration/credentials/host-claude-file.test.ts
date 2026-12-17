/**
 * The person's own Claude sign-in file (`store: host`) is read through the kernel's REAL `harnessFile` handle, which
 * names ONE file and nothing beside it. Only its text reaches the status; every token below is fake.
 */
import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import {
  MAX_SIGN_IN_FILE_BYTES,
  readHostClaudeCredential,
} from '../../../daemon/adapters/credentials/host-claude-file.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function world() {
  const root = await mkdtemp(join(tmpdir(), 'logins-host-claude-'));
  dirs.push(root);
  const fyHome = join(root, 'fy');
  const userHome = join(root, 'user');
  await mkdir(join(fyHome, 'state'), { recursive: true });
  await mkdir(join(userHome, '.claude'), { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: fyHome, plugin: 'logins', worktrees: `${fyHome}-worktrees` },
    ['credentials', 'harness-home'],
    () => undefined,
    { harnessFiles: ['.credentials.json'] },
  );
  return { roots, userHome, file: join(userHome, '.claude', '.credentials.json') };
}

test("reads the person's Claude sign-in file as found material", async () => {
  const { roots, userHome, file } = await world();
  await writeFile(file, '{"claudeAiOauth":{"expiresAt":0}}', { mode: 0o600 });
  expect(await readHostClaudeCredential(roots, userHome)).toEqual({
    outcome: 'found',
    blob: '{"claudeAiOauth":{"expiresAt":0}}',
  });
});

test('a missing file is absent (macOS keeps the login in the keychain)', async () => {
  const { roots, userHome } = await world();
  expect(await readHostClaudeCredential(roots, userHome)).toEqual({ outcome: 'absent' });
});

test('a link is never followed (it reads as absent), and a file past the size cap is unreadable without quoting anything', async () => {
  const { roots, userHome, file } = await world();
  await writeFile(join(userHome, 'elsewhere.json'), '{}');
  await symlink(join(userHome, 'elsewhere.json'), file);
  expect(await readHostClaudeCredential(roots, userHome)).toEqual({ outcome: 'absent' });
  await rm(file);
  await writeFile(file, 'x'.repeat(MAX_SIGN_IN_FILE_BYTES + 1), { mode: 0o600 });
  expect(await readHostClaudeCredential(roots, userHome)).toEqual({
    outcome: 'unreadable',
    reason: 'the file is larger than a sign-in file can be',
  });
});

test('a file the daemon may not open is unreadable', async () => {
  const { roots, userHome, file } = await world();
  await writeFile(file, '{}', { mode: 0o600 });
  await chmod(file, 0o000);
  const read = await readHostClaudeCredential(roots, userHome);
  // root can read anything: only a non-root run proves the refusal.
  if (process.getuid?.() !== 0) expect(read.outcome).toBe('unreadable');
});

test('a handle the kernel refuses (not declared) is unreadable, never thrown', async () => {
  const { userHome } = await world();
  const refused = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: join(userHome, '..', 'fy'), plugin: 'logins', worktrees: '/w' },
    ['credentials'],
    () => undefined,
  );
  expect(await readHostClaudeCredential(refused, userHome)).toMatchObject({ outcome: 'unreadable' });
});
