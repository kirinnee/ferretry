/**
 * "Where will it lie": the ONE answer the page shows before the press and the press works out AGAIN (`service.ts`). Pure over its
 * ports: the held repository list, the project's record, the folder explorer's gate (names only), the key service and the disk's free room.
 * It reads names, never a file; a private repository's name is only in the answer.
 */
import { basename } from 'node:path';
import type { FolderGate, FolderNamesView, ProjectInfo, ProjectsApi } from '@ferretry/plugin-projects/contract';
import {
  GIT_COPY_MAX_QUEUED,
  type GitAccount,
  type GitPlacement,
  type GitPlacementRequest,
  type GitRepository,
  type GitRepositoryList,
} from '../../../contract/index.ts';

/** The names a placement reads from a folder, at most (past it `takenMore` says so and the press looks again). */
export const PLACEMENT_NAMES = 2000;
/** What our own part folder is called while a copy runs; a leftover of one is never a reason a folder is "not empty". */
export const PART_PREFIX = '.fy-copy-';
/** The part folder of a STRAIGHT-IN copy carries this word in its name: the only mark a straight copy leaves once its clone's `.git` has moved out. */
export const STRAIGHT_PART_PREFIX = `${PART_PREFIX}in-`;
/** A part folder's name: `.fy-copy-<job>` (own folder) or `.fy-copy-in-<job>` (straight in). */
export const PART_NAME = /^\.fy-copy-(?:in-)?[0-9a-f-]{36}$/u;
/** A lone `.DS_Store` (a Mac's own note) counts as empty and is never deleted. */
const MAC_NOTE = '.DS_Store';

export interface PlacementDeps {
  /** The account's repository list: the held one, or one read. */
  readonly list: (account: GitAccount) => Promise<GitRepositoryList>;
  readonly projects: Pick<ProjectsApi, 'find' | 'list' | 'folderGate'>;
  /** Whether the project's key for the account stands (linked and made). */
  readonly keyPresent: (project: string, account: GitAccount) => Promise<boolean>;
  /** The login of an account id, to name who a later repository will use. */
  readonly loginOf: (accountId: string) => Promise<string | undefined>;
  /** About how many kilobytes are free on the disk that holds `folder`. */
  readonly freeKb: (folder: string) => Promise<number | undefined>;
  readonly platform: NodeJS.Platform;
}

/** Why a placement could not even be asked: a sentence for the person, with the HTTP status the route says it with. */
export class PlacementRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

const refusalWords: Readonly<Record<'refused' | 'not_folder' | 'outside' | 'private', string>> = {
  refused: 'That folder is not there, or cannot be read.',
  not_folder: 'That is not a folder.',
  outside: 'Repositories cannot be copied into that place.',
  private: 'That folder holds keys or sign-ins, so nothing is copied into it.',
};

/** The remote `https://github.com/<owner>/<name>` of a project row, as owner and name; anything else is not GitHub's. */
function githubPair(remote: string | undefined): { readonly owner: string; readonly name: string } | undefined {
  if (remote === undefined) return undefined;
  const match = /^https:\/\/github\.com\/([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,100})$/u.exec(remote);
  return match?.[1] === undefined || match[2] === undefined ? undefined : { owner: match[1], name: match[2] };
}

const same = (a: { owner: string; name: string }, b: { owner: string; name: string }): boolean =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

/** The pairs a project holds (its repository rows and the ones from elsewhere). */
const pairsOf = (project: ProjectInfo): readonly { owner: string; name: string; at: string }[] =>
  [...(project.repos ?? []), ...(project.extraRepos ?? [])].flatMap(row => {
    const pair = githubPair(row.remote);
    if (pair === undefined) return [];
    // A scanned row's path is relative to the project's folder ('.' is the folder itself); one from elsewhere is absolute.
    const at = row.path.startsWith('/') ? row.path : row.path === '.' ? project.path : `${project.path}/${row.path}`;
    return [{ ...pair, at }];
  });

/** Nothing in the folder but our own part folders and a lone `.DS_Store`: a `.git`, even an empty one, is something. */
export function isEmptyFolder(names: readonly string[]): boolean {
  return names.every(name => PART_NAME.test(name) || name === MAC_NOTE);
}

