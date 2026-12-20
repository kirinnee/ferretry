/**
 * The `fleet` root (Runtimes' internal `<home>/fleet`) and the `harness-home` root (a harness's own home on this
 * machine, read-only): the same descriptor-checked rules every root keeps — no `..`, no link out, no device file, no
 * cross-root escape, an owner's root refused inside the fence — and each held by Runtimes alone.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { FencedPath } from '../../../contract/bound.ts';
import type { RootHandle, RootName, RootsPort } from '../../../contract/ports.ts';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import {
  ensureInternalRootBases,
  mayHoldRoot,
  RootError,
  type RootsOptions,
  rootsPortFor,
} from '../../../host/roots.ts';
import { scopedSubfolder } from '../../../host/roots.ts';
import { harnessFileGrant } from '../../../host/root-rules.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function fresh() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fleet-roots-`));
  parents.push(parent);
  const home = `${parent}/home`;
  await mkdir(`${home}/state`, { recursive: true, mode: 0o700 });
  await mkdir(`${home}/config`, { recursive: true, mode: 0o700 });
  const fs = nodeFs(() => crypto.randomUUID());
  const port = (plugin: string, declared: readonly RootName[], options: RootsOptions = {}): RootsPort =>
    rootsPortFor(fs, { home, plugin, worktrees: `${home}-worktrees` }, declared, () => undefined, options);
  return { parent, home, fs, port };
}

const resolved = (root: RootHandle, path: string): FencedPath => {
  const answer = root.resolve(path);
  if (!answer.ok) throw new Error(answer.error);
  return answer.value;
};
const modeOf = async (path: string): Promise<number> => (await lstat(path)).mode & 0o777;

describe('the fleet root', () => {
  test('its base is <home>/fleet, made 0700 by the kernel, internal and writable through the handle', async () => {
    const f = await fresh();
    expect(await ensureInternalRootBases(f.fs, { home: f.home, plugin: 'runtimes' }, ['fleet'])).toEqual([]);
    expect(await modeOf(`${f.home}/fleet`)).toBe(0o700);
    const fleet = f.port('runtimes', ['fleet']).root('fleet');
    expect(fleet.internal).toBe(true);
    await fleet.writeText(resolved(fleet, 'ids.json'), '{}\n');
    expect(await readFile(`${f.home}/fleet/ids.json`, 'utf8')).toBe('{}\n');
    expect(await fleet.readText(resolved(fleet, 'ids.json'))).toBe('{}\n');
  });

  test('it is Runtimes’ alone: another plugin that declares it is refused, and so is one that does not', async () => {
    const f = await fresh();
    expect(mayHoldRoot('runtimes', 'fleet')).toBe(true);
    expect(mayHoldRoot('claude-code', 'fleet')).toBe(false);
    expect(() => f.port('claude-code', ['fleet']).root('fleet')).toThrow(new RootError('not_declared'));
    expect(() => f.port('runtimes', []).root('fleet')).toThrow(new RootError('not_declared'));
    // nor is its base made for another plugin
    expect(await ensureInternalRootBases(f.fs, { home: f.home, plugin: 'claude-code' }, ['fleet'])).toEqual([]);
    await expect(lstat(`${f.home}/fleet`)).rejects.toThrow();
  });

  test('`..`, an absolute path and NUL are refused before anything is touched', async () => {
    const f = await fresh();
    const fleet = f.port('runtimes', ['fleet']).root('fleet');
    expect(fleet.resolve('../config/runtimes.yaml')).toEqual({ ok: false, error: expect.any(String) });
    expect(fleet.resolve('/etc/passwd').ok).toBe(false);
    expect(fleet.resolve('bin/\0x').ok).toBe(false);
  });

  test('a link inside it that points out of it — into config/, state/ or outside the home — is never followed', async () => {
    const f = await fresh();
    await ensureInternalRootBases(f.fs, { home: f.home, plugin: 'runtimes' }, ['fleet']);
    await writeFile(`${f.home}/config/runtimes.yaml`, 'secret-free: true\n');
    await writeFile(`${f.parent}/outside.txt`, 'outside\n');
    await symlink(`${f.home}/config`, `${f.home}/fleet/to-config`);
    await symlink(`${f.home}/state`, `${f.home}/fleet/to-state`);
    await symlink(`${f.parent}/outside.txt`, `${f.home}/fleet/outside.txt`);
    const fleet = f.port('runtimes', ['fleet']).root('fleet');
    await expect(fleet.readText(resolved(fleet, 'to-config/runtimes.yaml'))).rejects.toThrow(RootError);
    await expect(fleet.writeText(resolved(fleet, 'to-state/planted.json'), '{}')).rejects.toThrow(RootError);
    await expect(fleet.readText(resolved(fleet, 'outside.txt'))).rejects.toThrow(RootError);
    await expect(lstat(`${f.home}/state/planted.json`)).rejects.toThrow();
    // the link itself is reported as a link, never as what it points at
    expect((await fleet.lstat(resolved(fleet, 'outside.txt')))?.kind).toBe('symlink');
  });

  test('a fleet base that is itself a link (to a folder outside the home) is refused, made or not', async () => {
    const f = await fresh();
    await mkdir(`${f.parent}/elsewhere`, { mode: 0o700 });
    await symlink(`${f.parent}/elsewhere`, `${f.home}/fleet`);
    const refusals = await ensureInternalRootBases(f.fs, { home: f.home, plugin: 'runtimes' }, ['fleet']);
    expect(refusals.map(item => item.name)).toEqual(['fleet']);
    const fleet = f.port('runtimes', ['fleet']).root('fleet');
    await expect(fleet.writeText(resolved(fleet, 'ids.json'), '{}')).rejects.toThrow(RootError);
    await expect(lstat(`${f.parent}/elsewhere/ids.json`)).rejects.toThrow();
  });

  test('a handle scoped to ONE runtime home reaches that home and nothing beside it', async () => {
    const f = await fresh();
    await ensureInternalRootBases(f.fs, { home: f.home, plugin: 'runtimes' }, ['fleet']);
    const port = f.port('runtimes', ['fleet']);
    const mine = port.root('fleet', { subfolder: 'homes/abc' });
    await mine.writeText(resolved(mine, 'settings.json'), '{}\n');
    expect(await readFile(`${f.home}/fleet/homes/abc/settings.json`, 'utf8')).toBe('{}\n');
    expect(mine.resolve('../other/settings.json').ok).toBe(false);
    // an escaping scope resolves nothing at all
    expect(scopedSubfolder('fleet', '../state')).toBeUndefined();
    expect(scopedSubfolder('fleet', '/abs')).toBeUndefined();
    expect(port.root('fleet', { subfolder: '../state' }).resolve('x').ok).toBe(false);
    // a link put where the scoped home should be is refused, not followed
    await mkdir(`${f.parent}/elsewhere`);
    await symlink(`${f.parent}/elsewhere`, `${f.home}/fleet/homes/linked`);
    const linked = port.root('fleet', { subfolder: 'homes/linked' });
    await expect(linked.writeText(resolved(linked, 'settings.json'), '{}')).rejects.toThrow(RootError);
    await expect(lstat(`${f.parent}/elsewhere/settings.json`)).rejects.toThrow();
  });
});

describe('the harness-home root', () => {
  test('a harness’s own home outside the home is read through the handle, and never written', async () => {
    const f = await fresh();
    const claude = `${f.parent}/owner/.claude`;
    await mkdir(`${claude}/skills/one`, { recursive: true });
    await writeFile(`${claude}/CLAUDE.md`, '# mine\n');
    const handle = f.port('runtimes', ['harness-home']).root('harness-home', { subfolder: claude });
    expect(handle.internal).toBe(false);
    expect(await handle.readText(resolved(handle, 'CLAUDE.md'))).toBe('# mine\n');
    expect(await handle.list(resolved(handle, 'skills'))).toEqual(['one']);
    await expect(handle.writeText(resolved(handle, 'CLAUDE.md'), 'changed')).rejects.toThrow(
      new RootError('read_only'),
    );
    await expect(handle.remove(resolved(handle, 'CLAUDE.md'))).rejects.toThrow(RootError);
    expect(await readFile(`${claude}/CLAUDE.md`, 'utf8')).toBe('# mine\n');
  });

  test('Logins opens one declared harness file with no harness-home declaration, and never holds the root', async () => {
    const f = await fresh();
    const held = (plugin: string) => mayHoldRoot(plugin, 'harness-home');
    expect(harnessFileGrant('runtimes', held('runtimes'), '/home/owner')).toEqual({ mayHold: true });
    expect(harnessFileGrant('logins', held('logins'), '/home/owner')).toEqual({
      mayHold: true,
      pin: '/home/owner/.claude/.credentials.json',
    });
    expect(harnessFileGrant('logins', false, undefined)).toEqual({ mayHold: true, pin: null });
    expect(harnessFileGrant('claude-code', held('claude-code'), '/home/owner')).toEqual({ mayHold: false });
    expect(mayHoldRoot('logins', 'harness-home')).toBe(false);
    // Logins' real manifest roots: `credentials` only. Neither a root of harness-home nor another file comes with the grant.
    const port = f.port('logins', ['credentials'], {
      harnessFiles: ['.credentials.json'],
      ownerHome: () => '/home/owner',
    });
    expect(() => port.root('harness-home', { subfolder: '/x' })).toThrow(new RootError('not_declared'));
    expect(() => port.harnessFile('/home/owner/.claude/.credentials.json')).not.toThrow();
    expect(() => port.harnessFile('/home/owner/.claude/other.json')).toThrow(new RootError('not_declared'));
    const other = f.port('claude-code', ['harness-home'], { harnessFiles: ['.credentials.json'] });
    expect(() => other.harnessFile('/home/owner/.claude/.credentials.json')).toThrow(new RootError('not_declared'));
  });

  test('Logins’ one file is pinned to the owner’s default Claude credential file, not any file of that name', async () => {
    const f = await fresh();
    const options = { harnessFiles: ['.credentials.json'], ownerHome: () => '/home/owner' };
    const port = f.port('logins', ['credentials'], options);
    for (const path of [
      '/home/owner/.credentials.json',
      '/home/owner/.codex/.credentials.json',
      '/home/owner/.claude/nested/.credentials.json',
      '/home/other/.claude/.credentials.json',
      '/etc/.credentials.json',
    ])
      expect(() => port.harnessFile(path)).toThrow(new RootError('outside'));
    // No owner home known, or the kernel's stand-in for it (`/`): the pin has nothing to name, so nothing opens (fails closed).
    const unpinned = f.port('logins', ['credentials'], { harnessFiles: ['.credentials.json'] });
    expect(() => unpinned.harnessFile('/home/owner/.claude/.credentials.json')).toThrow(new RootError('outside'));
    const atRoot = f.port('logins', ['credentials'], { ...options, ownerHome: () => '/' });
    expect(() => atRoot.harnessFile('/.claude/.credentials.json')).toThrow(new RootError('outside'));
    // Runtimes (which holds the root) keeps its own rule: any declared name beside a harness home.
    const runtimes = f.port('runtimes', ['harness-home'], options);
    expect(() => runtimes.harnessFile('/home/other/.claude/.credentials.json')).not.toThrow();
  });

  test('Logins’ file is judged on the REAL folder: a linked .claude or a linked leaf is refused, a linked home holds', async () => {
    const f = await fresh();
    const owner = `${f.parent}/owner`;
    const elsewhere = `${f.parent}/elsewhere`;
    await mkdir(`${owner}/.claude`, { recursive: true });
    await mkdir(elsewhere, { recursive: true });
    await writeFile(`${owner}/.claude/.credentials.json`, '{"claudeAiOauth":{}}');
    await writeFile(`${elsewhere}/.credentials.json`, '{"other":true}');
    const options = (home: string) => ({ harnessFiles: ['.credentials.json'], ownerHome: () => home });
    const open = async (home: string) =>
      await f
        .port('logins', ['credentials'], options(home))
        .harnessFile(`${home}/.claude/.credentials.json`)
        .readText();
    expect(await open(owner)).toBe('{"claudeAiOauth":{}}');
    // The owner's home reached through a link is still the owner's home: only the pin's own folder is compared under it.
    await symlink(owner, `${f.parent}/home-link`);
    expect(await open(`${f.parent}/home-link`)).toBe('{"claudeAiOauth":{}}');
    // A link where `.claude` should be: the handle would resolve to the other folder, which is not the pinned one.
    const linkedHome = `${f.parent}/linked-owner`;
    await mkdir(linkedHome);
    await symlink(elsewhere, `${linkedHome}/.claude`);
    await expect(open(linkedHome)).rejects.toThrow(RootError);
    // A link where the leaf should be is refused as before.
    const leafHome = `${f.parent}/leaf-owner`;
    await mkdir(`${leafHome}/.claude`, { recursive: true });
    await symlink(`${elsewhere}/.credentials.json`, `${leafHome}/.claude/.credentials.json`);
    await expect(open(leafHome)).rejects.toThrow(RootError);
    // An owner home that does not exist holds nothing.
    await expect(open(`${f.parent}/nobody`)).rejects.toThrow();
  });

  test('it is Runtimes’ alone: another plugin that declares it is refused, and so is one that does not', async () => {
    const f = await fresh();
    expect(mayHoldRoot('runtimes', 'fleet')).toBe(true);
    expect(mayHoldRoot('claude-code', 'fleet')).toBe(false);
    expect(() => f.port('claude-code', ['fleet']).root('fleet')).toThrow(new RootError('not_declared'));
    expect(() => f.port('runtimes', []).root('fleet')).toThrow(new RootError('not_declared'));
    // nor is its base made for another plugin
    expect(await ensureInternalRootBases(f.fs, { home: f.home, plugin: 'claude-code' }, ['fleet'])).toEqual([]);
    await expect(lstat(`${f.home}/fleet`)).rejects.toThrow();
  });

  test('`..`, an absolute path and NUL are refused before anything is touched', async () => {
    const f = await fresh();
    const fleet = f.port('runtimes', ['fleet']).root('fleet');
    expect(fleet.resolve('../config/runtimes.yaml')).toEqual({ ok: false, error: expect.any(String) });
    expect(fleet.resolve('/etc/passwd').ok).toBe(false);
    expect(fleet.resolve('bin/\0x').ok).toBe(false);
  });

  test('a link inside it that points out of it — into config/, state/ or outside the home — is never followed', async () => {
    const f = await fresh();
    await ensureInternalRootBases(f.fs, { home: f.home, plugin: 'runtimes' }, ['fleet']);
    await writeFile(`${f.home}/config/runtimes.yaml`, 'secret-free: true\n');
    await writeFile(`${f.parent}/outside.txt`, 'outside\n');
    await symlink(`${f.home}/config`, `${f.home}/fleet/to-config`);
    await symlink(`${f.home}/state`, `${f.home}/fleet/to-state`);
    await symlink(`${f.parent}/outside.txt`, `${f.home}/fleet/outside.txt`);
    const fleet = f.port('runtimes', ['fleet']).root('fleet');
    await expect(fleet.readText(resolved(fleet, 'to-config/runtimes.yaml'))).rejects.toThrow(RootError);
    await expect(fleet.writeText(resolved(fleet, 'to-state/planted.json'), '{}')).rejects.toThrow(RootError);
    await expect(fleet.readText(resolved(fleet, 'outside.txt'))).rejects.toThrow(RootError);
    await expect(lstat(`${f.home}/state/planted.json`)).rejects.toThrow();
    // the link itself is reported as a link, never as what it points at
    expect((await fleet.lstat(resolved(fleet, 'outside.txt')))?.kind).toBe('symlink');
  });

  test('a fleet base that is itself a link (to a folder outside the home) is refused, made or not', async () => {
    const f = await fresh();
    await mkdir(`${f.parent}/elsewhere`, { mode: 0o700 });
    await symlink(`${f.parent}/elsewhere`, `${f.home}/fleet`);
    const refusals = await ensureInternalRootBases(f.fs, { home: f.home, plugin: 'runtimes' }, ['fleet']);
    expect(refusals.map(item => item.name)).toEqual(['fleet']);
    const fleet = f.port('runtimes', ['fleet']).root('fleet');
    await expect(fleet.writeText(resolved(fleet, 'ids.json'), '{}')).rejects.toThrow(RootError);
    await expect(lstat(`${f.parent}/elsewhere/ids.json`)).rejects.toThrow();
  });

  test('a handle scoped to ONE runtime home reaches that home and nothing beside it', async () => {
    const f = await fresh();
    await ensureInternalRootBases(f.fs, { home: f.home, plugin: 'runtimes' }, ['fleet']);
    const port = f.port('runtimes', ['fleet']);
    const mine = port.root('fleet', { subfolder: 'homes/abc' });
    await mine.writeText(resolved(mine, 'settings.json'), '{}\n');
    expect(await readFile(`${f.home}/fleet/homes/abc/settings.json`, 'utf8')).toBe('{}\n');
    expect(mine.resolve('../other/settings.json').ok).toBe(false);
    // an escaping scope resolves nothing at all
    expect(scopedSubfolder('fleet', '../state')).toBeUndefined();
    expect(scopedSubfolder('fleet', '/abs')).toBeUndefined();
    expect(port.root('fleet', { subfolder: '../state' }).resolve('x').ok).toBe(false);
    // a link put where the scoped home should be is refused, not followed
    await mkdir(`${f.parent}/elsewhere`);
    await symlink(`${f.parent}/elsewhere`, `${f.home}/fleet/homes/linked`);
    const linked = port.root('fleet', { subfolder: 'homes/linked' });
    await expect(linked.writeText(resolved(linked, 'settings.json'), '{}')).rejects.toThrow(RootError);
    await expect(lstat(`${f.parent}/elsewhere/settings.json`)).rejects.toThrow();
  });
});

describe('the harness-home root', () => {
  test('a harness’s own home outside the home is read through the handle, and never written', async () => {
    const f = await fresh();
    const claude = `${f.parent}/owner/.claude`;
    await mkdir(`${claude}/skills/one`, { recursive: true });
    await writeFile(`${claude}/CLAUDE.md`, '# mine\n');
    const handle = f.port('runtimes', ['harness-home']).root('harness-home', { subfolder: claude });
    expect(handle.internal).toBe(false);
    expect(await handle.readText(resolved(handle, 'CLAUDE.md'))).toBe('# mine\n');
    expect(await handle.list(resolved(handle, 'skills'))).toEqual(['one']);
    await expect(handle.writeText(resolved(handle, 'CLAUDE.md'), 'changed')).rejects.toThrow(
      new RootError('read_only'),
    );
    await expect(handle.remove(resolved(handle, 'CLAUDE.md'))).rejects.toThrow(RootError);
    expect(await readFile(`${claude}/CLAUDE.md`, 'utf8')).toBe('# mine\n');
  });

  test('Logins may open one declared harness file but never hold the root', async () => {
    const f = await fresh();
    const held = (plugin: string) => mayHoldRoot(plugin, 'harness-home');
    expect(harnessFileGrant('runtimes', held('runtimes'), '/home/owner')).toEqual({ mayHold: true });
    expect(harnessFileGrant('logins', held('logins'), '/home/owner')).toEqual({
      mayHold: true,
      pin: '/home/owner/.claude/.credentials.json',
    });
    expect(harnessFileGrant('logins', false, undefined)).toEqual({ mayHold: true, pin: null });
    expect(harnessFileGrant('logins', false, 'relative')).toEqual({ mayHold: true, pin: null });
    expect(harnessFileGrant('claude-code', held('claude-code'), '/home/owner')).toEqual({ mayHold: false });
    expect(mayHoldRoot('logins', 'harness-home')).toBe(false);
    const port = f.port('logins', ['harness-home'], {
      harnessFiles: ['.credentials.json'],
      ownerHome: () => '/home/owner',
    });
    expect(() => port.root('harness-home', { subfolder: '/x' })).toThrow(new RootError('not_declared'));
    expect(() => port.harnessFile('/home/owner/.claude/.credentials.json')).not.toThrow();
    expect(() => port.harnessFile('/home/owner/.claude/other.json')).toThrow(new RootError('not_declared'));
    const other = f.port('claude-code', ['harness-home'], { harnessFiles: ['.credentials.json'] });
    expect(() => other.harnessFile('/home/owner/.claude/.credentials.json')).toThrow(new RootError('not_declared'));
  });

  test('Logins’ one file is pinned to the owner’s default Claude credential file, not any file of that name', async () => {
    const f = await fresh();
    const options = { harnessFiles: ['.credentials.json'], ownerHome: () => '/home/owner' };
    const port = f.port('logins', ['harness-home'], options);
    for (const path of [
      '/home/owner/.credentials.json',
      '/home/owner/.codex/.credentials.json',
      '/home/owner/.claude/nested/.credentials.json',
      '/home/other/.claude/.credentials.json',
      '/etc/.credentials.json',
    ])
      expect(() => port.harnessFile(path)).toThrow(new RootError('outside'));
    // No owner home known: the pin has nothing to name, so nothing opens (fails closed).
    const unpinned = f.port('logins', ['harness-home'], { harnessFiles: ['.credentials.json'] });
    expect(() => unpinned.harnessFile('/home/owner/.claude/.credentials.json')).toThrow(new RootError('outside'));
    // Runtimes (which holds the root) keeps its own rule: any declared name beside a harness home.
    const runtimes = f.port('runtimes', ['harness-home'], options);
    expect(() => runtimes.harnessFile('/home/other/.claude/.credentials.json')).not.toThrow();
  });

  test('it is Runtimes’ alone, and its scope must be an absolute folder', async () => {
    const f = await fresh();
    expect(mayHoldRoot('claude-code', 'harness-home')).toBe(false);
    expect(() => f.port('claude-code', ['harness-home']).root('harness-home', { subfolder: '/x' })).toThrow(
      new RootError('not_declared'),
    );
    const port = f.port('runtimes', ['harness-home']);
    expect(port.root('harness-home', { subfolder: 'relative/.claude' }).resolve('CLAUDE.md').ok).toBe(false);
    expect(port.root('harness-home').resolve('CLAUDE.md').ok).toBe(false);
  });

  test('a harness home inside the fence (the daemon’s own home, a runtime home under fleet/) is refused', async () => {
    const f = await fresh();
    await mkdir(`${f.home}/fleet/homes/abc`, { recursive: true, mode: 0o700 });
    await writeFile(`${f.home}/fleet/homes/abc/CLAUDE.md`, 'x');
    const port = f.port('runtimes', ['harness-home']);
    for (const subfolder of [f.home, `${f.home}/fleet/homes/abc`]) {
      const handle = port.root('harness-home', { subfolder });
      const answer = handle.resolve('CLAUDE.md');
      if (answer.ok) await expect(handle.readText(answer.value)).rejects.toThrow(RootError);
    }
  });

  test('a link in a harness home that points into the fence is never followed', async () => {
    const f = await fresh();
    const claude = `${f.parent}/owner/.claude`;
    await mkdir(claude, { recursive: true });
    await mkdir(`${f.home}/state/logins`, { recursive: true });
    await writeFile(`${f.home}/state/logins/token.json`, '{"not":"for you"}');
    await symlink(`${f.home}/state/logins/token.json`, `${claude}/settings.json`);
    const handle = f.port('runtimes', ['harness-home']).root('harness-home', { subfolder: claude });
    await expect(handle.readText(resolved(handle, 'settings.json'))).rejects.toThrow(RootError);
  });
});
