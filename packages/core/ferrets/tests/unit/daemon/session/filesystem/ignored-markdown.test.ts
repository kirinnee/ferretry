import { describe, it } from 'bun:test';
import should from 'should';
import {
  AGENT_READ_FENCE,
  isMarkdownName,
  MAX_FILE_BYTES,
  IGNORE_PROBE_NAMES,
  ownNameIsTheIgnoredOne,
  parentPaths,
  SessionFilesystem,
} from '../../../../../daemon/lib/session/filesystem/index.ts';
import {
  directory,
  FakeRootPinner,
  FakeSessionGit,
  type FakeNode,
  textFile,
  treeOf,
  type SessionGitScript,
} from './support.ts';

/**
 * A MARKDOWN FILE THAT GIT IGNORES, shown to a person who asked (docs/grants.md "A Markdown file git ignores may be read").
 * The domain's half: what Git is asked, what is answered for each kind of name, and that every doubt is closed. Git's own
 * answers are scripted here; a real git folder answers the same questions in the integration test beside the route.
 */
const CWD = '/home/kirin/session';
const TEXT = '# Notes\n\nprivate thoughts\n';

/** Git says these names (and only these) are ignored. */
const ignoring =
  (...names: string[]): SessionGitScript['ignoredPaths'] =>
  (_cwd, rels) =>
    new Set(rels.filter(rel => names.includes(rel)));

const viewer = (nodes: readonly (readonly [string, FakeNode])[], git: SessionGitScript) => {
  const sessionGit = new FakeSessionGit({ ignoreRule: () => '.gitignore:2: NOTES.md', ...git });
  return {
    filesystem: new SessionFilesystem(new FakeRootPinner({ tree: treeOf(...nodes) }), sessionGit),
    git: sessionGit,
  };
};
const docs = [
  ['docs', directory([])],
  ['docs/NOTES.md', textFile(TEXT)],
] as const;
const ASK = { ignoredMarkdown: true as const };

describe('the names', () => {
  it('should tell a Markdown file by its own last name, and a bare extension is no name', () => {
    for (const name of ['a.md', 'docs/a.mdx', 'x/y/README.markdown', 'NOTES.MD'])
      should(isMarkdownName(name)).be.true();
    for (const name of ['a.txt', '.md', 'docs/.md', 'md', 'a.md/b', 'a.md.bak', 'notes.mdc'])
      should(isMarkdownName(name)).be.false();
    should(parentPaths('a/b/c.md')).eql(['a', 'a/b']);
    should(parentPaths('c.md')).eql([]);
  });
});