export interface PlacementFacts {
  readonly gate: FolderGate;
  readonly folder: FolderNamesView;
  readonly names: readonly string[];
  readonly more: boolean;
  /** Folder names the queued and running copies of ANY account will use in this base: taken before they are on the disk. */
  readonly reserved?: readonly string[];
  /** Repository ids whose straight-in copy of this project stopped half way in this daemon run: "Try again" goes on writing what is missing. */
  readonly resumable?: ReadonlySet<number>;
  /** Repository ids of this project waiting or being copied now: not a second time. */
  readonly busy?: ReadonlySet<number>;
}

/** Opens the folder through the explorer's gate and reads its names; every refusal is a sentence, never a path. */
export async function readNames(gate: FolderGate, path: string): Promise<PlacementFacts> {
  const opened = await gate.open(path);
  if (!opened.ok) throw new PlacementRefused(403, refusalWords[opened.reason], 'folder_refused');
  const read = await opened.folder.entries(PLACEMENT_NAMES + 1).catch(() => undefined);
  if (read === undefined) {
    await opened.folder.close();
    throw new PlacementRefused(403, refusalWords.refused, 'folder_refused');
  }
  const names = read.entries.map(entry => entry.name);
  return {
    gate,
    folder: opened.folder,
    names: names.slice(0, PLACEMENT_NAMES),
    more: read.more || names.length > PLACEMENT_NAMES,
  };
}

/**
 * The placement. `base` is the project's folder (or the setup's folder); `project` is the record, absent in the setup. The caller
 * closes `facts.folder`.
 */
