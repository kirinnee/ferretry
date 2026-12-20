import { ApiError, decodeParameter, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import {
  CloneRepoRequestSchema,
  cloneFolderName,
  type ProjectId,
  ProjectIdSchema,
  ExtraRepoRequestSchema,
  type ProjectInfo,
  type ProjectRefusal,
  REPO_CLASH_CODE,
  type ProjectReposAnswer,
  SetProjectAccountsRequestSchema,
} from '../../../contract/index.ts';
import type { ProjectJobs } from '../jobs/index.ts';
import type { ProjectFolders } from '../../lib/ports.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { belowHome } from '../folders/fence.ts';
import { folderPolicy } from '../folders/policy.ts';
import { outsideHomeGate } from '../folders/outside-gate.ts';
import { folderClash } from './common-clash.ts';
import { unshrunk } from './keep-rows.ts';
import { isScannableRepoName, type ScanDeps, scanRepos } from './scan.ts';

export const projectId = (raw: string | undefined) => {
  const id = ProjectIdSchema.safeParse(decodeParameter(raw ?? ''));
  if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
  return id.data;
};

/**
 * `GET /v1/projects/:id/repos`: scans the project folder now and answers (and keeps) what it found. A scan that did not
 * see everything (`truncated`: a bound, a refused or missing folder, an unreadable one) only ADDS what it found: a stored
 * repository it did not see, and the account linked to it, stay.
 *
 * Two stages, as the folder explorer has them (owner decision D3, lead decision R1). The route declares `filesystem.use`: that
 * reads what is SAVED for a project. STARTING a scan of a project folder OUTSIDE the home is new disk I/O outside the home
 * and needs `filesystem.configure` too (`outside-gate.ts`: a passkey step-up for a remote device; the caller at the machine
 * is ungoverned). A caller the gate refuses is answered what was saved, `truncated` (nothing was looked at, so it is not the
 * whole list), with no I/O and nothing written. A call with no standing at all is refused, never read on a guess.
 */
export const reposRoute =
  (
    registry: ProjectRegistry,
    scan: ScanDeps,
    listChanged: (id: ProjectId) => void = () => undefined,
    now: () => number = () => performance.now(),
  ): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const project = await registry.find(id);
    if (project === undefined) throw new ApiError(404, `no project ${id}`, 'not-found');
    // ONE decision per call (a step-up is spent once): asked here for a stored spelling outside the home, and by the scan for
    // where the folder RESOLVES to, which a spelling under the home can differ from.
    let decided: Promise<void> | undefined;
    const gate = (): Promise<void> => {
      decided ??= outsideHomeGate(call)();
      return decided;
    };
    // The plain answer is bounded by time: a server cuts a request that idles for 10 s, so the walk stops at
    // {@link PLAIN_SCAN_MS} and says it did not see everything. The job route (the wizard) has no such bound.
    const started = now();
    const bounded: ScanDeps = { ...scan, expired: () => now() - started >= PLAIN_SCAN_MS };
    return jsonResponse(await keepScan(registry, bounded, listChanged, project, gate));
  };

/** How long the plain `GET .../repos` walks before it answers what it has: inside the 10 s a request may idle. */
export const PLAIN_SCAN_MS = 8000;

/**
 * `POST /v1/projects/:id/repos/scan` (B5-19 S4): the same scan as `GET .../repos`, run in the daemon as a job, so the wizard
 * can say "312 folders checked · 3 repos found" while it walks and the tab may close without stopping it. It answers 202 with
 * the job; `GET /v1/projects/jobs/:id` reads the counts and, at the end, the very answer the plain route gives.
 *
 * The outside-home decision is asked HERE, in the request that has the caller's standing (a step-up is spent once, at the
 * decision): a caller the gate refuses gets, as from the plain route, a job that ends `done` at once with what was saved,
 * `truncated`, and nothing is looked at. A daemon that cannot decide (503) is refused here and no job starts. Where the scan
 * itself needs the decision again (a spelling under the home that resolves outside it) it reads the same answer.
 */
export const scanJobRoute =
  (
    registry: ProjectRegistry,
    scan: ScanDeps,
    jobs: ProjectJobs,
    listChanged: (id: ProjectId) => void = () => undefined,
  ): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const project = await registry.find(id);
    if (project === undefined) throw new ApiError(404, `no project ${id}`, 'not-found');
    let decided: Promise<void> | undefined;
    const gate = (): Promise<void> => {
      decided ??= outsideHomeGate(call)();
      return decided;
    };
    let refused: unknown;
    if (belowHome(project.path, await scan.browser.home()) === undefined) {
      try {
        await gate();
      } catch (refusal) {
        if (!(refusal instanceof ApiError) || refusal.status !== 403) throw refusal;
        refused = refusal;
      }
    }
    const decision = (): Promise<void> => (refused === undefined ? gate() : Promise.reject(refused));
    const started = jobs.startScan(report =>
      keepScan(registry, { ...scan, progress: report }, listChanged, project, decision),
    );
    if (!started.ok) throw new ApiError(429, started.error.message, started.error.code);
    return jsonResponse(started.value, 202);
  };

