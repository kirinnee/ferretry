/**
 * The ownership decision table (`decideFolder` in `contract/resolver.ts`) as rows, one or more per table line, shared by every
 * surface that reads it: Projects runs them through `decideFolder`, Git accounts through its account lookup, Pulls through its
 * scope and Board through its project resolution. Each row is built so that breaking its line's precedence changes the answer
 * (the comment says to what), and every reader runs each row with the project list in both orders.
 */
import type { Instant } from '@ferretry/std';
import type { OwnershipVia, ProjectId, ProjectInfo } from '../index.ts';

/** The owner's home folder in every row. */
export const TABLE_HOME = '/home/alex';

const AT = '2026-12-21T00:00:00.000Z' as Instant;

const project = (id: string, path: string, extra: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: id as ProjectId,
  name: id,
  path,
  source: 'existing-folder',
  createdAt: AT,
  ...extra,
});

const attached = (path: string): NonNullable<ProjectInfo['extraRepos']>[number] => ({
  path,
  commonDirectory: `${path}/.git`,
  addedAt: AT,
});

/** The account a row expects: `linked` names the account; `unlisted` names the project whose capped scan withholds it. */
export type ExpectedAccount =
  | { readonly kind: 'linked'; readonly account: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'unlisted'; readonly project: string }
  | { readonly kind: 'several'; readonly project: string }
  | { readonly kind: 'linked-below' };

export interface OwnershipRow {
  /** The table line the row pins (`1`, `1x`, `2` … `9`, `6t`, `6c`, `8a`, `8b`), and the review finding it came from when it came from one. */
  readonly line: string;
  readonly name: string;
  readonly projects: readonly ProjectInfo[];
  readonly folder: string;
  readonly commonDirectory: string | undefined;
  /** The owning project's id; `undefined` when none owns it (line 9, or an ambiguous owner). */
  readonly owner: string | undefined;
  readonly via: OwnershipVia;
  /** The projects tied for an ambiguous owner (lines 1x and 6t). */
  readonly claimants?: readonly string[];
  readonly account: ExpectedAccount;
}

const NONE = { kind: 'none' } as const;
const linked = (account: string): ExpectedAccount => ({ kind: 'linked', account });

