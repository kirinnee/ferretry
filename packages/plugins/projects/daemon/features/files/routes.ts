import { type FerretsApi, FerretSearchQuerySchema, isSharedSecretRoot } from '@ferretry/core-ferrets/contract';
import type { SecretPathBase } from '@ferretry/std';
import { isFerretCall } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  DEFAULT_PROJECT_FILE_MATCHES,
  MAX_PROJECT_FILE_MATCHES,
  type ProjectFilesAnswer,
  type ProjectFilesStatus,
  type ProjectIndexSummary,
  ProjectIdSchema,
  type ProjectInfo,
} from '../../../contract/index.ts';
import { join } from 'node:path';
import type { FolderPins } from './pins.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { belowHome, visibilityOf } from '../folders/fence.ts';
import { outsideHomeGate } from '../folders/outside-gate.ts';
import { ProjectFolderRefused } from './build.ts';
import type { Listed, ProjectLists } from './beside.ts';
import { IndexCacheBusy } from './cache.ts';
import type { LookAtNames } from './look.ts';

/** The project a request names, or the 400/404 that says why not. */
async function projectOf(registry: ProjectRegistry, raw: string | undefined): Promise<ProjectInfo> {
  const id = ProjectIdSchema.safeParse(decodeParameter(raw ?? ''));
  if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
  const project = await registry.find(id.data);
  if (project === undefined) throw new ApiError(404, `no project ${id.data}`, 'not-found');
  return project;
}

/** `?q=` as the finder takes it: absent or empty lists the top of the index; text is validated like every file search. */
function queryOf(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = FerretSearchQuerySchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, 'the search text is not usable', 'invalid_query');
  return parsed.data;
}

/** `?limit=`: a whole number from 1 to {@link MAX_PROJECT_FILE_MATCHES}. */
function limitOf(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PROJECT_FILE_MATCHES;
  const limit = /^\d{1,4}$/u.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PROJECT_FILE_MATCHES)
    throw new ApiError(400, `limit is a whole number from 1 to ${String(MAX_PROJECT_FILE_MATCHES)}`, 'invalid_limit');
  return limit;
}

/**
 * `?showHidden=true`: the person turned on "Show hidden". Only `true` or `false` is a value. A ferret never gets hidden
 * entries, whatever it sends (the route is a person's, so this is the second lock). The secret set is never shown either way.
 */
function showHiddenOf(call: CallContext, raw: string | undefined): boolean {
  if (raw === undefined) return false;
  if (raw !== 'true' && raw !== 'false') throw new ApiError(400, 'showHidden is true or false', 'invalid_show_hidden');
  return raw === 'true' && !isFerretCall(call);
}

/** A folder that cannot be indexed is told apart: private (403) from not there (404). Nothing else is said about it. */
function refusal(error: unknown): never {
  if (error instanceof ProjectFolderRefused)
    throw error.reason === 'private'
      ? new ApiError(403, 'this project folder is private and is not indexed', 'project_folder_private')
      : new ApiError(404, 'this project folder is not available', 'project_folder_unavailable');
  if (error instanceof IndexCacheBusy)
    throw new ApiError(503, 'the file index is busy building other projects; try again shortly', 'index_busy');
  throw error;
}

/** Where a registered path really is: the owner's home, and what a path resolves to (`undefined`: nothing is there). */
export interface FilePlace {
  readonly home: () => Promise<string>;
  readonly resolve: (path: string) => Promise<string | undefined>;
}

/**
 * Asked before ANY of the three routes touches the cache or starts a build (owner decision D3, the gate U4 built for the
 * folder explorer and the repository scan): a project folder OUTSIDE the home is read only by a caller that passes
 * `filesystem.configure` (a passkey step-up for a remote device; the caller at the machine is ungoverned, and the gate says
 * so from how the request ARRIVED). The decision is on the registered spelling AND on where it really resolves, before
 * anything is read or answered from memory; it is made once per request, so a step-up is spent once.
 *
 * Then a registered place that resolves somewhere else is no longer the project: what was indexed there is forgotten and
 * nothing is answered from memory (nor is a rebuild started on it).
 */
async function admit(
  call: CallContext,
  lists: Pick<ProjectLists, 'evict'>,
  project: ProjectInfo,
  place: FilePlace,
): Promise<void> {
  const home = await place.home();
  let decided: Promise<void> | undefined;
  const gate = (): Promise<void> => {
    decided ??= outsideHomeGate(call)();
    return decided;
  };
  if (belowHome(project.path, home) === undefined) await gate();
  const resolved = await place.resolve(project.path);
  if (resolved !== undefined && belowHome(resolved, home) === undefined) await gate();
  if (resolved === project.path.replace(/(?<=.)\/+$/u, '')) return;
  lists.evict(project.id);
  throw new ProjectFolderRefused('unavailable');
}

