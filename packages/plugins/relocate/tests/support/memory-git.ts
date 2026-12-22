/**
 * An in-memory stand-in for the two things the move asks git of: the SOURCE's working tree (`WorkingTree`) and the TARGET's
 * repositories (`Checkout`). A unit test starts no process, so the data-loss rules that are LOGIC (what is sealed and what stays,
 * what an interrupted move leaves behind, what an import cleans up, what resumes) run over these; what git itself does with a hostile
 * pack, a patch, a link or a filter is proved on real git in `tests/integration/`.
 *
 * The repository is the one `makeRepository` makes on a real disk: a remote with the first commit, one local commit it lacks, an
 * uncommitted change to a tracked file, new files (one plain, two named like secrets) and ignored files. A bundle is the line
 * `# v2 git bundle`, a `prerequisite <sha>` per commit it is built on and `<sha> HEAD`; a diff is a unified diff the fake applies.
 */
import { afterAll, beforeAll } from 'bun:test';
import { createHash } from 'node:crypto';
import type { WorkingTree } from '../../daemon/lib/git-bundle.ts';
import { CheckoutError, type Checkout } from '../../daemon/lib/checkout.ts';
import { approvedRemote, normalizeRemote } from '../../daemon/lib/remote.ts';
import type { Fixture } from './real-git.ts';
import { REMOTE_URL } from './real-git.ts';

let active = 0;
/** Call once at the top of a test file: its `world()` and `targetWorld()` then run on these fakes (and stop when the file ends). */
export function runOnMemoryGit(): void {
  beforeAll(() => {
    active += 1;
  });
  afterAll(() => {
    active -= 1;
  });
}
export const memoryGitOn = (): boolean => active > 0;

const sha = (label: string): string => createHash('sha1').update(label).digest('hex');
/** The commit the remote has, and the one only the source has. */
export const FIRST_COMMIT = sha('first');
export const SECOND_COMMIT = sha('second (not pushed)');

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (data: Uint8Array): string => new TextDecoder().decode(data);

interface SourceModel {
  readonly committed: Map<string, string>;
  readonly changes: Map<string, string>;
  readonly untracked: Map<string, Uint8Array>;
  readonly ignored: readonly string[];
  head: string;
  branch: string | undefined;
  remote: string | undefined;
}

const sources = new Map<string, SourceModel>();
/** The commits each fixture's remote holds, by the address a target clones it from. */
const remotes = new Map<string, Set<string>>();
let counter = 0;

/** The repository `makeRepository` builds, in memory: `folder` and `remote` are names, never paths on a disk. */
export function makeMemoryRepository(): Fixture {
  counter += 1;
  const folder = `/memory/work-${String(counter)}`;
  const remote = `memory:remote-${String(counter)}`;
  const secrets = {
    '.env': 'IGNORED-ENV-VALUE-91c3',
    '.env.local': 'UNTRACKED-ENV-LOCAL-VALUE-77ab',
    'deploy.pem': 'UNTRACKED-PEM-VALUE-5d20',
  };
  sources.set(folder, {
    committed: new Map([
      ['.gitignore', '.env\nnode_modules/\n'],
      ['README.md', 'a project\n'],
      ['tracked.txt', 'one\n'],
      ['second.txt', 'two\n'],
    ]),
    changes: new Map([['tracked.txt', 'one\nchanged\n']]),
    untracked: new Map<string, Uint8Array>([
      ['.env.local', bytes(`${secrets['.env.local']}\n`)],
      ['deploy.pem', bytes(`${secrets['deploy.pem']}\n`)],
      ['new.txt', bytes('a new file\n')],
    ]),
    ignored: ['.env', 'node_modules/'],
    head: SECOND_COMMIT,
    branch: 'main',
    remote: normalizeRemote(REMOTE_URL),
  });
  remotes.set(remote, new Set([FIRST_COMMIT]));
  return { folder, remote, secrets };
}

const modelOf = (folder: string): SourceModel => {
  const found = sources.get(folder);
  if (found === undefined) throw new Error(`no memory repository at ${folder}`);
  return found;
};

/** A new untracked file in the source's working tree (the in-memory twin of `writeFileSync` into a fixture folder). */
export function addUntracked(fixture: Fixture, path: string, data: Uint8Array): void {
  modelOf(fixture.folder).untracked.set(path, data);
}

/** Every file below a fixture folder (untracked, changed and committed), as `relative path → bytes`, like `snapshotOf`. */
export function memorySnapshot(folder: string): Map<string, string> {
  const model = modelOf(folder);
  const out = new Map<string, string>();
  for (const [path, content] of model.committed) out.set(path, model.changes.get(path) ?? content);
  for (const [path, data] of model.untracked) out.set(path, text(data));
  return out;
}
/** Every working tree an in-memory checkout made, by folder: its branch, head and files. */
const madeTrees = new Map<
  string,
  { readonly head: string; readonly branch: string | undefined; readonly files: Map<string, string> }
