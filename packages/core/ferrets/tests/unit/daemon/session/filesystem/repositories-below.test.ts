import { describe, it } from 'bun:test';
import should from 'should';
import { FsError, InsideSubmodule, SessionFilesystem } from '../../../../../daemon/lib/session/filesystem/index.ts';
import { directory, FakeRootPinner, FakeSessionGit, type SessionGitScript, textFile, treeOf } from './support.ts';

/**
 * REPOSITORIES BELOW THE HELD FOLDER, and which of them is asked about a name: the domain's half, with Git's answers scripted. The real Git
 * answers the same questions through the kernel's gate in the integration test of the project file reader.
 */
const CWD = '/home/kirin/session';

/** A folder above two repositories; the second holds a third inside. */
const world = (ignored: Readonly<Record<string, readonly string[]>>, script: SessionGitScript = {}) => {
  const git = new FakeSessionGit({
    ignoredPaths: (_cwd, rels, _call, _noIndex, below) =>
      new Set(rels.filter(rel => ignored[below ?? '.']?.includes(rel) === true)),
    ...script,
  });
  const tree = treeOf(
    ['notes.txt', textFile('plain')],
    [
      'shop',
      directory([
        { name: 'a.txt', type: 'file' },
        { name: 'run.log', type: 'file' },
      ]),
    ],
    ['shop/.git', directory([])],
    ['shop/a.txt', textFile('shop')],
    ['shop/run.log', textFile('kept closed')],
    ['shop/DIARY.md', textFile('kept closed')],
    ['site/.git', textFile('gitdir: elsewhere')],
    ['site/kit/.git', directory([])],
    ['site/kit/a.txt', textFile('kit')],
  );
  return { git, filesystem: new SessionFilesystem(new FakeRootPinner({ tree }), git) };
};
const askedBelow = (git: FakeSessionGit) =>
  git.ignoreCalls.filter(call => call.below !== undefined).map(call => [call.below, ...call.rels]);

describe('a file in a repository below the held folder', () => {
  it('should ask that repository about the name inside it, and serve what it does not ignore', async () => {
    const { filesystem, git } = world({ shop: ['run.log'] });

    const view = await filesystem.readFile(CWD, 'shop/a.txt');

    should(view.content).eql('shop');
    should(askedBelow(git)).eql([
      ['shop', 'a.txt'],
      ['shop', 'a.txt'],
    ]);
  });

  it('should keep closed what it ignores, without its rule, and never show it as an ignored Markdown file', async () => {
    const { filesystem } = world({ shop: ['run.log', 'DIARY.md'] }, { ignoreRule: () => '.gitignore:1: *.log' });

    const log = await filesystem.readFile(CWD, 'shop/run.log');
    const diary = await filesystem.readFile(CWD, 'shop/DIARY.md', { ignoredMarkdown: true });

    should([log.ignored, log.rule, log.content]).eql([true, 'Git ignores it', undefined]);
    should([diary.ignored, diary.rule, diary.content]).eql([true, 'Git ignores it', undefined]);
  });

  it('should ask nobody below about a file that no repository on the way holds', async () => {
    const { filesystem, git } = world({});

    should((await filesystem.readFile(CWD, 'notes.txt')).content).eql('plain');
    should(askedBelow(git)).eql([]);
  });

  it('should badge the ignored entries of a listing', async () => {
    const { filesystem } = world({ shop: ['run.log'] });

    const listing = await filesystem.list(CWD, 'shop');

    should(listing.entries.map(entry => [entry.name, entry.ignored === true])).eql([
      ['a.txt', false],
      ['run.log', true],
    ]);
  });
});

