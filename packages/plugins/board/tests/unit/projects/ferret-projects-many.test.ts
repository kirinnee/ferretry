import { describe, it } from 'bun:test';
import should from 'should';
import { UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import {
  type FerretProjectFacts,
  FerretProjects,
  KeptRepositories,
  MAX_KEPT_FOLDERS,
  type ProjectRegistry,
} from '../../../daemon/lib/projects/index.ts';
import { OwnerAsksByProject } from '../../../daemon/lib/board/index.ts';
import { DOCS_ID, FERRETRY_ID, project } from './support.ts';

/** The board's rule over many ferrets; nothing here is stamped, which is how nearly every ferret is. */
const subject = (facts: Readonly<Record<string, FerretProjectFacts>>) => {
  const asked: string[] = [];
  let lists = 0;
  const registry: ProjectRegistry = {
    projects: async () => {
      lists += 1;
      return [project(FERRETRY_ID, '/work/ferretry', '/work/ferretry/.git'), project(DOCS_ID, '/work/docs')];
    },
    repoOrder: async () => [],
  };
  const kept = new KeptRepositories({
    commonDirectory: async folder => {
      asked.push(folder);
      return folder.startsWith('/worktrees/ferretry') ? '/work/ferretry/.git' : null;
    },
  });
  const projects = new FerretProjects({ read: async id => facts[id] ?? null }, registry, kept, ['/tmp']);
  return { projects, kept, asked, lists: () => lists };
};

const UNSTAMPED: Readonly<Record<string, FerretProjectFacts>> = {
  inside: { folder: '/work/ferretry/packages' },
  worktree: { folder: '/worktrees/ferretry-x' },
  helper: { folder: '/tmp/try', parent: 'worktree' },
  docs: { folder: '/work/docs' },
  nowhere: { folder: '/home/else' },
};

describe('FerretProjects.projectsOf', () => {
  it('should find the project of ferrets that were never stamped, by folder, by work tree and by lead', async () => {
    const { projects, lists } = subject(UNSTAMPED);

    const found = await projects.projectsOf([...Object.keys(UNSTAMPED), 'ghost']);

    should(Object.fromEntries(found)).eql({
      inside: FERRETRY_ID,
      worktree: FERRETRY_ID,
      helper: FERRETRY_ID,
      docs: DOCS_ID,
      nowhere: UNFILED_PROJECT_ID,
      ghost: UNFILED_PROJECT_ID,
    });
    should(lists()).equal(1);
  });

  it('should ask Git once per folder, however often and for however many ferrets it is asked', async () => {
    const facts = Object.fromEntries(
      Array.from({ length: 100 }, (_, n) => [`f${n}`, { folder: `/worktrees/ferretry-${n % 5}` }]),
    );
    const { projects, asked } = subject(facts);

    await projects.projectsOf(Object.keys(facts));
    await projects.projectsOf(Object.keys(facts));

    should(asked.length).equal(5);
  });
});

describe('KeptRepositories', () => {
  it('should ask again about a folder when told to forget, and not before', async () => {
    const { kept, asked } = subject({});

    await kept.commonDirectory('/home/else');
    await kept.commonDirectory('/home/else');
    should(asked).eql(['/home/else']);
    kept.forget();
    await kept.commonDirectory('/home/else');

    should(asked.length).equal(2);
  });

  it('should ask Git again when the span of time it was given turns, and not before', async () => {
    const asked: string[] = [];
    let span = 7;
    const kept = new KeptRepositories(
      {
        commonDirectory: async folder => {
          asked.push(folder);
          return asked.length === 1 ? null : '/work/ferretry/.git';
        },
      },
      () => span,
    );

    should(await kept.commonDirectory('/work/new')).equal(null);
    should(await kept.commonDirectory('/work/new')).equal(null);
    span = 8;
    should(await kept.commonDirectory('/work/new')).equal('/work/ferretry/.git');
    should(await kept.commonDirectory('/work/new')).equal('/work/ferretry/.git');
    should(asked.length).equal(2);
  });

  it('should not keep an answer that did not come: the next one asks again', async () => {
    let asked = 0;
    const kept = new KeptRepositories({
      commonDirectory: async () => {
        asked += 1;
        if (asked === 1) throw new Error('Git did not say');
        return '/work/docs/.git';
      },
    });

    await should(kept.commonDirectory('/work/ferretry/tree')).rejectedWith('Git did not say');
    should(await kept.commonDirectory('/work/ferretry/tree')).equal('/work/docs/.git');
    should(await kept.commonDirectory('/work/ferretry/tree')).equal('/work/docs/.git');
    should(asked).equal(2);
  });

  it('should not forget a newer answer when an older one fails late', async () => {
    const fails: ((error: Error) => void)[] = [];
    let asked = 0;
    const kept = new KeptRepositories({
      commonDirectory: async () => {
        asked += 1;
        if (asked > 1) return null;
        return await new Promise<string | null>((_, reject) => void fails.push(reject));
      },
    });

    const late = kept.commonDirectory('/work/new');
    kept.forget();
    should(await kept.commonDirectory('/work/new')).equal(null);
    fails[0]?.(new Error('too late'));
    await should(late).rejectedWith('too late');
    should(await kept.commonDirectory('/work/new')).equal(null);
    should(asked).equal(2);
  });

  it('should leave a ferret in no known project when its probe cannot say, never in the one whose folder holds its work tree', async () => {
    const projects = new FerretProjects(
      { read: async () => ({ folder: '/work/ferretry/trees/docs-x' }) },
      {
        projects: async () => [project(FERRETRY_ID, '/work/ferretry', '/work/ferretry/.git')],
        repoOrder: async () => [],
      },
      {
        commonDirectory: async () => {
          throw new Error('Git did not say');
        },
      },
      ['/tmp'],
    );

    await should(projects.projectOf('one')).rejectedWith('Git did not say');
  });

  it('should keep at most its bound, the oldest answer going first', async () => {
    const { kept, asked } = subject({});
    const folder = (n: number) => `/worktrees/ferretry-${n}`;

    for (let n = 0; n <= MAX_KEPT_FOLDERS; n += 1) await kept.commonDirectory(folder(n));
    asked.length = 0;
    await kept.commonDirectory(folder(MAX_KEPT_FOLDERS));
    should(asked).eql([]);
    await kept.commonDirectory(folder(0));

    should(asked).eql([folder(0)]);
  });
});

describe('OwnerAsksByProject over the board’s own rule', () => {
  it('should file the asks of ferrets that were never stamped under the project they work in', async () => {
    const { projects } = subject(UNSTAMPED);
    const owners = new OwnerAsksByProject({
      rows: async () =>
        Object.keys(UNSTAMPED).map((ferret, n) => ({ id: `A${n + 1}`, from: ferret, ferret, ferrets: [ferret] })),
      projectsRevision: async () => 'r1',
      projectsOf: async ferrets => await projects.projectsOf(ferrets),
    });

    should((await owners.of(FERRETRY_ID)).map(ask => ask.from)).eql(['inside', 'worktree', 'helper']);
    should((await owners.of(DOCS_ID)).map(ask => ask.from)).eql(['docs']);
  });
});
