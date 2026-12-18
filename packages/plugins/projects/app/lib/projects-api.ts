/**
 * THE APP'S HALF OF PROJECT REGISTRATION.
 *
 * `@ferretry/plugin-projects/contract` OWNS BOTH DIRECTIONS. The request is parsed by `RegisterProjectRequestSchema`
 * before it is sent and the answer by `ProjectInfoSchema`, so a draft this app assembled wrongly is refused here
 * rather than becoming a 422 the reader has to interpret, and there is no third declaration of either shape.
 *
 * REGISTERING IS IDEMPOTENT BY DESIGN, and the caller has to be able to tell. The daemon answers a folder it already
 * holds with the RECORD IT ALREADY HELD — same `id`, original `createdAt`, original `source` — rather than minting a
 * second one. So a 200 does not prove anything was created, and a surface that says "added" over an existing record is
 * lying in the one case a reader most needs the truth. `alreadyRegistered` is the comparison that separates the two,
 * made against the rows the app already has.
 */
import {
  DIFFERENT_REPO_CODE,
  HOME_FOLDER_CODE,
  INSIDE_PROJECT_CODE,
  isFinishedPhase,
  type MoveProjectAnswer,
  MoveProjectAnswerSchema,
  MoveProjectRequestSchema,
  type ProjectFolderStatus,
  ProjectFolderStatusSchema,
  type ProjectInfo,
  ProjectInfoSchema,
  type ProjectJob,
  ProjectJobSchema,
  ProjectListSchema,
  type ProjectRef,
  ProjectRefSchema,
  type ProjectRemovalPreview,
  ProjectRemovalPreviewSchema,
  type ProjectRegistration,
  ProjectRegistrationSchema,
  type ProjectReposAnswer,
  type RegisterProjectRequest,
  RegisterProjectRequestSchema,
  type RemoveProjectAnswer,
  RemoveProjectAnswerSchema,
  type RemoveProjectRequest,
  RemoveProjectRequestSchema,
  RenameProjectRequestSchema,
} from '../../contract/index.ts';
import type { ProjectsClient } from './client.ts';

export const LIST_ROUTE = 'GET /v1/projects';
export const REGISTER_ROUTE = 'POST /v1/projects';
export const REMOVE_ROUTE = 'DELETE /v1/projects/:id';
const REMOVAL_ROUTE = 'GET /v1/projects/:id/removal';
export const RENAME_ROUTE = 'PATCH /v1/projects/:id';
export const MOVE_ROUTE = 'POST /v1/projects/:id/move';
export const FOLDER_ROUTE = 'GET /v1/projects/:id/folder';
export const JOB_ROUTE = 'GET /v1/projects/jobs/:id';
export const SCAN_ROUTE = 'POST /v1/projects/:id/repos/scan';

/** How often a running clone is read (B5-19 S3). */
export const JOB_POLL_MS = 1000;

/** The registry, parsed whole: a row keeps its `id`, `source`, `createdAt` and git attachment. */
export const fetchProjects = async (client: ProjectsClient): Promise<readonly ProjectInfo[]> =>
  ProjectListSchema.parse(await client.call(LIST_ROUTE));

/**
 * Registers one folder on exactly the paired daemon and answers with the record that daemon now holds for it. Every
 * variant of the request goes through this one call, including `confirmed-discovery`: confirming a folder a ferret
 * used is the same deliberate write as adding one by hand, and a second entry point would be the first step towards a
 * scan that enrols without being asked.
 */
export const registerProject = async (
  client: ProjectsClient,
  request: RegisterProjectRequest,
  options: CloneFollow = {},
): Promise<ProjectRegistration> => {
  const body = RegisterProjectRequestSchema.parse(request);
  // A clone is a job in the daemon (it answers 202 with the job): follow it to its end, so every caller that only wants
  // the project keeps working, and one that wants progress passes `onProgress`.
  if (body.kind === 'clone') return await followClone(client, await startClone(client, body), options);
  return ProjectRegistrationSchema.parse(await client.call(REGISTER_ROUTE, { body }));
};