describe('a repository inside a repository', () => {
  it('should ask the outer one about the inner one as a whole and the inner one about the file', async () => {
    const { filesystem, git } = world({});

    should((await filesystem.readFile(CWD, 'site/kit/a.txt')).content).eql('kit');
    should(askedBelow(git).slice(0, 2)).eql([
      ['site', 'kit'],
      ['site/kit', 'a.txt'],
    ]);
  });

  it('should keep a file closed when the outer one ignores the whole inner one', async () => {
    const { filesystem } = world({ site: ['kit'] });

    const view = await filesystem.readFile(CWD, 'site/kit/a.txt');

    should([view.ignored, view.content]).eql([true, undefined]);
  });
});

describe('a border that cannot be judged', () => {
  it('should keep the file closed when the repository below does not answer', async () => {
    const { filesystem } = world(
      {},
      {
        ignoredPaths: (_cwd, _rels, _call, _noIndex, below) => {
          if (below !== undefined) throw new Error('a repository below this folder could not be read');
          return new Set();
        },
      },
    );

    const view = await filesystem.readFile(CWD, 'shop/a.txt');

    should([view.ignored, view.content]).eql([true, undefined]);
    should(view.rule).match(/could not confirm.*could not be read/u);
  });

  it('should keep the file closed, and ask no repository below, when a .git may not be looked at', async () => {
    const git = new FakeSessionGit({ ignoredPaths: () => new Set() });
    const tree = treeOf(
      ['shop/.git', { error: new FsError('escapes_root', 'a link that leaves the folder') }],
      ['shop/a.txt', textFile('shop')],
    );
    const filesystem = new SessionFilesystem(new FakeRootPinner({ tree }), git);

    const view = await filesystem.readFile(CWD, 'shop/a.txt');

    should([view.ignored, view.content]).eql([true, undefined]);
    should(askedBelow(git)).eql([]);
  });
});

describe('a submodule of the held folder’s repository', () => {
  /** Git refuses a question with a name inside the submodule `shop`, and answers one about `shop` itself. */
  const submodule =
    (ignored: readonly string[]): SessionGitScript['ignoredPaths'] =>
    (_cwd, rels, _call, _noIndex, below) => {
      const inside = rels.find(rel => rel.startsWith('shop/'));
      if (below === undefined && inside !== undefined) throw new InsideSubmodule(inside);
      return new Set(rels.filter(rel => below === undefined && ignored.includes(rel)));
    };
  const askedOfHeld = (git: FakeSessionGit) => git.ignoreCalls.filter(call => call.below === undefined);

  it('should be asked about as a whole, and open its files', async () => {
    const { filesystem, git } = world({}, { ignoredPaths: submodule([]) });

    should((await filesystem.readFile(CWD, 'shop/a.txt')).content).eql('shop');
    should(
      askedOfHeld(git)
        .slice(0, 2)
        .map(call => call.rels),
    ).eql([['shop/a.txt'], ['shop']]);
  });

  it('should stay closed as a whole when the outer repository ignores it', async () => {
    const { filesystem } = world({}, { ignoredPaths: submodule(['shop']) });

    const view = await filesystem.readFile(CWD, 'shop/a.txt');

    should([view.ignored, view.content]).eql([true, undefined]);
  });

  it('should stay closed when Git refuses the question about the submodule itself, or names one nobody found', async () => {
    const again = world(
      {},
      {
        ignoredPaths: () => {
          throw new InsideSubmodule('shop/a.txt');
        },
      },
    );
    const unknown = world(
      {},
      {
        ignoredPaths: () => {
          throw new InsideSubmodule('notes.txt');
        },
      },
    );

    should((await again.filesystem.readFile(CWD, 'shop/a.txt')).content).be.undefined();
    should((await unknown.filesystem.readFile(CWD, 'notes.txt')).content).be.undefined();
    should(askedOfHeld(unknown.git).length).be.belowOrEqual(2);
  });
});

describe('a name the outer repository ignores', () => {
  it('should stay closed inside a repository below that does not ignore it', async () => {
    const { filesystem } = world({ '.': ['shop/a.txt'] });

    const view = await filesystem.readFile(CWD, 'shop/a.txt');

    should([view.ignored, view.content]).eql([true, undefined]);
  });
});
