import { afterAll, describe, it } from 'bun:test';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import should from 'should';
import { PosixSessionRootPinner, ProcfsSessionRootPinner } from '@ferretry/kernel/testing';
import { RunnerSessionGit } from '../../../../../daemon/adapters/session/filesystem/index.ts';
import { SessionFilesystem } from '../../../../../daemon/lib/session/filesystem/index.ts';
import { testDiffScratch } from '../../../../support/daemon/diff-scratch.ts';
import { testGitRunner } from '../../../../support/daemon/host-io.ts';
import { cleanupTempDirectories, setupGit, tempRepository } from '../../support/repository.ts';

/**
 * A MARKDOWN FILE THAT GIT IGNORES, on a REAL git folder and the kernel's real pin (docs/grants.md "A Markdown file git ignores
 * may be read"). Git itself says which name is ignored and whether a folder above it is: nothing here reads a rule.
 */
afterAll(async () => {
  await cleanupTempDirectories();
});

const pinner = process.platform === 'linux' ? new ProcfsSessionRootPinner() : new PosixSessionRootPinner();
const filesystem = new SessionFilesystem(pinner, new RunnerSessionGit(testGitRunner(), testDiffScratch));
const ASK = { ignoredMarkdown: true as const };
const TEXT = '# Private notes\n\nnot for the repository\n';

const RULES = [
  '*.local.md',
  '*.local.mdx',
  '!KEEP.local.md',
  'private/',
  'build/',
  '/secret/*',
  '!/secret/KEEP.md',
  '/deep/one/*',
  'plain-*.txt',
  '.env',
  '',
].join('\n');

/** A repository whose `.gitignore` is {@link RULES}, with one file of every kind a viewer can meet. */
async function world() {
  const { root } = await tempRepository('ignored-md');
  await writeFile(path.join(root, '.gitignore'), RULES);
  for (const dir of ['docs', 'private/deep', 'build/out', 'secret/inner', 'deep/one'])
    await mkdir(path.join(root, dir), { recursive: true });
  const files = [
    'PLAN.local.md',
    'KEEP.local.md',
    'docs/PLAN.local.md',
    'docs/PLAN.local.mdx',
    'docs/plain-notes.txt',
    'private/NOTES.md',
    'private/deep/NOTES.local.md',
    'build/out/NOTES.local.md',
    'secret/NOTES.md',
    'secret/KEEP.md',
    'secret/inner/NOTES.md',
    'deep/one/NOTES.md',
    '.env',
  ];
  for (const file of files) await writeFile(path.join(root, file), TEXT);
  await symlink('PLAN.local.md', path.join(root, 'docs/link.local.md'));
  await setupGit(root, 'add', '.gitignore');
  return root;
}

const shown = async (root: string, rel: string) => await filesystem.readFile(root, rel, { ...ASK, edit: true });

describe('an ignored Markdown file, on a real git folder', () => {
  it('should show a file whose own name is ignored while the folder above it is not', async () => {
    const root = await world();

    for (const rel of ['PLAN.local.md', 'docs/PLAN.local.md', 'docs/PLAN.local.mdx']) {
      const view = await shown(root, rel);

      should(view.content).eql(TEXT);
      should(view.ignored).be.true();
      should(view.readOnly).eql('ignored');
      should(view.rule).containEql('.local.md');
    }
  });

  it('should keep a file closed when everything in its folder is ignored though the folder is not (the idiom /secret/*), at any depth', async () => {
    const root = await world();

    for (const rel of ['secret/NOTES.md', 'secret/inner/NOTES.md', 'deep/one/NOTES.md']) {
      const view = await shown(root, rel);

      should(view.content).be.undefined();
      should(view.ignored).be.true();
    }
  });

  it('should show the one name a "!keep" line un-ignores as the ordinary file it is', async () => {
    const root = await world();

    const view = await shown(root, 'secret/KEEP.md');

    should(view.content).eql(TEXT);
    should(view.ignored).be.undefined();
  });

  it('should keep every file closed when the whole repository is ignored (a "*" line)', async () => {
    const root = await world();
    await writeFile(path.join(root, '.gitignore'), '*\n!.gitignore\n');

    const view = await shown(root, 'PLAN.local.md');

    should(view.content).be.undefined();
    should(view.ignored).be.true();
  });

  it('should keep a file INSIDE an ignored folder closed, at any depth', async () => {
    const root = await world();

    for (const rel of ['private/NOTES.md', 'private/deep/NOTES.local.md', 'build/out/NOTES.local.md']) {
      const view = await shown(root, rel);

      should(view.content).be.undefined();
      should(view.ignored).be.true();
    }
  });

  it('should not open a file that is not Markdown, nor the denylist, nor a link', async () => {
    const root = await world();

    should((await shown(root, 'docs/plain-notes.txt')).content).be.undefined();
    const env = await shown(root, '.env');
    should(env.content).be.undefined();
    should(env.denied).be.true();
    await filesystem.readFile(root, 'docs/link.local.md', ASK).then(
      () => should.fail('a link was read', ''),
      (error: { code?: string }) => should(['not_a_file', 'escapes_root']).containEql(error.code),
    );
  });

  it('should leave a file Git does not ignore alone: no mark, and its edit offer', async () => {
    const root = await world();

    for (const rel of ['KEEP.local.md', 'README.md']) {
      const view = await shown(root, rel);

      should(view.content).be.a.String();
      should(view.ignored).be.undefined();
      should(view.readOnly).be.undefined();
      should(typeof view.version).eql('string');
    }
  });

  it('should close when the file stops being ignored or the folder becomes ignored (a changed .gitignore), as Git answers now', async () => {
    const root = await world();
    should((await shown(root, 'docs/PLAN.local.md')).content).eql(TEXT);

    await writeFile(path.join(root, '.gitignore'), `${RULES}\ndocs/\n`);
    const folderNow = await shown(root, 'docs/PLAN.local.md');
    should(folderNow.content).be.undefined();
    should(folderNow.ignored).be.true();

    await writeFile(path.join(root, '.gitignore'), '');
    const noLonger = await shown(root, 'docs/PLAN.local.md');
    should(noLonger.content).eql(TEXT);
    should(noLonger.ignored).be.undefined();
  });

  it('should close when Git cannot answer', async () => {
    const root = await world();
    await writeFile(path.join(root, '.git', 'index'), 'not an index');

    const view = await shown(root, 'docs/PLAN.local.md');

    should(view.content).be.undefined();
  });

  it('should keep a revision, a save-style gate and the listing as they are', async () => {
    const root = await world();

    const head = await filesystem.readFile(root, 'docs/PLAN.local.md', { ...ASK, rev: 'head' });
    should(head.content).be.undefined();
    should(head.ignored).be.true();
    const listing = await filesystem.list(root, 'docs');
    should(listing.entries.find(entry => entry.name === 'PLAN.local.md')?.ignored).be.true();
    await filesystem.list(root, 'private').then(
      () => should.fail('an ignored folder was listed', ''),
      (error: { code?: string }) => should(error.code).eql('ignored'),
    );
  });
});