>();
export const memoryTreeAt = (folder: string) => madeTrees.get(folder);
export const isMemoryFolder = (folder: string): boolean => sources.has(folder);

const DIFF = (path: string): string =>
  `diff --git a/${path} b/${path}\nindex 0000000..1111111 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n one\n+changed\n`;

/** The `WorkingTree` of a memory repository: the answers git gives, from the model. */
export function memoryWorkingTree(folder: string): WorkingTree {
  const model = modelOf(folder);
  return {
    inspect: async (check, changes) => {
      for (const [path, content] of model.committed) await check(path, bytes(content));
      if (changes !== undefined) for (const [path, content] of model.changes) await check(path, bytes(content));
    },
    head: async () => ({ head: model.head, ...(model.branch === undefined ? {} : { branch: model.branch }) }),
    remote: async () => model.remote,
    commits: async () =>
      model.head === FIRST_COMMIT
        ? undefined
        : bytes(`# v2 git bundle\nprerequisite ${FIRST_COMMIT}\n${model.head} HEAD\n`),
    changes: async () =>
      model.changes.size === 0 ? new Uint8Array() : bytes([...model.changes.keys()].map(DIFF).join('')),
    untracked: async () => [...model.untracked.keys()].sort(),
    ignoredTopLevel: async () => [...model.ignored],
    size: async path => model.untracked.get(path)?.length,
    read: async (path, limit) => {
      const data = model.untracked.get(path);
      if (data === undefined || data.length > limit) return undefined;
      return data;
    },
  };
}

interface Stage {
  readonly commits: Set<string>;
  readonly branches: Set<string>;
  /** Refs made inside the quarantine's own repository (the moved commits' name): gone with it. */
  readonly refs: string[];
}
interface Worktree {
  readonly head: string;
  readonly branch: string | undefined;
  readonly files: Map<string, string>;
}

/** The target machine's repositories and folders, as far as the importer asks of them. */
export interface MemoryMachine {
  /** The project this machine has (when it has one): its commits and branches. */
  project: { readonly path: string; readonly commits: Set<string>; readonly branches: Set<string> } | undefined;
  readonly worktreesRoot: string;
  readonly stages: Map<string, Stage>;
  readonly worktrees: Map<string, Worktree>;
  readonly refs: string[];
  /** Folders taken (a quarantine, a working tree). */
  readonly taken: Set<string>;
}

export function memoryMachine(options: {
  readonly project: string | undefined;
  readonly remote: string;
  readonly worktreesRoot: string;
}): MemoryMachine {
  const base = remotes.get(options.remote) ?? new Set<string>();
  return {
    project:
      options.project === undefined
        ? undefined
        : { path: options.project, commits: new Set(base), branches: new Set(['main']) },
    worktreesRoot: options.worktreesRoot,
    stages: new Map(),
    worktrees: new Map(),
    refs: ['refs/heads/main', ...(options.project === undefined ? [] : [])],
    taken: new Set(),
  };
}

/** A clone of the project's remote, made in memory: the commits it holds (what the real `git clone` would fetch). */
export function cloneInMemory(remote: string): Set<string> {
  return new Set(remotes.get(remote) ?? []);
}