/** The tail of each project's publication chain; a project with nothing waiting has no entry. */
const publishing = new Map<ProjectId, Promise<unknown>>();

/**
 * Runs `step` after every earlier step for the same project has finished, so two overlapping scans never read the same saved
 * row and write over each other. A failed step never blocks the next one, and an idle project leaves nothing behind.
 */
const oneAtATime = <T>(id: ProjectId, step: () => Promise<T>): Promise<T> => {
  const run = (publishing.get(id) ?? Promise.resolve()).then(() => step());
  const tail = run.catch(() => undefined);
  publishing.set(id, tail);
  void tail.then(() => {
    if (publishing.get(id) === tail) publishing.delete(id);
  });
  return run;
};

/** Scans the project folder, keeps what it found on the record and answers it; the gate is the call's one outside-home decision. */
export const keepScan = async (
  registry: ProjectRegistry,
  scan: ScanDeps,
  listChanged: (id: ProjectId) => void,
  project: ProjectInfo,
  gate: () => Promise<void>,
  cloned?: string,
  discovered?: (paths: readonly string[]) => void,
  /** Asked of what the scan found before anything is kept: true leaves the record exactly as it was (a result the caller does not trust). */
  discard?: (result: Awaited<ReturnType<typeof scanRepos>>) => boolean,
): Promise<ProjectReposAnswer> => {
  const id = project.id;
  // Only the gate's own refusal means "saved results only"; a daemon that cannot decide (503) stays an error.
  const savedOnly = (refusal: unknown) => {
    if (!(refusal instanceof ApiError) || refusal.status !== 403) throw refusal;
    return {
      repos: [...(project.repos ?? []), ...extraEntries(project)],
      truncated: true,
      truncatedBy: 'refused' as const,
    };
  };
  if (belowHome(project.path, await scan.browser.home()) === undefined) {
    try {
      await gate();
    } catch (refusal) {
      return savedOnly(refusal);
    }
  }
  let result: Awaited<ReturnType<typeof scanRepos>>;
  try {
    result = await scanRepos(project.path, { ...scan, outsideHome: gate });
  } catch (refusal) {
    if (cloned !== undefined) throw refusal;
    return savedOnly(refusal);
  }
  if (discard?.(result) === true)
    return {
      repos: [...(project.repos ?? []), ...extraEntries(project)],
      truncated: true,
      truncatedBy: result.truncatedBy ?? 'time',
    };
  discovered?.(result.checkoutPaths);
  if (cloned !== undefined && !result.checkoutPaths.includes(cloned))
    throw cloneRefused(
      'Git finished, but the new repository could not be listed. Check the project folder before trying again.',
    );
  // A scan that changed the list means the folder changed under what the file index holds (plan §3.5): it is out of date.
  // The registry says so from inside its serial update: a scan that overlapped another is judged against what that one wrote.
  // A scan that did not see everything must not shrink a saved row (a dropped clone would start with the host's identity).
  // The fresh record's own list is the base: an empty one (a complete scan removed the last row) must not fall back to the list
  // THIS scan started from, which would bring back a checkout it never saw. A project that is gone answers 404 below.
  const kept = await oneAtATime(id, async () => {
    // The caller's distrust is judged again here: what it judged may have changed while this step waited its turn.
    if (discard?.(result) === true) return 'discarded' as const;
    const found = result.truncated ? unshrunk((await registry.find(id))?.repos ?? [], result.repos) : result.repos;
    return registry.recordRepos(id, found, !result.truncated, () => listChanged(id));
  });
  if (kept === 'discarded')
    return {
      repos: [...(project.repos ?? []), ...extraEntries(project)],
      truncated: true,
      truncatedBy: result.truncatedBy ?? 'time',
    };
  if (!kept.ok) throw new ApiError(404, kept.error.message, 'not-found');
  return {
    repos: [...(kept.value.repos ?? []), ...extraEntries(kept.value)],
    truncated: result.truncated,
    ...(result.truncatedBy === undefined ? {} : { truncatedBy: result.truncatedBy }),
  };
};

/** `PUT /v1/projects/:id/accounts` `{accounts}`: the whole list, in order. Answers the project. */
export const accountsRoute =
  (registry: ProjectRegistry): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const body = await parseBody(call.request, SetProjectAccountsRequestSchema);
    const set = await registry.setAccounts(id, body.accounts);
    if (!set.ok) throw new ApiError(404, set.error.message, 'not-found');
    return jsonResponse(set.value);
  };

/** The one sentence a clone refused for a reason the owner can fix says; each is a 422 `project_clone_failed`. */
const cloneRefused = (message: string): ApiError => new ApiError(422, message, 'project_clone_failed');

