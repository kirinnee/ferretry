/**
 * A person's Approve of one `.mcp.json` server, written into the PROJECT's own `.claude/settings.local.json` through the
 * kernel's REAL `project-files` root on a temp disk (never a real home): exactly one key, every other key kept, and the
 * same file read back as "approved". Nothing outside the project is ever written.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, FerretId, RootHandle } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { ClaudeProjectApprovals } from '../../daemon/lib/project-approvals.ts';
import { ClaudeProjectSettings } from '../../daemon/lib/project-settings.ts';
import manifest from '../../manifest.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world() {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'fy-claude-project-settings-')));
  parents.push(parent);
  const home = join(parent, 'home');
  const project = join(parent, 'project');
  const outside = join(parent, 'outside');
  await mkdir(join(home, 'state'), { recursive: true, mode: 0o700 });
  await mkdir(project, { recursive: true });
  await mkdir(outside, { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'claude-code', worktrees: `${home}-w` },
    ['project-files'],
    () => undefined,
    { projectFiles: manifest.permissions?.projectFiles ?? [] },
  );
  const settings = new ClaudeProjectSettings(
    root => roots.root('project-files', { subfolder: root, within: root }),
    async () => [project],
  );
  const local = join(project, '.claude', 'settings.local.json');
  const through = (wrap: (handle: RootHandle) => RootHandle) =>
    new ClaudeProjectSettings(
      root => wrap(roots.root('project-files', { subfolder: root, within: root })),
      async () => [project],
    );
  return { parent, project, outside, local, settings, through };
}

describe('approving one project server', () => {
  test('a project with no settings gets the one key, in a new file and folder', async () => {
    const w = await world();

    expect(await w.settings.approve({ root: w.project, name: 'docs' })).toEqual({ state: 'approved', changed: true });

    expect(JSON.parse(await readFile(w.local, 'utf8'))).toEqual({ enabledMcpjsonServers: ['docs'] });
  });

  test('an existing file keeps every other key and its indent; only the one list grows', async () => {
    const w = await world();
    await mkdir(join(w.project, '.claude'));
    await writeFile(
      w.local,
      `{\n\t"permissions": { "allow": ["Bash(ls)"] },\n\t"enabledMcpjsonServers": ["old"],\n\t"env": { "A": "1" }\n}\n`,
    );

    expect(await w.settings.approve({ root: w.project, name: 'docs' })).toEqual({ state: 'approved', changed: true });

    const text = await readFile(w.local, 'utf8');
    expect(JSON.parse(text)).toEqual({
      permissions: { allow: ['Bash(ls)'] },
      enabledMcpjsonServers: ['old', 'docs'],
      env: { A: '1' },
    });
    expect(text).toContain('\n\t"permissions"');
  });

  test('approving a server already listed changes nothing; settings.json is never written', async () => {
    const w = await world();
    await mkdir(join(w.project, '.claude'));
    await writeFile(join(w.project, '.claude', 'settings.json'), '{"model":"x"}');
    await w.settings.approve({ root: w.project, name: 'docs' });
    const before = await readFile(w.local, 'utf8');

    expect(await w.settings.approve({ root: w.project, name: 'docs' })).toEqual({ state: 'approved', changed: false });

    expect(await readFile(w.local, 'utf8')).toBe(before);
    expect(await readFile(join(w.project, '.claude', 'settings.json'), 'utf8')).toBe('{"model":"x"}');
    expect((await readdir(join(w.project, '.claude'))).sort()).toEqual(['settings.json', 'settings.local.json']);
  });

  test('a server named __proto__ is a list entry, not a key', async () => {
    const w = await world();

    await w.settings.approve({ root: w.project, name: '__proto__' });

    expect(await readFile(w.local, 'utf8')).toContain('"__proto__"');
    expect(Object.keys(JSON.parse(await readFile(w.local, 'utf8')) as object)).toEqual(['enabledMcpjsonServers']);
  });

  test('the read honours it: the server turns approved once the folder is trusted, and stays pending until then', async () => {
    const w = await world();
    await w.settings.approve({ root: w.project, name: 'docs' });
    const homeOf = (claudeJson: string): RootHandle =>
      ({
        name: 'agent-homes',
        internal: true,
        resolve: (relative: string) => ok(`/home/f1/${relative}` as FencedPath),
        stat: async (path: string) => {
          if (!path.endsWith('.claude.json')) return undefined;
          return { kind: 'file', size: claudeJson.length, modified: '2026-12-05T00:00:00.000Z', mode: 0o600, links: 1 };
        },
        readText: async () => claudeJson,
        lstat: async () => ({
          kind: 'directory',
          size: 1,
          modified: '2026-12-05T00:00:00.000Z',
          mode: 0o700,
          links: 1,
        }),
      }) as unknown as RootHandle;
    const ask = async (claudeJson: string) =>
      await new ClaudeProjectApprovals(
        () => homeOf(claudeJson),
        () => homeOf(claudeJson),
        w.settings,
      ).approvedProjectServers({ ferret: 'f1' as FerretId, root: w.project, servers: ['docs', 'other'] });

    const trusted = await ask(JSON.stringify({ projects: { [w.project]: { hasTrustDialogAccepted: true } } }));
    const untrusted = await ask(JSON.stringify({ projects: {} }));

    expect(trusted).toEqual({ state: 'read', servers: { docs: 'approved', other: 'pending' } });
    expect(untrusted).toEqual({ state: 'read', servers: { docs: 'pending', other: 'pending' } });
  });
});

describe('what is refused, with nothing written', () => {
  test('a folder the kernel will not scope: nothing is written, and the read finds no settings', async () => {
    const w = await world();
    const broken = new ClaudeProjectSettings(
      () => {
        throw new Error('not a folder');
      },
      async () => [w.project],
    );

    expect((await broken.approve({ root: w.project, name: 'docs' })).state).toBe('refused');
    expect(await broken.read(w.project)).toEqual({ state: 'read', keys: [] });
  });

  test.each([
    ['a disk error', Object.assign(new Error('disk'), { code: 'EACCES' }), '(EACCES)'],
    ['a refusal of the root', Object.assign(new Error('root'), { refusal: 'link_escape' }), '(link_escape)'],
    ['an error with no code', new Error('plain'), 'could not be written;'],
  ])('a write that fails with %s is refused in words, quoting nothing', async (_why, failure, shown) => {
    const w = await world();
    const settings = w.through(
      handle =>
        new Proxy(handle, {
          get: (target, key) =>
            key === 'writeBytes'
              ? async () => {
                  throw failure;
                }
              : Reflect.get(target, key),
        }),
    );

    const answer = await settings.approve({ root: w.project, name: 'docs' });

    expect(answer.state).toBe('refused');
    expect(JSON.stringify(answer)).toContain(shown);
    expect(JSON.stringify(answer)).not.toContain(failure.message);
  });

  test('a .claude folder that is a link out of the project', async () => {
    const w = await world();
    await symlink(w.outside, join(w.project, '.claude'));

    const answer = await w.settings.approve({ root: w.project, name: 'docs' });

    expect(answer.state).toBe('refused');
    expect(await readdir(w.outside)).toEqual([]);
  });

  test('a settings.local.json that is a link, out of the project or to a file inside it', async () => {
    const w = await world();
    await mkdir(join(w.project, '.claude'));
    await writeFile(join(w.outside, 'x.json'), '{}');
    await writeFile(join(w.project, 'other.json'), '{}');

    for (const target of [join(w.outside, 'x.json'), join(w.project, 'other.json')]) {
      await rm(w.local, { force: true });
      await symlink(target, w.local);
      expect((await w.settings.approve({ root: w.project, name: 'docs' })).state).toBe('refused');
    }
    expect(await readFile(join(w.outside, 'x.json'), 'utf8')).toBe('{}');
    expect(await readFile(join(w.project, 'other.json'), 'utf8')).toBe('{}');
  });

  test('a folder that is no known project or worktree, however it is spelled, and a name that is not a name', async () => {
    const w = await world();
    await mkdir(join(w.parent, 'stranger'));

    expect((await w.settings.approve({ root: join(w.parent, 'stranger'), name: 'docs' })).state).toBe('refused');
    expect(await readdir(join(w.parent, 'stranger'))).toEqual([]);

    expect((await w.settings.approve({ root: 'relative/project', name: 'docs' })).state).toBe('refused');
    expect((await w.settings.approve({ root: `${w.project}/..`, name: 'docs' })).state).toBe('refused');
    expect((await w.settings.approve({ root: w.project, name: '' })).state).toBe('refused');
    expect((await w.settings.approve({ root: w.project, name: 'a\nb' })).state).toBe('refused');
  });

  test.each([
    ['a file that is not JSON', 'not json'],
    ['a file that is not an object', '[1]'],
    ['an enabled list that is not names', '{"enabledMcpjsonServers":[1]}'],
    ['a server the same file turns off', '{"disabledMcpjsonServers":["docs"]}'],
  ])('%s', async (_why, text) => {
    const w = await world();
    await mkdir(join(w.project, '.claude'));
    await writeFile(w.local, text);

    const answer = await w.settings.approve({ root: w.project, name: 'docs' });

    expect(answer.state).toBe('refused');
    expect(await readFile(w.local, 'utf8')).toBe(text);
    // The refusal says which file and why, and quotes no content.
    expect(JSON.stringify(answer)).not.toContain('not json');
  });

  test('reading a project with no settings finds nothing; a folder that is gone or not absolute is not read at all', async () => {
    const w = await world();

    expect(await w.settings.read(w.project)).toEqual({ state: 'read', keys: [] });
    expect((await w.settings.read(join(w.parent, 'gone'))).state).toBe('unreadable');
    expect((await w.settings.read('relative/path')).state).toBe('unreadable');
  });

  test('reading a project whose settings are a link answers unreadable, quoting nothing', async () => {
    const w = await world();
    await mkdir(join(w.project, '.claude'));
    await writeFile(join(w.outside, 'x.json'), '{"enabledMcpjsonServers":["leaked-name"]}');
    await symlink(join(w.outside, 'x.json'), w.local);

    const read = await w.settings.read(w.project);

    expect(read.state).toBe('unreadable');
    expect(JSON.stringify(read)).not.toContain('leaked-name');
  });
});