const filesAt = (head: string): Map<string, string> => {
  const files = new Map([
    ['.gitignore', '.env\nnode_modules/\n'],
    ['README.md', 'a project\n'],
    ['tracked.txt', 'one\n'],
  ]);
  if (head !== FIRST_COMMIT) files.set('second.txt', 'two\n');
  return files;
};

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The `Checkout` of a memory machine. `remote` is the address a network project is cloned from, mapped to the commits it holds. */
export function memoryCheckout(machine: MemoryMachine, cloneable: ReadonlyMap<string, string>): Checkout {
  const stageOf = (repo: string): Stage | undefined => {
    for (const [folder, stage] of machine.stages) if (repo === `${folder}/repository`) return stage;
    return undefined;
  };
  const commitsOf = (repo: string): Set<string> | undefined =>
    stageOf(repo)?.commits ?? (machine.project?.path === repo ? machine.project.commits : undefined);
  const treeOf = (tree: string): Worktree => {
    const found = machine.worktrees.get(tree);
    if (found === undefined) throw new CheckoutError('the moved working tree is not one this import prepared');
    return found;
  };
  return {
    prepare: async (source, folder) => {
      const name = folder.slice(folder.lastIndexOf('/') + 1);
      const stageFolder = `${machine.worktreesRoot}/${name}`;
      let commits: Set<string>;
      let branches = new Set<string>();
      if ('remote' in source) {
        if (!approvedRemote(source.remote))
          throw new CheckoutError('only an approved https or ssh project address may be cloned');
        const fixture = cloneable.get(source.remote);
        if (fixture === undefined) throw new CheckoutError('the network project could not be cloned');
        commits = cloneInMemory(fixture);
      } else {
        const found = commitsOf(source.repo);
        if (found === undefined) throw new CheckoutError('the project objects could not be located');
        commits = new Set(found);
        branches = new Set(machine.project?.branches ?? []);
      }
      machine.stages.set(stageFolder, { commits, branches, refs: [] });
      machine.taken.add(stageFolder);
      return {
        repo: `${stageFolder}/repository`,
        folder: stageFolder,
        cleanup: async () => {
          machine.stages.delete(stageFolder);
          machine.taken.delete(stageFolder);
          for (const tree of [...machine.worktrees.keys()])
            if (tree.startsWith(`${stageFolder}/`)) {
              machine.worktrees.delete(tree);
              machine.taken.delete(tree);
            }
        },
      };
    },
    audit: async () => undefined,
    finish: async () => undefined,
    hasCommit: async (repo, commit) => commitsOf(repo)?.has(commit) === true,
    branchExists: async (repo, branch) => (stageOf(repo)?.branches ?? machine.project?.branches)?.has(branch) === true,
    importCommits: async (repo, bundle, head, ref) => {
      const commits = commitsOf(repo);
      const lines = text(bundle).split('\n');
      if (commits === undefined || lines[0] !== '# v2 git bundle')
        throw new CheckoutError(
          'the other machine’s commits could not be added here: this project lacks the commits they are built on',
        );
      for (const line of lines)
        if (line.startsWith('prerequisite ') && !commits.has(line.slice('prerequisite '.length)))
          throw new CheckoutError(
            'the other machine’s commits could not be added here: this project lacks the commits they are built on',
          );
      if (!lines.includes(`${head} HEAD`)) throw new CheckoutError('the moved commits could not be named here');
      commits.add(head);
      stageOf(repo)?.refs.push(ref);
    },
    addWorktree: async (repo, path, at) => {
      if (commitsOf(repo)?.has(at.head) !== true)
        throw new CheckoutError('a working tree could not be made for the moved ferret');
      const made = { head: at.head, branch: at.branch, files: filesAt(at.head) };
      machine.worktrees.set(path, made);
      madeTrees.set(path, made);
      machine.taken.add(path);
    },
    applyDiff: async (tree, diff) => {
      const worktree = treeOf(tree);
      const changed = text(diff);
      for (const block of changed.split('diff --git ').slice(1)) {
        const path = /^a\/(\S+) /u.exec(block)?.[1];
        if (path === undefined || !worktree.files.has(path))
          throw new CheckoutError('the uncommitted changes did not apply to the moved working tree');
        const added = block
          .split('\n')
          .filter(line => line.startsWith('+') && !line.startsWith('+++'))
          .map(line => `${line.slice(1)}\n`)
          .join('');
        worktree.files.set(path, (worktree.files.get(path) as string) + added);
      }
    },
    writeNewFile: async (tree, relative, data) => {
      const worktree = treeOf(tree);
      if (relative.startsWith('/') || relative.split('/').includes('..'))
        throw new CheckoutError('a moved file would land outside its working tree');
      if (worktree.files.has(relative)) throw new CheckoutError('the moved working tree already has this file');
      worktree.files.set(relative, text(data));
    },
    isFree: async path => !machine.taken.has(path) && !(machine.project?.path === path),
  };
}

/** What a target machine holds that a move could change, in the same three words `shape()` of the real one uses. */
export function memoryShape(machine: MemoryMachine): { folders: string[]; worktrees: string; refs: string } {
  return {
    folders: [...machine.taken].map(parentOf).sort(),
    worktrees: [...machine.worktrees.entries()]
      .map(([path, tree]) => `${path} ${tree.head} ${tree.branch ?? ''}`)
      .sort()
      .join('\n'),
    refs: [...machine.refs].sort().join('\n'),
  };
}

/** `makeRepository` on a real disk, or the in-memory one when the file called `runOnMemoryGit()`. */
export const fixtureRepository = async (): Promise<Fixture> =>
  memoryGitOn() ? makeMemoryRepository() : (await import('./real-git.ts')).makeRepository();

/** `snapshotOf` for either kind of fixture folder. */
export async function snapshotOfFolder(folder: string): Promise<Map<string, string>> {
  const made = madeTrees.get(folder);
  if (made !== undefined) return new Map(made.files);
  return isMemoryFolder(folder) ? memorySnapshot(folder) : (await import('./real-git.ts')).snapshotOf(folder);
}

/** `git rev-parse HEAD` of a target's project: its first commit, which the remote also holds. */
export const headOf = (repo: string, real: (repo: string) => string): string =>
  memoryGitOn() ? FIRST_COMMIT : real(repo);

/** The ferret's HEAD detaches (no branch) or the source's HEAD moves to another commit, as another process could do mid-move. */
export function moveSourceHead(
  fixture: Fixture,
  to: { readonly head?: string; readonly branch?: string | undefined },
): void {
  const model = modelOf(fixture.folder);
  if (to.head !== undefined) model.head = to.head;
  if ('branch' in to) model.branch = to.branch;
}