describe('an ignored Markdown file, asked for by a person', () => {
  it('should show its text, say it is ignored, give no edit and name the rule', async () => {
    const { filesystem } = viewer(docs, { ignoredPaths: ignoring('docs/NOTES.md') });

    const view = await filesystem.readFile(CWD, 'docs/NOTES.md', { ...ASK, edit: true });

    should(view.content).eql(TEXT);
    should(view.ignored).be.true();
    should(view.reason).eql('ignored');
    should(view.readOnly).eql('ignored');
    should(view.rule).containEql('NOTES.md');
    should(typeof view.version).eql('string');
  });

  it('should keep it closed when nobody asked, exactly as today', async () => {
    const { filesystem } = viewer(docs, { ignoredPaths: ignoring('docs/NOTES.md') });

    const view = await filesystem.readFile(CWD, 'docs/NOTES.md', { edit: true });

    should(view.content).be.undefined();
    should(view.ignored).be.true();
    should(view.version).be.undefined();
  });

  it('should show .mdx and .markdown too, and never another kind of file', async () => {
    const nodes = [
      ['a.mdx', textFile(TEXT)],
      ['b.markdown', textFile(TEXT)],
      ['c.txt', textFile(TEXT)],
      ['d.md.txt', textFile(TEXT)],
    ] as const;
    const { filesystem } = viewer(nodes, { ignoredPaths: ignoring('a.mdx', 'b.markdown', 'c.txt', 'd.md.txt') });

    should((await filesystem.readFile(CWD, 'a.mdx', ASK)).content).eql(TEXT);
    should((await filesystem.readFile(CWD, 'b.markdown', ASK)).content).eql(TEXT);
    should((await filesystem.readFile(CWD, 'c.txt', ASK)).content).be.undefined();
    should((await filesystem.readFile(CWD, 'd.md.txt', ASK)).content).be.undefined();
  });

  it('should keep a file INSIDE an ignored folder closed: git ignores the file too, and the folder is told apart by its own answer', async () => {
    const { filesystem, git } = viewer(docs, { ignoredPaths: ignoring('docs', 'docs/NOTES.md') });

    const view = await filesystem.readFile(CWD, 'docs/NOTES.md', ASK);

    should(view.content).be.undefined();
    should(view.ignored).be.true();
    // The question was asked about the folder above the file, by name.
    should(git.ignoreCalls.some(call => call.rels.includes('docs'))).be.true();
  });

  it('should keep it closed when everything in its folder is ignored but not the folder (/secret/*), and open it when only its name is', async () => {
    // Everything under docs/ is ignored: the file's name AND the made-up name beside it.
    const contents = viewer(docs, {
      ignoredPaths: (_cwd, rels) => new Set(rels.filter(rel => rel.startsWith('docs/'))),
    });
    const closed = await contents.filesystem.readFile(CWD, 'docs/NOTES.md', ASK);
    should(closed.content).be.undefined();
    should(closed.ignored).be.true();
    // Only the file's own name is ignored (a *.md-style rule, or a `!keep` line un-ignoring the rest): shown.
    const named = viewer(docs, { ignoredPaths: ignoring('docs/NOTES.md') });
    should((await named.filesystem.readFile(CWD, 'docs/NOTES.md', ASK)).content).eql(TEXT);
  });

  it('should keep it closed on three more shapes: a tracked file under the folder, the session folder itself, a rule on names with a dot', async () => {
    const closed = async (ignoredPaths: SessionGitScript['ignoredPaths']): Promise<void> => {
      const { filesystem } = viewer(docs, { ignoredPaths });
      const view = await filesystem.readFile(CWD, 'docs/NOTES.md', ASK);
      should(view.content).be.undefined();
      should(view.ignored).be.true();
    };
    // One tracked file in an ignored folder: plain check-ignore says the folder is NOT ignored, --no-index says it is. The folder is asked the second way.
    await closed(
      (_cwd, rels, _call, noIndex) =>
        new Set(rels.filter(rel => rel === 'docs/NOTES.md' || (noIndex && rel === 'docs'))),
    );
    // The session folder is itself the ignored one (or sits under it): no folder above the file in its own path says so.
    await closed(
      (_cwd, rels, _call, noIndex) => new Set(rels.filter(rel => rel === 'docs/NOTES.md' || (noIndex && rel === '.'))),
    );
    // `/secret/*.*`: names with a dot are ignored, the extensionless made-up name is not, the dotted one is.
    await closed(
      (_cwd, rels) => new Set(rels.filter(rel => rel === 'docs/NOTES.md' || rel === `docs/${IGNORE_PROBE_NAMES[1]}`)),
    );
  });

  it('should keep it closed when the made-up name is ignored in ANY folder above it, the root included', async () => {
    const deep = [
      ['a', directory([])],
      ['a/b', directory([])],
      ['a/b/N.md', textFile(TEXT)],
    ] as const;
    for (const folder of ['', 'a/', 'a/b/']) {
      const { filesystem } = viewer(deep, {
        ignoredPaths: (_cwd, rels) =>
          new Set(rels.filter(rel => rel === 'a/b/N.md' || rel === `${folder}${IGNORE_PROBE_NAMES[0]}`)),
      });

      const view = await filesystem.readFile(CWD, 'a/b/N.md', ASK);

      should(view.content).be.undefined();
      should(view.ignored).be.true();
    }
  });

  it('should keep it closed when Git cannot answer', async () => {
    const { filesystem } = viewer(docs, {
      ignoredPaths: () => {
        throw new Error('git: index.lock exists');
      },
    });

    const view = await filesystem.readFile(CWD, 'docs/NOTES.md', ASK);

    should(view.content).be.undefined();
    should(view.rule).containEql('Git could not confirm');
  });

  it('should keep it closed when only the folder question fails', async () => {
    const { filesystem } = viewer(docs, {
      ignoredPaths: (_cwd, rels) => {
        if (rels.includes('docs')) throw new Error('git: timed out');
        return new Set(rels.filter(rel => rel === 'docs/NOTES.md'));
      },
    });

    should((await filesystem.readFile(CWD, 'docs/NOTES.md', ASK)).content).be.undefined();
  });

  it('should keep it closed for an agent, whatever it asks', async () => {
    const { filesystem } = viewer(docs, { ignoredPaths: ignoring('docs/NOTES.md') });

    const view = await filesystem.readFile(CWD, 'docs/NOTES.md', { ...ASK, fence: AGENT_READ_FENCE });

    should(view.content).be.undefined();
    should(view.ignored).be.true();
  });

  it('should keep the denylist closed: a Markdown file under node_modules or .git is never shown', async () => {
    const nodes = [
      ['node_modules', directory([])],
      ['node_modules/x', directory([])],
      ['node_modules/x/README.md', textFile(TEXT)],
      ['.git', directory([])],
      ['.git/NOTES.md', textFile(TEXT)],
    ] as const;
    const { filesystem } = viewer(nodes, {
      ignoredPaths: ignoring('node_modules/x/README.md', '.git/NOTES.md'),
    });

    const modules = await filesystem.readFile(CWD, 'node_modules/x/README.md', ASK);
    const git = await filesystem.readFile(CWD, '.git/NOTES.md', ASK);

    for (const view of [modules, git]) {
      should(view.content).be.undefined();
      should(view.denied).be.true();
    }
  });

  it("should keep a key file in Markdown's coat closed, and leave credentials.md and secrets.md readable", async () => {
    const names = ['server.key.md', 'id_ed25519.markdown', '.env.md', 'credentials.md', 'secrets.md'] as const;
    const { filesystem } = viewer(
      names.map(name => [name, textFile(TEXT)] as const),
      { ignoredPaths: ignoring(...names) },
    );

    for (const name of ['server.key.md', 'id_ed25519.markdown', '.env.md']) {
      const view = await filesystem.readFile(CWD, name, ASK);
      // Refused as ignored, or already as a denied name (`.env.md`): closed either way, never the text.
      should(view.content).be.undefined();
      should(view.ignored === true || view.denied === true).be.true();
    }
    for (const name of ['credentials.md', 'secrets.md']) {
      const view = await filesystem.readFile(CWD, name, ASK);
      should(view.content).eql(TEXT);
      should(view.ignored).be.true();
    }
  });

  it('should not open a revision: HEAD keeps the gate it has', async () => {
    const { filesystem } = viewer(docs, {
      ignoredPaths: ignoring('docs/NOTES.md'),
      readHeadBlob: () => ({ bytes: new TextEncoder().encode(TEXT), size: TEXT.length }),
    });

    const view = await filesystem.readFile(CWD, 'docs/NOTES.md', { ...ASK, rev: 'head' });

    should(view.content).be.undefined();
    should(view.ignored).be.true();
  });

  it('should answer as a refused file, not as binary or too large, for text it cannot show', async () => {
    const nodes = [
      ['bin.md', { type: 'file', bytes: new Uint8Array([0x61, 0, 0x62]) } satisfies FakeNode],
      ['big.md', textFile(TEXT, { size: MAX_FILE_BYTES + 1 })],
    ] as const;
    const { filesystem } = viewer(nodes, { ignoredPaths: ignoring('bin.md', 'big.md') });

    for (const name of ['bin.md', 'big.md']) {
      const view = await filesystem.readFile(CWD, name, ASK);
      should(view.ignored).be.true();
      should(view.content).be.undefined();
      should(view.binary).be.undefined();
      should(view.tooLarge).be.undefined();
    }
  });

  it('should close when the ignore status moves during the read, at any of the five questions', async () => {
    // Questions asked, in order: the verdict and the folders (before the walk), the same two (after it), the folders once more (the last look).
    // From the 1st on Git says nothing is ignored: the file is an ordinary one and is served as such (no note), so start at the 2nd.
    for (const from of [2, 3, 4, 5]) {
      const { filesystem } = viewer(docs, {
        ignoredPaths: (_cwd, rels, call) =>
          call >= from ? new Set() : new Set(rels.filter(rel => rel === 'docs/NOTES.md')),
      });

      const view = await filesystem.readFile(CWD, 'docs/NOTES.md', ASK);

      should(view.content).be.undefined();
      should(view.ignored).be.true();
    }
  });

  it('should close when the file becomes ignored only after the walk', async () => {
    const { filesystem } = viewer(docs, {
      ignoredPaths: (_cwd, rels, call) =>
        call <= 1 ? new Set() : new Set(rels.filter(rel => rel === 'docs/NOTES.md')),
    });

    should((await filesystem.readFile(CWD, 'docs/NOTES.md', ASK)).content).be.undefined();
  });

  it('should leave an ordinary Markdown file alone: its edit offer and no ignored mark, asked or not', async () => {
    const { filesystem } = viewer(docs, {});

    const view = await filesystem.readFile(CWD, 'docs/NOTES.md', { ...ASK, edit: true });

    should(view.content).eql(TEXT);
    should(view.ignored).be.undefined();
    should(view.readOnly).be.undefined();
    should(typeof view.version).eql('string');
  });
});

describe('ownNameIsTheIgnoredOne', () => {
  it('should be one Git question about the file and every folder above it', async () => {
    const git = new FakeSessionGit({ ignoredPaths: ignoring('a/b/c.md') });

    const answer = await ownNameIsTheIgnoredOne(git, '/pinned' as never, 'a/b/c.md');

    should(answer).be.true();
    const [bare, dotted] = IGNORE_PROBE_NAMES as [string, string];
    should(git.ignoreCalls).eql([
      {
        cwd: '/pinned',
        noIndex: true,
        rels: ['a/b/c.md', '.', 'a', 'a/b', bare, dotted, `a/${bare}`, `a/${dotted}`, `a/b/${bare}`, `a/b/${dotted}`],
      },
    ]);
  });
});
