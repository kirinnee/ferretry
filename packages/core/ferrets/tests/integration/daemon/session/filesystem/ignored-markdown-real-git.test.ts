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

/** A fresh repository holding `rules` as its `.gitignore` (none: no file) and every name in `files`, a Markdown text each. */
async function repository(rules: string | null, files: readonly string[]): Promise<string> {
  const { root } = await tempRepository('ignored-md-shape');
  if (rules !== null) await writeFile(path.join(root, '.gitignore'), rules);
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), TEXT);
  }
  return root;
}
const closedAt = async (root: string, rel: string): Promise<void> => {
  const view = await filesystem.readFile(root, rel, { ...ASK, edit: true });
  should(view.content).be.undefined();
  should(view.ignored).be.true();
};

describe('every way to ignore a whole folder keeps its Markdown files closed (a real git folder each)', () => {
  const shapes: readonly (readonly [string, string, readonly string[], string])[] = [
    ['the folder itself (private/)', 'private/\n', ['private/a.md', 'private/sub/b.md'], 'private/a.md'],
    ['its contents (/secret/*)', '/secret/*\n', ['secret/a.md', 'secret/sub/b.md'], 'secret/a.md'],
    ['its contents, any depth (/secret/**)', '/secret/**\n', ['secret/a.md', 'secret/s/b.md'], 'secret/s/b.md'],
    ['names with a dot in it (/secret/*.*)', '/secret/*.*\n', ['secret/a.md'], 'secret/a.md'],
    ['a * line at the root', '*\n!.gitignore\n', ['a.md', 'd/b.md'], 'd/b.md'],
    ['an allow-list (* then !*/ then !*.ts)', '*\n!*/\n!*.ts\n', ['a.md', 'd/b.md'], 'd/b.md'],
    ['re-opened and closed again', '/secret/*\n!/secret/sub/\n/secret/sub/*\n', ['secret/sub/b.md'], 'secret/sub/b.md'],
  ];
  for (const [label, rules, files, target] of shapes)
    it(`should stay closed: ${label}`, async () => {
      await closedAt(await repository(rules, files), target);
    });

  it('should stay closed under a nested .gitignore holding *', async () => {
    const root = await repository(null, ['cache/README.md', 'cache/s/x.md', 'cache/.gitignore']);
    await writeFile(path.join(root, 'cache/.gitignore'), '*\n');

    await closedAt(root, 'cache/README.md');
    await closedAt(root, 'cache/s/x.md');
  });

  it('should stay closed under a rule in .git/info/exclude', async () => {
    const root = await repository(null, ['p/a.md', 'q/a.md']);
    await writeFile(path.join(root, '.git/info/exclude'), 'p/*\nq/\n');

    await closedAt(root, 'p/a.md');
    await closedAt(root, 'q/a.md');
  });

  it('should stay closed when ONE file is tracked under the ignored folder (the .gitkeep habit)', async () => {
    const root = await repository('private/\n', ['private/a.md', 'private/sub/b.md', 'private/keep.txt']);
    await setupGit(root, 'add', '-f', 'private/keep.txt');

    await closedAt(root, 'private/a.md');
    await closedAt(root, 'private/sub/b.md');
  });

  it('should stay closed when the SESSION folder is the ignored folder, or is inside it', async () => {
    const root = await repository('private/\n', ['private/a.md', 'private/sub/b.md']);

    await closedAt(path.join(root, 'private'), 'a.md');
    await closedAt(path.join(root, 'private'), 'sub/b.md');
    await closedAt(path.join(root, 'private/sub'), 'b.md');
  });

  it('should stay closed when the session folder is a folder whose contents are all ignored', async () => {
    const root = await repository('/secret/*\n', ['secret/a.md']);

    await closedAt(path.join(root, 'secret'), 'a.md');
  });

  it("should keep a key file in Markdown's coat closed, (credentials.md too: 'credentials' is a denied name), and leave secrets.md readable (real git)", async () => {
    const root = await repository('*.md\n*.markdown\n', [
      'server.key.md',
      'id_ed25519.markdown',
      '.env.md',
      'credentials.md',
      'secrets.md',
    ]);

    for (const rel of ['server.key.md', 'id_ed25519.markdown', '.env.md', 'credentials.md']) {
      const view = await filesystem.readFile(root, rel, { ...ASK, edit: true });
      should(view.content).be.undefined();
      should(view.ignored === true || view.denied === true).be.true();
    }
    const secrets = await filesystem.readFile(root, 'secrets.md', { ...ASK, edit: true });
    should(secrets.content).eql(TEXT);
    should(secrets.ignored).be.true();
  });

  it('should still show a tracked-free ignored name in a folder the rules leave alone (only its own name ignored)', async () => {
    const asterisk = await repository('*.md\n', ['a.md', 'd/b.md']);
    const named = await repository('d/*.md\n', ['d/b.md']);

    for (const [root, rel] of [
      [asterisk, 'd/b.md'],
      [named, 'd/b.md'],
    ] as const) {
      const view = await filesystem.readFile(root, rel, { ...ASK, edit: true });
      should(view.content).eql(TEXT);
      should(view.ignored).be.true();
    }
  });
});