/** Starts a clone in the daemon and answers its job (first phase) at once. */
export const startClone = async (client: ProjectsClient, request: RegisterProjectRequest): Promise<ProjectJob> =>
  ProjectJobSchema.parse(await client.call(REGISTER_ROUTE, { body: RegisterProjectRequestSchema.parse(request) }));

/** Where one clone stands now. A job the daemon no longer holds is a 404 the caller reads as "forgotten". */
export const fetchJob = async (client: ProjectsClient, id: string): Promise<ProjectJob> =>
  ProjectJobSchema.parse(await client.call(JOB_ROUTE, { params: { id } }));

export interface CloneFollow {
  /** Told every job reading, the first included, so a screen can draw git's phase and percent. */
  readonly onProgress?: (job: ProjectJob) => void;
  /** Stops reading (the screen left); the clone itself keeps going in the daemon. */
  readonly signal?: AbortSignal;
  readonly pollMs?: number;
  /** A test's clock. */
  readonly wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Said when the daemon no longer holds the job being read (a restart, or ten minutes after it ended). */
export const CLONE_FORGOTTEN =
  'The daemon no longer knows this clone. It may have restarted. Look in the project list, then try again.';

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    if (signal?.aborted === true) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/**
 * Reads a job about once a second until it ends, telling `onProgress` every reading, and answers the ended job. Stops at once
 * when `signal` aborts (throws `CLONE_STOPPED`: the tab left, the job did not stop). A job the daemon no longer holds
 * throws `CLONE_FORGOTTEN`. Whether the end is `done` or `failed` is the caller's to read.
 */
const followJob = async (
  client: ProjectsClient,
  first: ProjectJob,
  { onProgress, signal, pollMs = JOB_POLL_MS, wait = sleep }: CloneFollow = {},
): Promise<ProjectJob> => {
  let job = first;
  for (;;) {
    onProgress?.(job);
    if (isFinishedPhase(job.phase)) return job;
    await wait(pollMs, signal);
    if (signal?.aborted === true) throw new Error(CLONE_STOPPED);
    try {
      job = await fetchJob(client, job.id);
    } catch (cause) {
      if ((cause as { status?: unknown }).status === 404) throw new Error(CLONE_FORGOTTEN);
      throw cause;
    }
  }
};

/** A clone to its end: the project on `done`, git's sentence (as the daemon wrote it) thrown on `failed`. */
const followClone = async (
  client: ProjectsClient,
  first: ProjectJob,
  options: CloneFollow = {},
): Promise<ProjectRegistration> => {
  const job = await followJob(client, first, options);
  if (job.phase === 'done' && job.project !== undefined) return job.project;
  throw failedClone(job);
};

/**
 * What a failed clone throws. A clone refused for being INSIDE a project (the race the route's own check cannot see: another
 * registration landed while it ran) is shaped like the client's call error — `code` and `body: { project }` — so
 * `insideProjectOf` answers the project and a screen can offer "Open <name> instead". Any other failure is git's sentence.
 */
const failedClone = (job: ProjectJob): Error => {
  const failure = new Error(job.message ?? 'The clone failed.');
  if (job.refusal?.code !== INSIDE_PROJECT_CODE) return failure;
  return Object.assign(failure, { code: INSIDE_PROJECT_CODE, body: { project: job.refusal.project } });
};

/**
 * Scans a project's folder for repositories in the daemon (B5-19 S4) and follows it, so a screen can say "312 folders
 * checked · 3 repos found" while it walks (`onProgress` gets every reading: `foldersChecked`, `reposFound`). Answers what
 * the plain `GET /v1/projects/:id/repos` answers for the same walk. A refusal the daemon words (a folder outside the home
 * with no standing) is thrown as the call's own error, before any job.
 */
export const scanProjectRepos = async (
  client: ProjectsClient,
  projectId: string,
  options: CloneFollow = {},
): Promise<ProjectReposAnswer> => {
  const first = ProjectJobSchema.parse(await client.call(SCAN_ROUTE, { params: { id: projectId } }));
  const job = await followJob(client, first, options);
  if (job.phase === 'done' && job.repos !== undefined) return job.repos;
  throw new Error(job.message ?? 'The scan failed.');
};

/** What `followClone` throws when it was told to stop reading. */
export const CLONE_STOPPED = 'Stopped waiting for the clone. It keeps going in the daemon.';

/**
 * The project a refused registration says its folder is INSIDE, or `undefined` when the failure was anything else. The
 * daemon's 422 `inside_project` carries `project: { id, name }` beside its sentence; a screen offers "Open <name> instead".
 */
export const insideProjectOf = (cause: unknown): ProjectRef | undefined => {
  if (typeof cause !== 'object' || cause === null) return undefined;
  const { code, body } = cause as { code?: unknown; body?: unknown };
  if (code !== INSIDE_PROJECT_CODE || typeof body !== 'object' || body === null) return undefined;
  const parsed = ProjectRefSchema.safeParse((body as { project?: unknown }).project);
  return parsed.success ? parsed.data : undefined;
};

/** Whether a refused registration was the home folder (or one above it) asked for without a person's confirmation. */
export const isHomeFolderRefusal = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && (cause as { code?: unknown }).code === HOME_FOLDER_CODE;

/** Whether a refused move was a folder whose repository is not the project's (the person is asked "Move anyway?"). */
export const isDifferentRepoRefusal = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && (cause as { code?: unknown }).code === DIFFERENT_REPO_CODE;

/** What deleting one project would do to its worktrees: unpushed work, uncommitted files, live ferrets. Reads only. */
export const readRemovalPreview = async (client: ProjectsClient, id: string): Promise<ProjectRemovalPreview> =>
  ProjectRemovalPreviewSchema.parse(await client.call(REMOVAL_ROUTE, { params: { id } }));

/** Forgets one project, taking its worktrees first when asked (the folder is left alone); answers what went. */
export const removeProject = async (
  client: ProjectsClient,
  id: string,
  request: RemoveProjectRequest,
): Promise<RemoveProjectAnswer> =>
  RemoveProjectAnswerSchema.parse(
    await client.call(REMOVE_ROUTE, { params: { id }, body: RemoveProjectRequestSchema.parse(request) }),
  );

/** Renames one project (B5-19 S11) and answers the record the daemon now holds. Only the name moves: the id stays. */
export const renameProject = async (client: ProjectsClient, id: string, name: string): Promise<ProjectInfo> =>
  ProjectInfoSchema.parse(
    await client.call(RENAME_ROUTE, { params: { id }, body: RenameProjectRequestSchema.parse({ name }) }),
  );

/**
 * Points a project at the folder it was moved to and answers the record the daemon now holds: the id, name and settings stay, and
 * how its linked worktrees fared. `confirmHome` and `confirmDifferent` are the person’s own yes to the home folder and to a
 * folder with another repository, each sent only after the daemon asked.
 */
export const moveProject = async (
  client: ProjectsClient,
  id: string,
  folder: string,
  confirm: { readonly home?: boolean; readonly different?: boolean } = {},
): Promise<MoveProjectAnswer> =>
  MoveProjectAnswerSchema.parse(
    await client.call(MOVE_ROUTE, {
      params: { id },
      body: MoveProjectRequestSchema.parse({
        folder,
        ...(confirm.home === true ? { confirmHome: true } : {}),
        ...(confirm.different === true ? { confirmDifferent: true } : {}),
      }),
    }),
  );

/** Whether the folder a project was registered at is still a folder on the machine. */
export const readFolderStatus = async (client: ProjectsClient, id: string): Promise<ProjectFolderStatus> =>
  ProjectFolderStatusSchema.parse(await client.call(FOLDER_ROUTE, { params: { id } }));

/**
 * Whether the daemon’s answer is a folder it had already registered, decided by record `id` against the rows already
 * read — `id` is what the registry treats as identity; a path is not one.
 *
 * IT PROVES ONE DIRECTION ONLY. `true` means this app had already read that record. `false` means it had not — which
 * covers "the daemon created it just now" AND "the registry could not be read at all". So a surface may say "already
 * registered" on `true` and must not turn `false` into "created".
 */
export const alreadyRegistered = (known: readonly ProjectInfo[], answered: ProjectInfo): boolean =>
  known.some(project => project.id === answered.id);