/** A summary that names only the folders the daemon let through; one it did not is left out without a word. */
const summaryOf = (summary: ProjectIndexSummary, folders: ReadonlySet<string>): ProjectIndexSummary => ({
  ...summary,
  biggestFolders: summary.biggestFolders.filter(row => folders.has(row.folder)),
  nestedWorktrees: summary.nestedWorktrees.filter(folder => folders.has(folder)),
});

const foldersOf = (summary: ProjectIndexSummary | undefined): readonly string[] =>
  summary === undefined ? [] : [...summary.biggestFolders.map(row => row.folder), ...summary.nestedWorktrees];

/** Said only where it matters: the small list was whole, so nothing is missing. */
const reducedOf = (held: Listed): { readonly reduced?: true } =>
  held.reduced && held.summary?.coverage === 'partial' ? { reduced: true } : {};

/** The status of a project's list, with its folder names looked at like every other name. */
async function statusOf(held: Listed, project: ProjectInfo, look: LookAtNames): Promise<ProjectFilesStatus> {
  if (held.summary === undefined) return { rebuilding: held.rebuilding };
  const shown = await look(project.path, {
    paths: [],
    folders: foldersOf(held.summary),
    showHidden: false,
    atMost: 0,
  });
  return { rebuilding: held.rebuilding, index: summaryOf(held.summary, shown.folders), ...reducedOf(held) };
}

/**
 * `GET /v1/projects/:id/files?q=<text>&limit=<1..200, default 50>`: the best matches in the project's file index, and what
 * the index could and could not see. The FIRST read of a project waits for its build; later ones answer from memory.
 * The search runs on this machine, so a phone over a relay is sent a few rows and never the list.
 *
 * Every name of the answer passed the daemon's own look. Of a SEARCH only what passed is counted, and `more` says that there
 * are more than one page: a count the list program made would tell somebody who types a private name that it is there.
 */
export const filesRoute =
  (registry: ProjectRegistry, lists: ProjectLists, place: FilePlace, look: LookAtNames): RouteHandler =>
  async call => {
    for (const [name] of call.request.query) {
      if (name !== 'q' && name !== 'limit' && name !== 'showHidden')
        throw new ApiError(400, `unknown files parameter ${name}`, 'unknown_parameter');
    }
    const project = await projectOf(registry, call.params.get('id'));
    const query = queryOf(queryValue(call.request, 'q'));
    const limit = limitOf(queryValue(call.request, 'limit'));
    const showHidden = showHiddenOf(call, queryValue(call.request, 'showHidden'));
    const what = { ...(query === undefined ? {} : { query }), showHidden };
    const answer = await admit(call, lists, project, place)
      .then(async (): Promise<ProjectFilesAnswer> => {
        const held = await lists.ask('read', project, what);
        // A read waits for the first list, so there is one; an answer without it is no answer to a read.
        if (held.summary === undefined) throw new IndexCacheBusy();
        const { files, folders } = await look(project.path, {
          paths: held.paths,
          folders: foldersOf(held.summary),
          showHidden,
          // One more than is shown says that there are more.
          atMost: limit + 1,
        });
        const more = files.length > limit;
        const page = files.slice(0, limit);
        return {
          files: page,
          total: query === undefined && more ? held.total : page.length,
          ...(more ? { more: true } : {}),
          rebuilding: held.rebuilding,
          index: summaryOf(held.summary, folders),
          ...reducedOf(held),
        };
      })
      .catch(refusal);
    return jsonResponse(answer);
  };

/** A control character (NUL, a line break, DEL) or a backslash: never part of a name served. */
const hasUnusableCharacter = (text: string): boolean =>
  [...text].some(character => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f || character === '\\';
  });

/** What a path below a project folder may look like before anything is opened: relative, no NUL, no `.` or `..` segment. */
function contentPathOf(raw: string | undefined): string {
  const bad = new ApiError(400, 'that path is not usable', 'invalid_path');
  if (raw === undefined || raw === '' || raw.length > 4096 || raw.startsWith('/') || hasUnusableCharacter(raw))
    throw bad;
  if (raw.split('/').some(segment => segment === '.' || segment === '..' || segment === '')) throw bad;
  return raw;
}