export async function placementOf(
  deps: PlacementDeps,
  account: GitAccount,
  request: GitPlacementRequest,
  base: string,
  project: ProjectInfo | undefined,
  facts: PlacementFacts,
): Promise<GitPlacement> {
  const list = await deps.list(account);
  const byId = new Map<number, GitRepository>(list.repositories.map(row => [row.id, row]));
  const everyProject = await deps.projects.list();
  const here = project === undefined ? [] : pairsOf(project);
  const onComputerAll = everyProject.flatMap(pairsOf);
  const onComputer: { owner: string; name: string; at: string }[] = [];
  for (const pair of onComputerAll) if (!onComputer.some(known => same(known, pair))) onComputer.push(pair);
  const inProject = list.repositories.filter(row => here.some(pair => same(pair, row))).map(row => row.id);

  const ticked = request.ids.slice(0, GIT_COPY_MAX_QUEUED).map(id => byId.get(id));
  const emptyHere = isEmptyFolder(facts.names) && !facts.names.includes('.git');
  // A straight-in copy that stopped after the move leaves `.git` and some files: the same single repository goes on there, writing only what is missing.
  const resuming =
    project !== undefined &&
    deps.platform === 'linux' &&
    request.ids.length + (request.alsoTicked ?? 0) === 1 &&
    request.ids[0] !== undefined &&
    facts.resumable?.has(request.ids[0]) === true &&
    facts.names.includes('.git');
  const basenameOfFolder = basename(facts.folder.real);
  const straightIn =
    resuming ||
    (project !== undefined &&
      deps.platform === 'linux' &&
      emptyHere &&
      request.ids.length + (request.alsoTicked ?? 0) === 1 &&
      ticked[0] !== undefined &&
      ticked[0].name.toLowerCase() === basenameOfFolder.toLowerCase() &&
      !inProject.includes(ticked[0].id) &&
      !onComputer.some(pair => same(pair, ticked[0] as GitRepository)));

  // A `.git` is asked for by name (the list of names is cut at 2,000, a `.git` past the cut is still found).
  const hasGit =
    facts.names.includes('.git') || (await facts.folder.lookup('.git').catch(() => 'missing')) !== 'missing';
  const free = await deps.freeKb(base);
  let spent = 0;
  const used = new Set<string>((facts.reserved ?? []).map(name => name.toLowerCase()));
  const rows: GitPlacement['rows'] = [];
  for (const id of request.ids.slice(0, GIT_COPY_MAX_QUEUED)) {
    const row = byId.get(id);
    if (row === undefined) {
      rows.push({ id, why: 'gone', words: 'This account cannot see that repository any more.' });
      continue;
    }
    if (resuming) {
      rows.push({ id, path: base, words: 'It will go on writing the files that are missing.' });
      continue;
    }
    if (facts.busy?.has(id) === true) {
      rows.push({ id, why: 'in-project', words: 'It is being copied.' });
      continue;
    }
    // The folder holds a `.git` and this is no go-on of our own straight copy: it is a repository itself, and a further one would only lie in it as a foreign folder. No link, no key, no folder follows.
    if (hasGit) {
      rows.push({
        id,
        why: 'project-is-repository',
        words: 'This project is itself a repository, so nothing is copied into it.',
      });
      continue;
    }
    if (inProject.includes(id)) {
      rows.push({ id, why: 'in-project', words: `${row.owner}/${row.name} is in this project already.` });
      continue;
    }
    const there = onComputer.find(pair => same(pair, row));
    if (there !== undefined) {
      // Not copied: the row says where it lies (a place of the person's own), and that it can be added under Repositories.
      rows.push({
        id,
        path: there.at,
        why: 'on-computer',
        words: `${row.owner}/${row.name} is on this computer at ${there.at}. It can be added to this project under Repositories.`,
      });
      continue;
    }
    if (free !== undefined && row.sizeKb !== undefined && spent + row.sizeKb > free) {
      rows.push({ id, why: 'no-room', words: 'There is not enough room on this disk (GitHub gives an about size).' });
      continue;
    }
    spent += row.sizeKb ?? 0;
    if (straightIn) {
      rows.push({ id, path: base, words: 'It will lie straight in this folder.' });
      continue;
    }
    const chosen = await freeName(facts.folder, row, used);
    used.add(chosen.name.toLowerCase());
    rows.push({
      id,
      path: `${base === '/' ? '' : base}/${chosen.name}`,
      folderName: chosen.name,
      ...(chosen.renamed ? { renamed: true, words: `It will be called ${chosen.name}.` } : {}),
    });
  }

  const first = project?.accounts?.[0];
  const laterUses = first !== undefined && first !== account.id ? await deps.loginOf(first) : undefined;
  return {
    base,
    mode: straightIn ? 'straight-in' : 'own-folder',
    facts: {
      taken: [...facts.names],
      ...(facts.more ? { takenMore: true } : {}),
      inProject: inProject.slice(0, 2000),
      ...(inProject.length > 2000 ? { inProjectMore: true } : {}),
      onComputer: onComputer.slice(0, 2000).map(({ owner, name }) => ({ owner, name })),
      ...(onComputer.length > 2000 ? { onComputerMore: true } : {}),
    },
    rows,
    key: {
      present: project === undefined ? false : await deps.keyPresent(project.id, account),
      linked: project?.accounts?.includes(account.id) === true,
    },
    ...(laterUses === undefined ? {} : { laterUses }),
    ...(free === undefined ? {} : { freeKb: free }),
  };
}

/** A folder name that starts with a dot, or is `node_modules`, is never a final name: the gate would refuse the folder (`.ssh`, `.github`). */
const isHiddenOrModules = (name: string): boolean => name.startsWith('.') || name.toLowerCase() === 'node_modules';

/** The first free folder name: the repository's own, else `<owner>-<name>`, else with `-2`, `-3`…, asked of the disk itself. */
async function freeName(
  folder: FolderNamesView,
  row: GitRepository,
  used: ReadonlySet<string>,
): Promise<{ readonly name: string; readonly renamed: boolean }> {
  const free = async (name: string): Promise<boolean> =>
    !used.has(name.toLowerCase()) &&
    !PART_NAME.test(name) &&
    !isHiddenOrModules(name) &&
    (await folder.lookup(name)) === 'missing';
  if (await free(row.name)) return { name: row.name, renamed: false };
  const owned = `${row.owner}-${row.name}`;
  for (let n = 1; n < 1000; n += 1) {
    const candidate = n === 1 ? owned : `${owned}-${String(n)}`;
    if (await free(candidate)) return { name: candidate, renamed: true };
  }
  return { name: `${owned}-${String(row.id)}`, renamed: true };
}
