// The fence: writes only inside cwd (+ writable roots), reads inside cwd + readable roots, symlink escapes refused.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupRigs, makeRig } from './support.ts';

afterEach(cleanupRigs);

describe('writes', () => {
  test('inside cwd works, including a new nested folder', async () => {
    const rig = makeRig();
    const result = await rig.call('write', { filePath: join(rig.cwd, 'a/b/c.txt'), content: 'ok' });
    expect(result.ok).toBe(true);
    expect(readFileSync(join(rig.cwd, 'a/b/c.txt'), 'utf8')).toBe('ok');
  });

  test('a relative path means inside cwd', async () => {
    const rig = makeRig();
    expect((await rig.call('write', { filePath: 'rel.txt', content: 'r' })).ok).toBe(true);
    expect(existsSync(join(rig.cwd, 'rel.txt'))).toBe(true);
  });

  test('no write outside cwd: absolute, ../ and sibling-prefix paths', async () => {
    const rig = makeRig();
    for (const filePath of [
      join(rig.outside, 'x.txt'),
      '../outside/x.txt',
      `${rig.cwd}-evil/x.txt`,
      join(rig.cwd, '..', 'x.txt'),
      '/etc/fyh-should-not-exist',
    ]) {
      const result = await rig.call('write', { filePath, content: 'no' });
      expect(result.ok).toBe(false);
      expect(result.text).toContain('Refusing to write');
    }
    expect(existsSync(join(rig.outside, 'x.txt'))).toBe(false);
    expect(existsSync(`${rig.cwd}-evil`)).toBe(false);
  });

  test('a symlinked folder that leads outside is refused (existing and new files)', async () => {
    const rig = makeRig();
    symlinkSync(rig.outside, join(rig.cwd, 'link'));
    const fresh = await rig.call('write', { filePath: join(rig.cwd, 'link/new.txt'), content: 'no' });
    expect(fresh.ok).toBe(false);
    expect(fresh.text).toContain('symbolic link');
    writeFileSync(join(rig.outside, 'old.txt'), 'orig');
    const overwrite = await rig.call('write', { filePath: join(rig.cwd, 'link/old.txt'), content: 'no' });
    expect(overwrite.ok).toBe(false);
    expect(readFileSync(join(rig.outside, 'old.txt'), 'utf8')).toBe('orig');
    expect(existsSync(join(rig.outside, 'new.txt'))).toBe(false);
  });

  test('a symlinked FILE that leads outside is refused for write and edit', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.outside, 'secret.txt'), 'orig');
    symlinkSync(join(rig.outside, 'secret.txt'), join(rig.cwd, 'f.txt'));
    expect((await rig.call('write', { filePath: 'f.txt', content: 'no' })).ok).toBe(false);
    expect((await rig.call('edit', { filePath: 'f.txt', oldString: 'orig', newString: 'new' })).ok).toBe(false);
    expect(readFileSync(join(rig.outside, 'secret.txt'), 'utf8')).toBe('orig');
  });

  test('a dangling symlink is refused', async () => {
    const rig = makeRig();
    symlinkSync(join(rig.outside, 'nope.txt'), join(rig.cwd, 'dangling.txt'));
    const result = await rig.call('write', { filePath: 'dangling.txt', content: 'x' });
    expect(result.ok).toBe(false);
    expect(result.text).toContain('dangling');
    expect(existsSync(join(rig.outside, 'nope.txt'))).toBe(false);
  });

  test('a symlink that stays inside cwd is fine', async () => {
    const rig = makeRig();
    mkdirSync(join(rig.cwd, 'real'));
    symlinkSync(join(rig.cwd, 'real'), join(rig.cwd, 'alias'));
    expect((await rig.call('write', { filePath: 'alias/f.txt', content: 'in' })).ok).toBe(true);
    expect(readFileSync(join(rig.cwd, 'real/f.txt'), 'utf8')).toBe('in');
  });

  test('an explicitly writable root is writable', async () => {
    const extra = makeRig();
    const rig = makeRig({ writableRoots: [extra.cwd] });
    expect((await rig.call('write', { filePath: join(extra.cwd, 'w.txt'), content: 'w' })).ok).toBe(true);
    expect((await rig.call('write', { filePath: join(extra.outside, 'w.txt'), content: 'w' })).ok).toBe(false);
  });

  test('apply_patch fences every path before writing anything', async () => {
    const rig = makeRig();
    const patch = `*** Begin Patch\n*** Add File: ok.txt\n+fine\n*** Add File: ${join(rig.outside, 'bad.txt')}\n+no\n*** End Patch`;
    const result = await rig.call('apply_patch', { patchText: patch });
    expect(result.ok).toBe(false);
    expect(existsSync(join(rig.cwd, 'ok.txt'))).toBe(false); // nothing applied
    expect(existsSync(join(rig.outside, 'bad.txt'))).toBe(false);
  });

  test('apply_patch refuses a move target outside', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'a.txt'), 'one\n');
    const patch = `*** Begin Patch\n*** Update File: a.txt\n*** Move to: ${join(rig.outside, 'a.txt')}\n@@\n-one\n+two\n*** End Patch`;
    expect((await rig.call('apply_patch', { patchText: patch })).ok).toBe(false);
    expect(readFileSync(join(rig.cwd, 'a.txt'), 'utf8')).toBe('one\n');
  });

  test('bash workdir is fenced like a write', async () => {
    const rig = makeRig();
    const result = await rig.call('bash', { command: 'pwd', workdir: rig.outside });
    expect(result.ok).toBe(false);
    expect(result.text).toContain('Refusing to write');
  });
});