export const OWNERSHIP_TABLE: readonly OwnershipRow[] = [
  {
    line: '1 (r4 blocker 1)',
    name: 'a repository attached from elsewhere beats an unlinked home scan that lists its main checkout',
    // Broken: the home scan (main checkout, deeper hold) wins and the attached project's account is lost.
    projects: [
      project('home', TABLE_HOME, { repos: [{ path: 'work/app' }] }),
      project('p', '/srv/p', { accounts: ['acc-p'], extraRepos: [attached('/home/alex/work/app')] }),
    ],
    folder: '/home/alex/work/app/src',
    commonDirectory: '/home/alex/work/app/.git',
    owner: 'p',
    via: 'attached',
    account: linked('acc-p'),
  },
  {
    line: '1',
    name: 'a repository attached from elsewhere beats a non-home scan that holds its main checkout',
    // Broken: the container that scans the main checkout and holds the folder wins.
    projects: [
      project('w', '/srv/w', { accounts: ['acc-w'], repos: [{ path: 'app' }] }),
      project('p', '/srv/p', { accounts: ['acc-p'], extraRepos: [attached('/srv/w/app')] }),
    ],
    folder: '/srv/w/app/src',
    commonDirectory: '/srv/w/app/.git',
    owner: 'p',
    via: 'attached',
    account: linked('acc-p'),
  },
  {
    line: '1',
    name: 'a repository attached from elsewhere beats a project rooted at it (a record the registry would refuse today)',
    // Broken: the rooted project, which also holds the folder, wins.
    projects: [
      project('b', '/srv/b', { accounts: ['acc-b'], git: { commonDirectory: '/srv/b/.git' } }),
      project('p', '/srv/p', { accounts: ['acc-p'], extraRepos: [attached('/srv/b')] }),
    ],
    folder: '/srv/b/src',
    commonDirectory: '/srv/b/.git',
    owner: 'p',
    via: 'attached',
    account: linked('acc-p'),
  },
  {
    line: '1x',
    name: 'a repository attached to two projects is nobody’s, and a linked claimant makes it a conflict',
    // Broken: the deeper (or first listed) holder takes it.
    projects: [
      project('a', '/srv/a', { accounts: ['acc-a'], extraRepos: [attached('/x/tool')] }),
      project('bb', '/srv/bb', { extraRepos: [attached('/x/tool')] }),
    ],
    folder: '/x/tool/src',
    commonDirectory: '/x/tool/.git',
    owner: undefined,
    via: 'attached',
    claimants: ['a', 'bb'],
    account: { kind: 'conflict' },
  },
  {
    line: '1x',
    name: 'two unlinked claimants leave the folder with no account (Q7), not a conflict',
    projects: [
      project('a', '/srv/a', { extraRepos: [attached('/x/tool')] }),
      project('bb', '/srv/bb', { extraRepos: [attached('/x/tool')] }),
    ],
    folder: '/x/tool/src',
    commonDirectory: '/x/tool/.git',
    owner: undefined,
    via: 'attached',
    claimants: ['a', 'bb'],
    account: NONE,
  },
  {
    line: '2',
    name: 'the project rooted at the repository beats a scan that holds its main checkout and the folder',
    // The rooted project is a linked work tree elsewhere. Broken: the scan of /z, which holds the folder, wins.
    projects: [
      project('z', '/z', { accounts: ['acc-z'], repos: [{ path: 'main' }] }),
      project('r', '/a/wt', { accounts: ['acc-r'], git: { commonDirectory: '/z/main/.git' } }),
    ],
    folder: '/z/main/src',
    commonDirectory: '/z/main/.git',
    owner: 'r',
    via: 'root',
    account: linked('acc-r'),
  },
  {
    line: '2',
    name: 'ordinary: a plain checkout in its own project, under the home project',
    projects: [
      project('home', TABLE_HOME, { accounts: ['acc-h'] }),
      project('x', '/home/alex/x', { accounts: ['acc-x'], git: { commonDirectory: '/home/alex/x/.git' } }),
    ],
    folder: '/home/alex/x/src',
    commonDirectory: '/home/alex/x/.git',
    owner: 'x',
    via: 'root',
    account: linked('acc-x'),
  },
  {
    line: '2',
    name: 'a root repository’s own scan row pins its account (owner Q2)',
    // Broken: the project's first account.
    projects: [
      project('d', '/work/d', {
        accounts: ['first'],
        git: { commonDirectory: '/work/d/.git' },
        repos: [{ path: '.', account: 'pin' }],
      }),
    ],
    folder: '/work/d/src',
    commonDirectory: '/work/d/.git',
    owner: 'd',
    via: 'root',
    account: linked('pin'),
  },
  {
    line: '2 (r5 blocker 2)',
    name: 'a project rooted at a linked work tree keeps its `.` row’s pin, though the row lists no common directories',
    // The root repository is the main checkout's (`/srv/demo/.git`), not the work tree's own `.git`. Broken: the row is matched only
    // through the checkout's own `.git`, so the pin is lost and the project's first account is used.
    projects: [
      project('wt', '/work/demo-wt', {
        accounts: ['first'],
        git: { commonDirectory: '/srv/demo/.git' },
        repos: [{ path: '.', account: 'pin' }],
      }),
    ],
    folder: '/work/demo-wt/src',
    commonDirectory: '/srv/demo/.git',
    owner: 'wt',
    via: 'root',
    account: linked('pin'),
  },
  {
    line: '1 (r2 blocker 2)',
    name: 'a hand-made work tree of an attached repository inside a rooted project is the attached one, on the project’s first account',
    // Broken: the root's `.` row (by path) answers and its pin is used.
    projects: [
      project('d', '/work/d', {
        accounts: ['first'],
        git: { commonDirectory: '/work/d/.git' },
        repos: [{ path: '.', account: 'pin' }],
        extraRepos: [attached('/elsewhere/tool')],
      }),
    ],
    folder: '/work/d/wt/tool-x',
    commonDirectory: '/elsewhere/tool/.git',
    owner: 'd',
    via: 'attached',
    account: linked('first'),
  },
  {
    line: '3',
    name: 'the scan that holds the main checkout beats a deeper scan that holds the folder and lists only a work tree',
    // Broken: /srv/aaaaaaaa (holds the folder, deeper) wins.
    projects: [
      project('w', '/srv/w', { accounts: ['acc-w'], repos: [{ path: 'app' }] }),
      project('a', '/srv/aaaaaaaa', {
        accounts: ['acc-a'],
        repos: [{ path: 'wt/app', commonDirectories: ['/srv/w/app/.git'] }],
      }),
    ],
    folder: '/srv/aaaaaaaa/wt/app',
    commonDirectory: '/srv/w/app/.git',
    owner: 'w',
    via: 'main-checkout',
    account: linked('acc-w'),
  },
  {
    line: '3 (r1 blocker 3)',
    name: 'a non-Git container’s scan row owns a hand-made work tree under the home project, which only holds it by path',
    // Broken: path containment gives the home project.
    projects: [
      project('home', TABLE_HOME, { accounts: ['acc-h'] }),
      project('box', '/srv/box', {
        accounts: ['acc-b'],
        repos: [{ path: 'demo', commonDirectories: ['/srv/box/demo/.git'] }],
      }),
    ],
    folder: '/home/alex/wt/demo-x',
    commonDirectory: '/srv/box/demo/.git',
    owner: 'box',
    via: 'main-checkout',
    account: linked('acc-b'),
  },
  {
    line: '3 (r2 blocker 3)',
    name: 'the container outside home that holds the main checkout beats the home scan that lists the work tree',
    // Broken: the home scan (holds the folder, deeper path) wins with its account.
    projects: [
      project('home', TABLE_HOME, {
        accounts: ['acc-h'],
        repos: [{ path: 'wt/app', commonDirectories: ['/srv/w/app/.git'] }],
      }),
      project('w', '/srv/w', { accounts: ['acc-w'], repos: [{ path: 'app', commonDirectories: ['/srv/w/app/.git'] }] }),
    ],
    folder: '/home/alex/wt/app',
    commonDirectory: '/srv/w/app/.git',
    owner: 'w',
    via: 'main-checkout',
    account: linked('acc-w'),
  },
  {
    line: '3 (r3 blocker 1)',
    name: 'a known owner with no account leaves the folder with none: never the home scan’s account',
    // Broken: the unlinked owner is skipped and the home scan's account is used.
    projects: [
      project('home', TABLE_HOME, {
        accounts: ['acc-h'],
        repos: [{ path: 'wt/app', commonDirectories: ['/srv/w/app/.git'] }],
      }),
      project('w', '/srv/w', { repos: [{ path: 'app', commonDirectories: ['/srv/w/app/.git'] }] }),
    ],
    folder: '/home/alex/wt/app',
    commonDirectory: '/srv/w/app/.git',
    owner: 'w',
    via: 'main-checkout',
    account: NONE,
  },
  {
    line: '3 (r4 blocker 2)',
    name: 'a known owner with no account is not unlisted, though an unrelated home scan row is capped',
    // Broken: the capped home row withholds every identity (line 7).
    projects: [
      project('home', TABLE_HOME, {
        accounts: ['acc-h'],
        repos: [
          { path: 'wt/app', commonDirectories: ['/srv/w/app/.git'] },
          { path: 'clones/x', checkouts: 5, checkoutPaths: ['clones/x', 'clones/x2'] },
        ],
      }),
      project('w', '/srv/w', { repos: [{ path: 'app', commonDirectories: ['/srv/w/app/.git'] }] }),
    ],
    folder: '/home/alex/wt/app',
    commonDirectory: '/srv/w/app/.git',
    owner: 'w',
    via: 'main-checkout',
    account: NONE,
  },
  {
    line: '3',
    name: 'a scan row’s pin beats the project’s first account (owner Q2)',
    // Broken: the project's first account.
    projects: [project('w', '/srv/w', { accounts: ['first'], repos: [{ path: 'app', account: 'pin' }] })],
    folder: '/srv/w/app/src',
    commonDirectory: '/srv/w/app/.git',
    owner: 'w',
    via: 'main-checkout',
    account: linked('pin'),
  },
  {
    line: '4',
    name: 'a non-home scan that lists only a work tree beats the home scan that holds the main checkout (home last)',
    // Broken: the home project (main checkout, holds the folder) wins.
    projects: [
      project('home', TABLE_HOME, { accounts: ['acc-h'], repos: [{ path: 'code/app' }] }),
      project('w', '/srv/w', {
        accounts: ['acc-w'],
        repos: [{ path: 'app-wt', commonDirectories: ['/home/alex/code/app/.git'] }],
      }),
    ],
    folder: '/home/alex/code/app/src',
    commonDirectory: '/home/alex/code/app/.git',
    owner: 'w',
    via: 'listed',
    account: linked('acc-w'),
  },
  {
    line: '5',
    name: 'a home scan that holds the main checkout beats a deeper home scan that lists only a work tree',
    // `/` is above home, so it is a home project too. Broken: /home/alex (holds the folder, deeper) wins.
    projects: [
      project('root', '/', { accounts: ['acc-root'], repos: [{ path: 'home/alex/code/app' }] }),
      project('home', TABLE_HOME, {
        accounts: ['acc-h'],
        repos: [{ path: 'wt/app', commonDirectories: ['/home/alex/code/app/.git'] }],
      }),
    ],
    folder: '/home/alex/wt/app',
    commonDirectory: '/home/alex/code/app/.git',
    owner: 'root',
    via: 'home-main-checkout',
    account: linked('acc-root'),
  },
  {
    line: '5',
    name: 'ordinary: the home project’s own repositories are its own',
    projects: [
      project('home', TABLE_HOME, { accounts: ['acc-h'], repos: [{ path: 'notes' }] }),
      project('box', '/srv/box', { accounts: ['acc-b'], repos: [{ path: 'demo' }] }),
    ],
    folder: '/home/alex/notes/src',
    commonDirectory: '/home/alex/notes/.git',
    owner: 'home',
    via: 'home-main-checkout',
    account: linked('acc-h'),
  },
  {
    line: '6',
    name: 'a home scan that is the only one to list a work tree owns it',
    // Broken (listing ignored): path containment, and no account.
    projects: [
      project('home', TABLE_HOME, {
        accounts: ['acc-h'],
        repos: [{ path: 'wt/app', commonDirectories: ['/srv/w/app/.git'] }],
      }),
      project('other', '/srv/other', { accounts: ['acc-o'] }),
    ],
    folder: '/home/alex/wt/app',
    commonDirectory: '/srv/w/app/.git',
    owner: 'home',
    via: 'home-listed',
    account: linked('acc-h'),
  },
  {
    line: '6t',
    name: 'within a line the project that holds the folder wins over a deeper one that does not',
    // Two projects rooted at one repository (the second is a sub-folder of it). Broken: the deeper project wins.
    projects: [
      project('r', '/repo', { accounts: ['acc-r'], git: { commonDirectory: '/repo/.git' } }),
      project('x', '/repo/packages/x', { accounts: ['acc-x'], git: { commonDirectory: '/repo/.git' } }),
    ],
    folder: '/repo/other',
    commonDirectory: '/repo/.git',
    owner: 'r',
    via: 'root',
    account: linked('acc-r'),
  },
  {
    line: '6t',
    name: 'within a line the deepest project holding the folder wins',
    // Broken: the shallower project, which holds it too, wins.
    projects: [
      project('r', '/repo', { accounts: ['acc-r'], git: { commonDirectory: '/repo/.git' } }),
      project('x', '/repo/packages/x', { accounts: ['acc-x'], git: { commonDirectory: '/repo/.git' } }),
    ],
    folder: '/repo/packages/x/src',
    commonDirectory: '/repo/.git',
    owner: 'x',
    via: 'root',
    account: linked('acc-x'),
  },
  {
    line: '6t',
    name: 'within a line, when none holds the folder, the deepest project wins in either order',
    // Broken: the first listed wins.
    projects: [
      project('a', '/srv/a', { accounts: ['acc-a'], repos: [{ path: 'wt', commonDirectories: ['/main/app/.git'] }] }),
      project('bb', '/srv/bb', { accounts: ['acc-b'], repos: [{ path: 'wt', commonDirectories: ['/main/app/.git'] }] }),
    ],
    folder: '/elsewhere/app-wt',
    commonDirectory: '/main/app/.git',
    owner: 'bb',
    via: 'listed',
    account: linked('acc-b'),
  },
  {
    line: '6t',
    name: 'an exact tie is nobody’s: a conflict when a claimant is linked',
    // Broken: the first listed wins.
    projects: [
      project('a', '/srv/a', { accounts: ['acc-a'], repos: [{ path: 'wt', commonDirectories: ['/main/app/.git'] }] }),
      project('b', '/srv/b', { accounts: ['acc-b'], repos: [{ path: 'wt', commonDirectories: ['/main/app/.git'] }] }),
    ],
    folder: '/elsewhere/app-wt',
    commonDirectory: '/main/app/.git',
    owner: undefined,
    via: 'listed',
    claimants: ['a', 'b'],
    account: { kind: 'conflict' },
  },
  {
    line: '6c',
    name: 'two rows of the owner that name the repository with different pins are a conflict',
    // Broken: the first row's pin is used.
    projects: [
      project('w', '/srv/w', {
        accounts: ['first'],
        repos: [
          { path: 'app', account: 'pin-1' },
          { path: 'app2', account: 'pin-2', commonDirectories: ['/srv/w/app/.git'] },
        ],
      }),
    ],
    folder: '/srv/w/app2',
    commonDirectory: '/srv/w/app/.git',
    owner: 'w',
    via: 'main-checkout',
    account: { kind: 'conflict' },
  },
  {
    line: '7',
    name: 'a repository nobody names, inside a linked project whose scan was capped, is an unlisted clone',
    // Broken: no account at all, so the machine's own identity pushes.
    projects: [
      project('p', '/srv/p', {
        accounts: ['acc-p'],
        repos: [{ path: 'clones/a', checkouts: 3, checkoutPaths: ['clones/a', 'clones/b'] }],
      }),
    ],
    folder: '/srv/p/clones/c',
    commonDirectory: '/srv/p/clones/c/.git',
    owner: 'p',
    via: 'path',
    account: { kind: 'unlisted', project: 'p' },
  },
  {
    line: '8',
    name: 'a repository nobody names, in a project with a complete scan, is the path holder’s with no account',
    projects: [project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'a' }] })],
    folder: '/srv/p/b/src',
    commonDirectory: '/srv/p/b/.git',
    owner: 'p',
    via: 'path',
    account: NONE,
  },
  {
    line: '8a',
    name: 'a folder in no repository is the deepest holder’s, and takes its account',
    // Broken: the shallower holder wins.
    projects: [project('p', '/srv/p', { accounts: ['acc-p'] }), project('inner', '/srv/p/a', { accounts: ['acc-i'] })],
    folder: '/srv/p/a/docs',
    commonDirectory: undefined,
    owner: 'inner',
    via: 'path',
    account: linked('acc-i'),
  },
  {
    line: '8a',
    name: 'a project’s named worktree folder is its own, ahead of a project that holds it by path',
    // Broken: the home project that contains the worktree folder wins.
    projects: [project('home', TABLE_HOME, { accounts: ['acc-h'] }), project('pwt', '/srv/p', { accounts: ['acc-p'] })],
    folder: '/home/alex/.p-worktrees/pwt/feature',
    commonDirectory: undefined,
    owner: 'pwt',
    via: 'path',
    account: linked('acc-p'),
  },
  {
    line: '8a',
    name: 'the folder above its one repository takes the project’s account',
    // Broken: no account, so the machine's own identity pushes, and nobody is asked about main.
    projects: [project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'app' }] })],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: linked('acc-p'),
  },
  {
    line: '8a',
    name: 'the folder above repositories that all have one account takes it, a pin that says the same included',
    projects: [
      project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'app' }, { path: 'api', account: 'acc-p' }] }),
    ],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: linked('acc-p'),
  },
  {
    line: '8a',
    name: 'the folder above repositories with two accounts gets neither',
    // Broken: the first account wins, and the other repository is pushed as the wrong person.
    projects: [
      project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'app' }, { path: 'api', account: 'pin' }] }),
    ],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: { kind: 'several', project: 'p' },
  },
  {
    line: '8a',
    name: 'only the repositories below THIS folder count: a sibling with another account does not',
    projects: [
      project('p', '/srv/p', {
        accounts: ['acc-p'],
        repos: [{ path: 'web/app' }, { path: 'web/api' }, { path: 'ops/x', account: 'pin' }],
      }),
    ],
    folder: '/srv/p/web',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: linked('acc-p'),
  },
  {
    line: '8a',
    name: 'one repository with an account and one with none is not one account',
    projects: [project('p', '/srv/p', { repos: [{ path: 'app', account: 'pin' }, { path: 'api' }] })],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: { kind: 'several', project: 'p' },
  },
  {
    line: '8b',
    name: 'the repository of a project nested below gives no account here, and is closed for a push',
    // Broken: the inner project's repository counts for the outer one, which then pushes to it as its own account.
    projects: [
      project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'inner/app' }] }),
      project('inner', '/srv/p/inner/app', { accounts: ['acc-i'], git: { commonDirectory: '/srv/p/inner/app/.git' } }),
    ],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: { kind: 'linked-below' },
  },
  {
    line: '8a',
    name: 'beside a nested project’s repository, its own one still counts, and alone',
    projects: [
      project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'app' }, { path: 'inner', account: 'pin' }] }),
      project('inner', '/srv/p/inner', { accounts: ['acc-i'], git: { commonDirectory: '/srv/p/inner/.git' } }),
    ],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: linked('acc-p'),
  },
  {
    line: '8a',
    name: 'a row cut at its cap below the folder is not "all of them"',
    projects: [
      project('p', '/srv/p', {
        accounts: ['acc-p'],
        repos: [{ path: 'clones/a', checkouts: 3, checkoutPaths: ['clones/a', 'clones/b'] }],
      }),
    ],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: { kind: 'unlisted', project: 'p' },
  },
  {
    line: '8a',
    name: 'a project with no linked account gives its folder nothing (owner Q7)',
    projects: [project('p', '/srv/p', { repos: [{ path: 'app' }, { path: 'api' }] })],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: NONE,
  },
  {
    line: '8',
    name: 'a repository nobody names yet, with a named one inside it, is not a folder above',
    // Broken: the new repository is pushed with the account of the one that lies in it.
    projects: [project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'new/lib' }] })],
    folder: '/srv/p/new',
    commonDirectory: '/srv/p/new/.git',
    owner: 'p',
    via: 'path',
    account: NONE,
  },
  {
    line: '8b',
    name: 'the home project gives no plain folder its account, and what it links below is closed',
    // Broken: one linked repository in the home gives every ferret in any folder of the person that account.
    projects: [project('home', TABLE_HOME, { accounts: ['acc-h'], repos: [{ path: 'code/app' }] })],
    folder: '/home/alex/code',
    commonDirectory: undefined,
    owner: 'home',
    via: 'path',
    account: { kind: 'linked-below' },
  },
  {
    line: '8a',
    name: 'a plain folder BESIDE the one repository of a linked project takes its account',
    // Broken: the machine’s own identity pushes, once the ferret walks over to it.
    projects: [project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'app' }] })],
    folder: '/srv/p/notes',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: linked('acc-p'),
  },
  {
    line: '8a',
    name: 'beside repositories with two accounts it takes neither',
    projects: [
      project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'app' }, { path: 'api', account: 'pin' }] }),
    ],
    folder: '/srv/p/notes',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: { kind: 'several', project: 'p' },
  },
  {
    line: '8a',
    name: 'an EMPTY project folder takes the project’s first account',
    // Broken: the first repository made there is pushed by the machine’s own identity.
    projects: [project('p', '/srv/p', { accounts: ['acc-p', 'acc-2'], repos: [] })],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: linked('acc-p'),
  },
  {
    line: '8a',
    name: 'so does one nobody has looked at, and a folder a running copy stands in',
    projects: [project('p', '/srv/p', { accounts: ['acc-p'] })],
    folder: '/srv/p/.fy-copy-1',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: linked('acc-p'),
  },
  {
    line: '8a',
    name: 'an empty project folder with no account gives nothing (owner Q7)',
    projects: [project('p', '/srv/p', { repos: [] })],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: NONE,
  },
  {
    line: '8a',
    name: 'a project whose repositories are attached from elsewhere gives its own folder their account',
    projects: [project('p', '/srv/p', { accounts: ['acc-p'], repos: [], extraRepos: [attached('/data/tool')] })],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: linked('acc-p'),
  },
  {
    line: '8a',
    name: 'an attached repository and a pinned one are two accounts',
    // Broken: only the scanned rows are asked, and the attached one is pushed as the wrong person.
    projects: [
      project('p', '/srv/p', {
        accounts: ['acc-p'],
        repos: [{ path: 'app', account: 'pin' }],
        extraRepos: [attached('/data/tool')],
      }),
    ],
    folder: '/srv/p/notes',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: { kind: 'several', project: 'p' },
  },
  {
    line: '8a',
    name: 'beside a list cut at its cap nothing is said to be all of them',
    projects: [
      project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'a', checkouts: 3, checkoutPaths: ['a', 'b'] }] }),
    ],
    folder: '/srv/p/notes',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: { kind: 'unlisted', project: 'p' },
  },
  {
    line: '8a',
    name: 'a repository Git could not read is still its row’s, not the ones below it',
    // Broken: the account of the one that lies in it.
    projects: [
      project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'app', account: 'pin' }, { path: 'app/lib' }] }),
    ],
    folder: '/srv/p/app',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: linked('pin'),
  },
  {
    line: '8b',
    name: 'a folder no project holds, above a linked repository, gets no account, and that one is closed',
    // Broken: the machine’s own identity pushes to it, and nobody is asked about main.
    projects: [project('p', '/data/code/app', { accounts: ['acc-p'], repos: [{ path: '.' }] })],
    folder: '/data/code',
    commonDirectory: undefined,
    owner: undefined,
    via: 'none',
    account: { kind: 'linked-below' },
  },
  {
    line: '8b',
    name: 'a project with no account, above a linked project’s repository, closes that one',
    projects: [
      project('p', '/srv/p', { repos: [{ path: 'app' }] }),
      project('in', '/srv/p/in', { accounts: ['acc-i'], repos: [{ path: '.' }] }),
    ],
    folder: '/srv/p',
    commonDirectory: undefined,
    owner: 'p',
    via: 'path',
    account: { kind: 'linked-below' },
  },
  {
    line: '9',
    name: 'a folder above repositories nobody linked is nobody’s (owner Q7)',
    projects: [project('p', '/data/code/app', { repos: [{ path: '.' }] })],
    folder: '/data/code',
    commonDirectory: undefined,
    owner: undefined,
    via: 'none',
    account: NONE,
  },
  {
    line: '9',
    name: 'the home folder itself is left alone, whatever stands below it',
    // Broken: every ferret the person starts at home loses a push it has today.
    projects: [project('p', `${TABLE_HOME}/app`, { accounts: ['acc-p'], repos: [{ path: '.' }] })],
    folder: TABLE_HOME,
    commonDirectory: undefined,
    owner: undefined,
    via: 'none',
    account: NONE,
  },
  {
    line: '9',
    name: 'ordinary: a scratch folder nobody holds or names is nobody’s',
    projects: [project('p', '/srv/p', { accounts: ['acc-p'], repos: [{ path: 'a' }] })],
    folder: '/tmp/scratch',
    commonDirectory: '/tmp/scratch/.git',
    owner: undefined,
    via: 'none',
    account: NONE,
  },
];
