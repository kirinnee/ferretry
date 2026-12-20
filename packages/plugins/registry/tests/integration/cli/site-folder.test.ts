import { afterEach, beforeEach, describe, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { SiteFolder } from '../../../cli/adapters/site-folder.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'fy-registry-site-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('the folder a site is written into', () => {
  it('should say a folder that is not there is empty, and make it', async () => {
    // Arrange
    const adapter = new SiteFolder();
    const path = join(folder, 'new', 'site');

    // Act
    const before = await adapter.view(path);
    await adapter.ensure(path);
    await adapter.ensure(path);
    const after = await adapter.view(path);

    // Assert
    should(before.exists).be.false();
    should(before.entries).eql([]);
    should(await before.textOf('x')).be.undefined();
    should(after.exists).be.true();
  });

  it('should list two levels without opening a repository, name a link, and read only plain files', async () => {
    // Arrange
    const adapter = new SiteFolder();
    await mkdir(join(folder, 'v0.1', 'deep'), { recursive: true });
    await mkdir(join(folder, '.git', 'objects'), { recursive: true });
    await writeFile(join(folder, 'v0.1', 'servers'), 'list');
    await writeFile(join(folder, 'v0.1', 'deep', 'too-far'), 'x');
    await writeFile(join(folder, 'note.txt'), 'mine');
    await symlink(join(folder, 'note.txt'), join(folder, 'link'));

    // Act
    const view = await adapter.view(folder);

    // Assert
    const seen = view.entries.map(entry => `${entry.kind}:${entry.path}`).toSorted();
    should(seen).eql(['dir:.git', 'dir:v0.1', 'dir:v0.1/deep', 'file:note.txt', 'file:v0.1/servers', 'link:link']);
    should(await view.textOf('v0.1/servers')).equal('list');
    should(await view.textOf('link')).be.undefined();
    should(await view.textOf('v0.1')).be.undefined();
    should(await view.textOf('missing')).be.undefined();
  });

  it('should refuse a link or a file where a folder is wanted, and refuse to read such a folder', async () => {
    // Arrange
    const adapter = new SiteFolder();
    await mkdir(join(folder, 'real'));
    await writeFile(join(folder, 'file'), 'x');
    await symlink(join(folder, 'real'), join(folder, 'link'));

    // Act / Assert
    await adapter.view(join(folder, 'link')).then(
      () => should.fail('', '', 'a link was read'),
      (error: Error) => should(error.message).containEql('link'),
    );
    await adapter.view(join(folder, 'file')).then(
      () => should.fail('', '', 'a file was read'),
      (error: Error) => should(error.message).containEql('not a folder'),
    );
    await adapter.ensure(join(folder, 'link')).then(
      () => should.fail('', '', 'a link was used'),
      (error: Error) => should(error.message).containEql('plain folder'),
    );
    await adapter.ensure(join(folder, 'file')).then(
      () => should.fail('', '', 'a file was used'),
      (error: Error) => should(error.message).containEql('plain folder'),
    );
    await adapter.view(join(folder, 'file', 'inside')).then(
      () => should.fail('', '', 'a path through a file was read'),
      (error: Error) => should(error).be.an.Error(),
    );
    await adapter.ensure(join(folder, 'file', 'inside')).then(
      () => should.fail('', '', 'a file was entered'),
      (error: Error) => should(error).be.an.Error(),
    );
  });
});
