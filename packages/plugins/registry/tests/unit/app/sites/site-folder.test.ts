import { afterEach, describe, expect, it } from 'bun:test';
import { browserDirectoryPicker, siteFolderView, writeSiteFolder } from '../../../../app/features/sites/site-folder.ts';
import { memoryFolder, sitePreview } from './support.ts';
import { ensureDom } from '@ferretry/app/testing';

ensureDom();
const before = Object.getOwnPropertyDescriptor(window, 'showDirectoryPicker');
afterEach(() => {
  if (before === undefined) Reflect.deleteProperty(window, 'showDirectoryPicker');
  else Object.defineProperty(window, 'showDirectoryPicker', before);
});

describe('device folder port', () => {
  it('detects the capability and preserves its window receiver and readwrite options', async () => {
    Reflect.deleteProperty(window, 'showDirectoryPicker');
    expect(browserDirectoryPicker()).toBeUndefined();
    const folder = memoryFolder();
    let receiver: unknown;
    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      value: function (this: unknown, options: unknown) {
        receiver = this;
        expect(options).toEqual({ mode: 'readwrite' });
        return Promise.resolve(folder.handle);
      },
    });
    expect(await browserDirectoryPicker()?.({ mode: 'readwrite' })).toBe(folder.handle);
    expect(receiver).toBe(window);
  });
  it('lists two levels, names .git only, and reads files without opening deeper directories', async () => {
    const folder = memoryFolder('site', {
      '.git/config': 'do not read',
      'README.md': 'readme',
      'v0.1/servers': 'list',
      'foreign/deeper/file': 'private',
    });
    const view = await siteFolderView(folder.handle);
    expect(view.entries).toEqual([
      { path: '.git', kind: 'dir' },
      { path: 'README.md', kind: 'file' },
      { path: 'v0.1', kind: 'dir' },
      { path: 'v0.1/servers', kind: 'file' },
      { path: 'foreign', kind: 'dir' },
      { path: 'foreign/deeper', kind: 'dir' },
    ]);
    expect(await view.textOf('README.md')).toBe('readme');
    expect(await view.textOf('v0.1/servers')).toBe('list');
    expect(await view.textOf('missing')).toBeUndefined();
    expect(await view.textOf('.git/config')).toBeUndefined();
    folder.failReading('README.md');
    expect(await view.textOf('README.md')).toBeUndefined();
  });
  it('writes the exact preview with v0.1 first and ledger last, then allows an unchanged repeat', async () => {
    const preview = await sitePreview();
    const folder = memoryFolder();
    const result = await writeSiteFolder(folder.handle, [...preview.files.slice(3), ...preview.files.slice(0, 3)]);
    expect(result.ok).toBe(true);
    expect(folder.creates).toEqual(['v0.1']);
    expect(folder.writes).toEqual(preview.files);
    expect(folder.closed).toEqual(preview.files.map(file => file.path));
    expect((await writeSiteFolder(folder.handle, preview.files)).ok).toBe(true);
  });
  it('uses the shared plan: refuses strangers or changed files without creating or writing anything', async () => {
    const preview = await sitePreview();
    const stranger = memoryFolder('mine', { 'my-notes.txt': 'mine' });
    expect(await writeSiteFolder(stranger.handle, preview.files)).toMatchObject({ ok: false, names: ['my-notes.txt'] });
    expect(stranger.creates).toEqual([]);
    expect(stranger.writes).toEqual([]);
    const changed = memoryFolder('changed', Object.fromEntries(preview.files.map(file => [file.path, file.text])));
    changed.data.set('v0.1/servers', 'hand edited');
    expect(await writeSiteFolder(changed.handle, preview.files)).toMatchObject({ ok: false, names: ['v0.1/servers'] });
    expect(changed.writes).toEqual([]);
  });
  it('refuses unexpected preview paths before touching the folder', async () => {
    const folder = memoryFolder();
    expect(await writeSiteFolder(folder.handle, [{ path: '../outside', text: 'never' }])).toMatchObject({
      ok: false,
      names: ['../outside'],
    });
    expect(folder.creates).toEqual([]);
  });
  it('propagates a partial write failure without deleting anything or writing a fresh ledger', async () => {
    const preview = await sitePreview();
    const folder = memoryFolder();
    folder.failWriting('ferretry-registry.json');
    await expect(writeSiteFolder(folder.handle, preview.files)).rejects.toThrow('unwritable fixture');
    expect(folder.writes).toEqual(preview.files.slice(0, 1));
    expect(folder.data.has('.ferretry-site.json')).toBe(false);
    expect(folder.aborted).toEqual(['ferretry-registry.json']);
  });
  it('preserves the write failure even when releasing the failed stream also fails', async () => {
    const preview = await sitePreview();
    const folder = memoryFolder();
    folder.failWriting('v0.1/servers');
    folder.failAborting();
    await expect(writeSiteFolder(folder.handle, preview.files)).rejects.toThrow('unwritable fixture');
    expect(folder.aborted).toEqual(['v0.1/servers']);
    expect(folder.writes).toEqual([]);
  });
});