/**
 * The list's own privacy verdict, asked again for what a read would open (without building an index): the project folder
 * (it must be the registered place and not private), then EVERY folder on the way to the file. A private one is refused
 * with the list's words; one that could not be judged is not opened. The folder is held only for the look and closed again.
 */
async function mayShow(pins: FolderPins, folder: string, path: string): Promise<SecretPathBase | undefined> {
  const held = await pins.project(folder);
  if (!held.ok) throw new ProjectFolderRefused(held.reason === 'private' ? 'private' : 'unavailable');
  const rootReal = held.root.rootReal;
  await held.root.close().catch(() => undefined);
  // The folder itself is a key store or a secret name: nothing beneath it is innocent (as the list's build says).
  if (isSharedSecretRoot(rootReal.split('/').filter(Boolean).join('/'))) throw new ProjectFolderRefused('private');
  let real = rootReal;
  for (const name of path.split('/').slice(0, -1)) {
    real = join(real, name);
    const verdict = await pins.descendant(real);
    if (verdict === 'private') throw new ProjectFolderRefused('private');
    if (verdict !== undefined) throw new ProjectFolderRefused('unavailable');
  }
  // The same base the list judges names with (the real root and the home), so the two never disagree about a home-only secret.
  return pins.home === undefined ? undefined : { root: rootReal, home: pins.home };
}

/**
 * `GET /v1/projects/:id/files/content?path=<relative>`: ONE file below a registered project's folder, read by a PERSON
 * through Ferrets' own file read (`readProjectFileAsPerson`, the same service, pinner, policy and masking as
 * `GET /v1/ferrets/:ferretId/fs/file`) and never by a reader of Projects'. Only `path` is a parameter. The place is
 * admitted first, exactly as the index routes do: a folder that is no longer the registered one reads nothing. The folder
 * handed over is the REGISTERED one; Ferrets cannot tell a registered folder from any string, so Projects names it after
 * admission. No Ferrets (or one without the method): a plain 503, and no second reader.
 */
export const fileContentRoute =
  (
    registry: ProjectRegistry,
    lists: Pick<ProjectLists, 'evict'>,
    place: FilePlace,
    ferrets: () => Pick<FerretsApi, 'readProjectFileAsPerson'> | undefined,
    pins: () => Promise<FolderPins>,
  ): RouteHandler =>
  async call => {
    for (const [name] of call.request.query) {
      if (name !== 'path') throw new ApiError(400, `unknown files parameter ${name}`, 'unknown_parameter');
    }
    // A ferret's token is refused before the project, the folder or a file is touched (the manifest says caller: person; this is the second lock).
    if (isFerretCall(call))
      throw new ApiError(403, 'a project file is read by a person, not by a ferret', 'person_only');
    const project = await projectOf(registry, call.params.get('id'));
    const path = contentPathOf(queryValue(call.request, 'path'));
    const read = ferrets()?.readProjectFileAsPerson;
    if (read === undefined)
      throw new ApiError(
        503,
        'files cannot be opened here: this machine has no file reader',
        'file_reader_unavailable',
      );
    await admit(call, lists, project, place).catch(refusal);
    const base = await mayShow(await pins(), project.path, path).catch(refusal);
    // What the list never shows to anyone (a key, a sign-in file, a private folder's name wherever it sits) is not opened either.
    if (visibilityOf(path, base) === 'secret')
      throw new ApiError(403, 'this file is private and is not shown', 'project_file_private');
    return jsonResponse(await read(project.path, path, isFerretCall(call)));
  };

/** `GET /v1/projects/:id/files/status`: the coverage block alone, never waiting for a build, for a badge. */
export const filesStatusRoute =
  (registry: ProjectRegistry, lists: ProjectLists, place: FilePlace, look: LookAtNames): RouteHandler =>
  async call => {
    const project = await projectOf(registry, call.params.get('id'));
    const status = await admit(call, lists, project, place)
      .then(async () => await statusOf(await lists.ask('status', project, { showHidden: false }), project, look))
      .catch(refusal);
    return jsonResponse(status);
  };

/** `POST /v1/projects/:id/files/rescan`: starts a rebuild (or joins the one running) and answers at once. */
export const filesRescanRoute =
  (registry: ProjectRegistry, lists: ProjectLists, place: FilePlace, look: LookAtNames): RouteHandler =>
  async call => {
    const project = await projectOf(registry, call.params.get('id'));
    const status = await admit(call, lists, project, place)
      .then(async () => await statusOf(await lists.ask('rescan', project, { showHidden: false }), project, look))
      .catch(refusal);
    return jsonResponse(status);
  };