describe('reads', () => {
  test('inside cwd works; outside is refused', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'in.txt'), 'in\n');
    writeFileSync(join(rig.outside, 'out.txt'), 'out\n');
    expect((await rig.call('read', { filePath: join(rig.cwd, 'in.txt') })).ok).toBe(true);
    const refused = await rig.call('read', { filePath: join(rig.outside, 'out.txt') });
    expect(refused.ok).toBe(false);
    expect(refused.text).toContain('Refusing to read');
    expect((await rig.call('read', { filePath: '/etc/passwd' })).ok).toBe(false);
  });

  test('a readable root is readable but not writable', async () => {
    const rig = makeRig();
    const reader = makeRig({ readableRoots: [rig.outside] });
    writeFileSync(join(rig.outside, 'r.txt'), 'r\n');
    expect((await reader.call('read', { filePath: join(rig.outside, 'r.txt') })).ok).toBe(true);
    expect((await reader.call('write', { filePath: join(rig.outside, 'w.txt'), content: 'x' })).ok).toBe(false);
  });

  test('a readable root made after the session began is readable, also below a linked folder', async () => {
    const rig = makeRig();
    symlinkSync(rig.outside, join(rig.home, 'linked'));
    const late = join(rig.home, 'linked', 'channel');
    const reader = makeRig({ readableRoots: [late] });
    expect((await reader.call('read', { filePath: join(late, 'q.md') })).text).not.toContain('Refusing');
    mkdirSync(join(rig.outside, 'channel'));
    writeFileSync(join(late, 'q.md'), 'queued\n');
    expect((await reader.call('read', { filePath: join(late, 'q.md') })).ok).toBe(true);
    expect((await reader.call('read', { filePath: join(rig.outside, 'x.md') })).text).toContain('Refusing to read');
  });

  test('a symlink inside cwd to a file outside cannot be read', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.outside, 'secret.txt'), 'secret\n');
    symlinkSync(join(rig.outside, 'secret.txt'), join(rig.cwd, 'peek.txt'));
    symlinkSync(rig.outside, join(rig.cwd, 'dir'));
    for (const filePath of ['peek.txt', 'dir/secret.txt', 'dir']) {
      const result = await rig.call('read', { filePath });
      expect(result.ok).toBe(false);
      expect(result.text).not.toContain('secret\n');
    }
  });

  test('grep and glob refuse a search root outside; neither follows a symlinked folder out', async () => {
    // The JavaScript fallback engine: a unit test starts no process. The same case on the ripgrep engine, a real child, is
    // tests/integration/agent-tools/search.test.ts.
    const rig = makeRig({ ripgrep: false });
    writeFileSync(join(rig.outside, 'needle.txt'), 'needle\n');
    symlinkSync(rig.outside, join(rig.cwd, 'dir'));
    writeFileSync(join(rig.cwd, 'here.txt'), 'nothing\n');
    expect((await rig.call('grep', { pattern: 'needle', path: rig.outside })).ok).toBe(false);
    expect((await rig.call('glob', { pattern: '*.txt', path: rig.outside })).ok).toBe(false);
    const grep = await rig.call('grep', { pattern: 'needle' });
    expect(grep.text).toBe('No files found');
    const glob = await rig.call('glob', { pattern: '*.txt' });
    expect(glob.text).toContain('here.txt');
    expect(glob.text).not.toContain('needle.txt');
  });

  test('the spill folder is readable (a truncated output points at it)', async () => {
    const rig = makeRig();
    // A spilled file with no process: a list too long to show is spilled by the bound every tool passes through, and the
    // fence judges a path, not who wrote the file. bash's own spill needs the real shell, so it is the integration tier's
    // (tests/integration/agent-tools/bash.test.ts).
    const todos = Array.from({ length: 800 }, (_, i) => ({ content: `todo ${i}`, status: 'pending', priority: 'low' }));
    const big = await rig.call('todowrite', { todos });
    const file = /Full output saved to: (\S+)/.exec(big.text)?.[1];
    expect(file).toBeDefined();
    expect((await rig.call('read', { filePath: file as string, limit: 5 })).ok).toBe(true);
  });
});