/**
 * `POST /v1/projects/:id/repos` `{url}`: clones another repository into an existing project, as a folder named after it,
 * then scans the project so the new repository is on the record. Remote sources only, cloned inside a held, exclusively
 * created destination, never over something that is already there. A project that is itself a repository is
 * refused: a scan never looks inside a repository, so a clone made there would not be listed.
 *
 * The route declares `filesystem.configure` (it writes the disk). A project outside the home is gated BEFORE anything is cloned,
 * as the scan is, and the one decision serves both. Answers what `GET .../repos` answers.
 */
export const cloneRoute =
  (
    registry: ProjectRegistry,
    folders: ProjectFolders,
    scan: ScanDeps,
    listChanged: (id: ProjectId) => void = () => undefined,
  ): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const body = await parseBody(call.request, CloneRepoRequestSchema);
    const project = await registry.find(id);
    if (project === undefined) throw new ApiError(404, `no project ${id}`, 'not-found');
    const leaf = cloneFolderName(body.url);
    if (leaf === null) throw cloneRefused('That address does not name a repository to clone.');
    if (!isScannableRepoName(leaf))
      throw cloneRefused('That repository name is hidden or skipped by the project scanner.');
    const target = `${project.path === '/' ? '' : project.path}/${leaf}`;
    let decided: Promise<void> | undefined;
    const gate = (): Promise<void> => {
      decided ??= outsideHomeGate(call)();
      return decided;
    };
    const home = await scan.browser.home();
    if (belowHome(project.path, home) === undefined) await gate();
    if (!(await folders.mayName(target))) throw cloneRefused('That folder is one Ferretry keeps for itself.');
    if (project.git !== undefined)
      throw cloneRefused(
        'This project is itself a repository, so a clone inside it would not be listed. Clone beside it.',
      );
    const policy = await folderPolicy(scan.browser, home, gate);
    const verdict = async (real: string) => {
      if (real !== project.path && real !== target) return 'outside' as const;
      const look = await policy.look(real);
      return look.complete ? look.verdict : ('private' as const);
    };
    if ((await scan.browser.leaf(project.path)) !== 'present')
      throw cloneRefused('The project folder changed. Choose it again.');
    const parent = await scan.browser.open(project.path, verdict);
    if (!parent.ok) throw cloneRefused('The project folder changed or is not allowed. Choose it again.');
    try {
      if ((await parent.folder.lookup('.git')) !== 'missing')
        throw cloneRefused(
          'This project is itself a repository, so a clone inside it would not be listed. Clone beside it.',
        );
      if ((await parent.folder.lookup(leaf)) !== 'missing')
        throw cloneRefused(`${leaf} already exists in this project.`);
    } finally {
      await parent.folder.close();
    }
    try {
      await folders.gitCloneInto(body.url, project.path, leaf, verdict);
    } catch (failure) {
      if (failure instanceof ApiError) throw failure;
      throw cloneRefused('git clone failed');
    }
    return jsonResponse(await keepScan(registry, scan, listChanged, project, gate, leaf));
  };

/** The repositories from elsewhere as the repository list shows them: absolute, marked `extra`. */
export const extraEntries = (project: ProjectInfo): ProjectReposAnswer['repos'] =>
  (project.extraRepos ?? []).map(extra => ({ path: extra.path, extra: true as const }));

const extraRefusal = (refusal: ProjectRefusal): ApiError =>
  refusal.code === 'not_found'
    ? new ApiError(404, refusal.message, 'not-found')
    : new ApiError(
        422,
        refusal.message,
        refusal.code === REPO_CLASH_CODE ? REPO_CLASH_CODE : 'project_extra_repo_refused',
        undefined,
        refusal.project === undefined ? undefined : { project: refusal.project },
      );

/** `POST /v1/projects/:id/repos/extra` `{path}`: adds a repository from elsewhere. Answers the project. */
export const addExtraRoute =
  (
    registry: ProjectRegistry,
    listChanged: (id: ProjectId) => void = () => undefined,
    folders?: Pick<ProjectFolders, 'canonical' | 'gitCommonDirectory' | 'home'>,
  ): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const body = await parseBody(call.request, ExtraRepoRequestSchema);
    // A repository has one owner whatever its checkouts: a clone or work tree another project's scan recorded counts.
    const clash = folders === undefined ? undefined : await folderClash(await registry.list(), id, folders, body.path);
    if (clash !== undefined) throw extraRefusal(clash);
    const added = await registry.addExtraRepo(id, body.path);
    if (!added.ok) throw extraRefusal(added.error);
    listChanged(id);
    return jsonResponse(added.value);
  };

/** `DELETE /v1/projects/:id/repos/extra` `{path}`: takes a repository from elsewhere off the project. Answers the project. */
export const removeExtraRoute =
  (registry: ProjectRegistry, listChanged: (id: ProjectId) => void = () => undefined): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const body = await parseBody(call.request, ExtraRepoRequestSchema);
    const removed = await registry.removeExtraRepo(id, body.path);
    if (!removed.ok) throw extraRefusal(removed.error);
    listChanged(id);
    return jsonResponse(removed.value);
  };
