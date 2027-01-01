/**
 * THE BOARD'S WIRE, through the one generated client this half is given (§9.6): `GET /v1/board/find` (a page of one lane,
 * of a task's children or of some ferrets' tasks; with `since`, what changed), `GET /v1/board/counts`,
 * `GET|POST /v1/board/tasks/:taskId` and `GET /v1/board/projects`, each answer parsed with the board's own schema
 * (parse, don't validate). THE APP NEVER READS THE BOARD WHOLE: there is no route here that answers every task.
 *
 * A page and the counts are HELD reads (`keep: true`): the client sends the tag of the body it holds, a `304` is that body,
 * and `peek` answers the held body with no request so a screen can paint before the daemon says anything.
 *
 * A task id is unique on its machine only, so the store above this keys everything `(daemonId, id)`. The client is
 * already bound to one daemon and its credential; the machine argument names the slice the answer belongs to.
 *
 * A REFUSAL IS A VALUE. Reads throw {@link BoardReadError}; a write answers `BoardResult` so the caller can show
 * "needs a reason" or "owner only" without a try/catch, and the daemon's own error `code` rides along as `boardCode`.
 * There is no answer verb: a task never asks (#1552), so there is no route to answer one.
 */

import { AgendaListReadSchema } from '@ferretry/core-asks/contract/list-read';
import type { AskListSnapshot } from '@ferretry/core-asks/contract/v2';
import { andKeep, fromKept, keptFirst } from '@ferretry/app';
import type { ReadPress } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { heldRead, holdRead, isGrantRefusal, peekHeld, type HeldReadClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import {
  type BoardServerQuery,
  type BoardUnit,
  changesParams,
  countsParams,
  DESKTOP_PAGE,
  findParams,
  PHONE_PAGE,
} from './board-model.ts';
import { BOARD_UNSURE_MESSAGE } from '../../contract/unsure.ts';
import type { DaemonConnection } from './machine.ts';
import {
  type BoardErrorCode,
  BoardErrorCodeSchema,
  BoardIdsResponseSchema,
  type BoardProject,
  BoardProjectIdSchema,
  BoardProjectsResponseSchema,
  type BoardCountsResponse,
  BoardCountsResponseSchema,
  type BoardResult,
  boardErr,
  boardOk,
  type DesignPart,
  type DesignComment,
  DesignCommentAnswerSchema,
  type DesignCommentRequest,
  DesignCommentsAnswerSchema,
  type DesignCommentsSent,
  DesignCommentsSentSchema,
  type DesignCommentWritten,
  type DesignUnsent,
  DesignPartSchema,
  DesignStateAnswerSchema,
  type DesignView,
  type DesignWriteAnswer,
  DesignWriteAnswerSchema,
  type FindDelta,
  FindDeltaSchema,
  type FindPage,
  FindPageSchema,
  type HistoryPage,
  HistoryPageSchema,
  type TaskActionRequestInput,
  CardActionRequestSchema,
  type TaskCreateRequestInput,
  CardCreateRequestSchema,
  type TaskId,
  type TaskResponse,
  type TaskStartResponse,
  type TaskStartState,
  TaskStartStateSchema,
  readWorkSpec,
  type WorkSpecResponse,
  type WorkSpecState,
  WorkSpecStateSchema,
  safeReadTask,
  safeReadTaskStart,
} from '../../contract/index.ts';

/** The header that makes a retry of one click safe: the daemon answers a repeat of it with the first answer. */
export const REQUEST_ID_HEADER = 'x-fy-request-id';

/** A read the daemon refused or could not answer. */
export class BoardReadError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'BoardReadError';
  }
}

/** Why a board write was not applied. */
export interface BoardWriteError {
  /** HTTP status, or `0` when the request never got an answer. */
  readonly status: number;
  readonly message: string;
  /** The daemon's refusal (`reason-required`, `blocked-by`, …), when it named one. */
  readonly boardCode: BoardErrorCode | null;
}

/** An answer this device kept, and when the machine last said it (epoch ms). */
interface KeptAnswer<Body> {
  readonly body: Body;
  readonly savedAt: number;
}

/** The daemon reads and writes the board needs, injected rather than imported. */
export interface BoardPort {
  /** One page of `unit` (a lane, a task's children, some ferrets' tasks); `cursor` continues the one before. A held read. */
  find(
    daemon: DaemonConnection,
    query: BoardServerQuery,
    unit: BoardUnit,
    cursor?: string,
    press?: ReadPress,
  ): Promise<FindPage>;
  /** The page this device holds for the read, with no request; `undefined` when it holds none. */
  peekFind(
    daemon: DaemonConnection,
    query: BoardServerQuery,
    unit: BoardUnit,
    cursor?: string,
  ): Promise<KeptAnswer<FindPage> | undefined>;
  /** What changed after change `since` in the view's scope: the tasks as they are now, and the ids that are gone. */
  changes(daemon: DaemonConnection, query: BoardServerQuery, since: number): Promise<FindDelta>;
  /** The header's counts and each lane's count. A held read. */
  counts(daemon: DaemonConnection, query: BoardServerQuery, press?: ReadPress): Promise<BoardCountsResponse>;
  /** The counts this device holds, with no request. */
  peekCounts(daemon: DaemonConnection, query: BoardServerQuery): Promise<KeptAnswer<BoardCountsResponse> | undefined>;
  /** A task's history behind its window, newest first; `before` is the cursor a page named. */
  history(daemon: DaemonConnection, id: TaskId, before?: number): Promise<HistoryPage>;
  /** One task in full, or `null` when the daemon has no such task. */
  card(daemon: DaemonConnection, id: TaskId): Promise<TaskResponse | null>;
  /** One ferret's agenda (`GET /v1/ferrets/:ferretId/agenda`), or `null` when the daemon will not say: the task reads its asks from it. */
  agenda(daemon: DaemonConnection, ferret: string): Promise<AskListSnapshot | null>;
  /** Every task id on the machine. */
  ids(daemon: DaemonConnection): Promise<readonly TaskId[]>;
  /** The projects. `press` marks a Try again / Reload a person pressed for. */
  projects(daemon: DaemonConnection, press?: ReadPress): Promise<readonly BoardProject[]>;
  /** The projects' names this device kept, with no request; none when it kept none. */
  peekProjectNames(daemon: DaemonConnection): Promise<KeptProjectNames>;
  /** The daemon's own version, or `null` when it cannot be read. */
  version(daemon: DaemonConnection): Promise<string | null>;
  act(
    daemon: DaemonConnection,
    id: TaskId,
    request: TaskActionRequestInput,
  ): Promise<BoardResult<TaskResponse, BoardWriteError>>;
  /** Who has the task now, or what a start on it would meet. THROWS when the daemon does not say. */
  startState(daemon: DaemonConnection, id: TaskId): Promise<TaskStartState>;
  /** Starts a NEW ferret on the task, as the owner. The caller's `key` names one press: the same one again is the same start. */
  start(daemon: DaemonConnection, id: TaskId, key?: string): Promise<BoardResult<TaskStartResponse, BoardWriteError>>;
  /** Where a Work task's spec yes stands NOW, as the daemon decides it; `null` when it cannot say. */
  specState(daemon: DaemonConnection, id: TaskId): Promise<WorkSpecState | null>;
  /** The owner's yes to a task's spec (`POST .../spec/approve`); the refusal comes back as a value. */
  approveSpec(
    daemon: DaemonConnection,
    id: TaskId,
    version?: number,
  ): Promise<BoardResult<WorkSpecResponse, BoardWriteError>>;
  /**
   * One version of a task's design with the list of its pages, or `null` when the task has none. `version` left out: the one that waits,
   * else the one in force, else the newest. A design that cannot be read THROWS its sentence: it is never "no design".
   */
  designOf(daemon: DaemonConnection, id: TaskId, version?: number): Promise<DesignView | null>;
  /** The design this device last read of a task, with no request; `null` when it holds none. */
  peekDesign?(daemon: DaemonConnection, id: TaskId): Promise<DesignView | null>;
  /** One page or picture of a task's design, by the checksum its version names it with. */
  designPart(daemon: DaemonConnection, id: TaskId, sha: string): Promise<DesignPart>;
  /** The owner's yes to the version of a design they read (`POST .../design/approve`); the refusal comes back as a value. */
  approveDesign(
    daemon: DaemonConnection,
    id: TaskId,
    version: number,
  ): Promise<BoardResult<DesignWriteAnswer, BoardWriteError>>;
  /** The comments on a task's design; `null` where the machine keeps none (a Ferretry from before comments). */
  designComments(daemon: DaemonConnection, id: TaskId): Promise<readonly DesignComment[] | null>;
  /** One thing the owner does with a comment ({@link CommentAct}); the refusal comes back as a value. */
  commentDesign(
    daemon: DaemonConnection,
    id: TaskId,
    act: CommentAct,
  ): Promise<BoardResult<CommentDone, BoardWriteError>>;
  /** Says that the reader had the end of this text of this page on the screen. */
  readDesignPage(daemon: DaemonConnection, id: TaskId, page: string, sha: string): Promise<void>;
  /** Opens a task the owner writes, on the machine that will hold it. */
  create(
    daemon: DaemonConnection,
    request: TaskCreateRequestInput,
  ): Promise<BoardResult<TaskResponse, BoardWriteError>>;
}

/** What the owner does with the comments of a design. */
export type CommentAct =
  | { readonly kind: 'say'; readonly comment: DesignCommentRequest }
  /**
   * Writes back, or says it anew while it is not sent. `unsent` is what waits unsent AS THIS WINDOW SHOWED IT, `null` when it showed none: where
   * something else waits by now, nothing is changed and the answer says so (`refused`).
   */
  | { readonly kind: 'write'; readonly number: number; readonly words: string; readonly unsent: DesignUnsent | null }
  /** Takes away what is not sent yet, when it still is what this window showed. */
  | { readonly kind: 'drop'; readonly number: number; readonly unsent: DesignUnsent }
  | { readonly kind: 'settle'; readonly number: number }
  /** Everything that waits, as one message. */
  | { readonly kind: 'send' };
export type CommentDone =
  | ({ readonly kind: 'comment' } & DesignCommentWritten)
  | ({ readonly kind: 'sent' } & DesignCommentsSent);

const commentCall = (
  act: CommentAct,
): { readonly route: string; readonly params: Readonly<Record<string, string>>; readonly body: object } => {
  switch (act.kind) {
    case 'say':
      return { route: 'POST /v1/board/tasks/:taskId/design/comments', params: {}, body: act.comment };
    case 'send':
      return { route: 'POST /v1/board/tasks/:taskId/design/comments/send', params: {}, body: {} };
    case 'write':
      return {
        route: 'POST /v1/board/tasks/:taskId/design/comments/:number/write',
        params: { number: String(act.number) },
        body: { words: act.words, unsent: act.unsent },
      };
    case 'drop':
      return {
        route: 'POST /v1/board/tasks/:taskId/design/comments/:number/drop',
        params: { number: String(act.number) },
        body: { unsent: act.unsent },
      };
    case 'settle':
      return {
        route: 'POST /v1/board/tasks/:taskId/design/comments/:number/settle',
        params: { number: String(act.number) },
        body: {},
      };
  }
};

/** What the generated client throws for an answer that was not a success: a status, the sentence and the code. */
const refusalOf = (reason: unknown): { readonly status: number; readonly message: string; readonly code?: string } => {
  const carried = reason as { readonly status?: unknown; readonly code?: unknown } | null;
  return {
    status: typeof carried?.status === 'number' ? carried.status : 0,
    message: reason instanceof Error ? reason.message : String(reason),
    ...(typeof carried?.code === 'string' ? { code: carried.code } : {}),
  };
};

/** A read that throws {@link BoardReadError}; a `404` answers `null` when the caller says an absent one is fine. */
const read = async <Answer>(
  client: Pick<PluginClient, 'call'>,
  route: string,
  init: Parameters<PluginClient['call']>[1],
  absent: boolean,
): Promise<Answer | null> => {
  try {
    return await client.call<Answer>(route, init);
  } catch (reason) {
    const refusal = refusalOf(reason);
    if (absent && refusal.status === 404) return null;
    throw new BoardReadError(refusal.status, refusal.message, refusal.code);
  }
};

/** The parsed answer of a read, or the sentence that this app cannot read it (a newer daemon): never a guess of what it said. */
const readable = <Answer>(
  parsed: { readonly success: true; readonly data: Answer } | { readonly success: false },
  what: string,
): Answer => {
  if (parsed.success) return parsed.data;
  throw new BoardReadError(0, `the daemon answered with ${what} this app cannot read`);
};

const writeError = (status: number, message: string, code: unknown): BoardWriteError => {
  const named = BoardErrorCodeSchema.safeParse(code);
  return { status, message, boardCode: named.success ? named.data : null };
};

/**
 * The ids of the writes nobody answered yet, by WHAT was written: pressed again with the same words it is the same request, so the machine makes it
 * once, also when the first one was saved and only its answer was lost. Other words are another request, and so are the same words LATER: once another
 * write on that task was made the task may have moved on (renamed to B, back to A, and to B again is a third change), and at the latest after
 * {@link UNANSWERED_MS}. The old id would then be told "saved" from the machine's log, and nothing would change.
 */
const unanswered = new WeakMap<
  object,
  Map<string, { readonly id: string; readonly task: string; readonly at: number }>
>();
/** Longer than any wait of one press, and as short as a person needs to press again. */
export const UNANSWERED_MS = 120_000;
const idsOf = (client: object) => {
  const held = unanswered.get(client) ?? new Map<string, { id: string; task: string; at: number }>();
  unanswered.set(client, held);
  for (const [what, { at }] of held) if (Math.abs(Date.now() - at) >= UNANSWERED_MS) held.delete(what);
  return held;
};
/** The machine said what became of it: done, or refused (then nothing changed). A failure of its own, or none at all, leaves that open. */
const answered = (status: number): boolean => status >= 400 && status < 500;

/** One write: sent with the caller's own action key, else with the id of what it writes; its refusal returned as a value. */
const write = async <Answer, Error>(
  client: Pick<PluginClient, 'call'>,
  route: string,
  init: Parameters<PluginClient['call']>[1],
  parse: (answer: unknown) => Answer | undefined,
  failed: (status: number, message: string, code: unknown) => Error,
  unreadable: string,
): Promise<BoardResult<Answer, Error>> => {
  const ids = idsOf(client);
  const what = JSON.stringify([route, init?.params, init?.body]);
  const own = init?.headers?.[REQUEST_ID_HEADER];
  const task = init?.params?.taskId ?? '';
  const before = ids.get(what);
  const id = own ?? before?.id ?? crypto.randomUUID();
  if (own === undefined && before === undefined) ids.set(what, { id, task, at: Date.now() });
  let answer: unknown;
  try {
    answer = await client.call(route, { ...init, headers: { [REQUEST_ID_HEADER]: id } });
  } catch (reason) {
    const refusal = refusalOf(reason);
    // Refused, so nothing moved: only its own id ends.
    if (answered(refusal.status)) ids.delete(what);
    return boardErr(failed(refusal.status, refusal.message, refusal.code));
  }
  ids.delete(what);
  for (const [each, held] of ids) if (task !== '' && held.task === task) ids.delete(each);
  const parsed = parse(answer);
  return parsed === undefined ? boardErr(failed(0, unreadable, undefined)) : boardOk(parsed);
};

const queryRecord = (params: URLSearchParams): Readonly<Record<string, string>> => Object.fromEntries(params);

/** The port over the generated client. The machine argument is the identity of the slice; the client is the wire. */
/** The slice of the client the board reads through: a call, and the held reads' tag and store. */
export type BoardClient = Pick<PluginClient, 'call'> &
  Partial<Pick<PluginClient, 'conditional' | 'heldStore' | 'keeps'>>;

/**
 * A held read: the daemon's answer, a `304` served from what the device holds, refusals as {@link BoardReadError}. A
 * person's press (`quiet: false`, Try again) is read live instead: the press asks for the passkey itself, and a held
 * read has no way to say so.
 */
const held = async <Answer>(
  client: BoardClient,
  route: string,
  query: Record<string, string>,
  press: ReadPress = {},
): Promise<Answer> => {
  if (press.quiet === false) return (await read<Answer>(client, route, { query, ...press }, false)) as Answer;
  try {
    return (await heldRead(client as HeldReadClient, route, { query })).body as Answer;
  } catch (reason) {
    const refusal = refusalOf(reason);
    throw new BoardReadError(refusal.status, refusal.message, refusal.code);
  }
};

const PROJECTS = 'GET /v1/board/projects';

/** What the device keeps of the project list: the names, in their order. Never the folder or the merge order. */
const KeptProjectNamesSchema = z.strictObject({
  projects: z.array(z.strictObject({ id: BoardProjectIdSchema, name: z.string().min(1) })),
});
export type KeptProjectNames = z.infer<typeof KeptProjectNamesSchema>['projects'];

/** Keeps the names under a tag no daemon names: this is the app's own cut of the answer, never sent as a validator. */
const keepNames = async (client: BoardClient, projects: KeptProjectNames): Promise<void> =>
  await holdRead(
    client as HeldReadClient,
    PROJECTS,
    {},
    { etag: '"names"', body: { projects: projects.map(({ id, name }) => ({ id, name })) } },
  );

const FIND = 'GET /v1/board/find';
const COUNTS = 'GET /v1/board/counts';

const designFrom = async (from: BoardClient, id: TaskId, version?: number): Promise<DesignView | null> => {
  const answer = await read<unknown>(
    from,
    'GET /v1/board/tasks/:taskId/design',
    { params: { taskId: id }, ...(version === undefined ? {} : { query: { version: String(version) } }) },
    // A daemon from before designs has no such route: its tasks have none.
    true,
  );
  if (answer === null) return null;
  return readable(DesignStateAnswerSchema.safeParse(answer), 'a design').design;
};

export const clientBoardPort = (client: BoardClient): BoardPort => ({
  find: async (_daemon, query, unit, cursor, press) =>
    readable(
      FindPageSchema.safeParse(await held<unknown>(client, FIND, queryRecord(findParams(query, unit, cursor)), press)),
      'a page of tasks',
    ),
  peekFind: async (_daemon, query, unit, cursor) => {
    // The page this width asks for, else the one the other width kept: a window made wider still draws what the device holds.
    for (const limit of new Set([query.limit, DESKTOP_PAGE, PHONE_PAGE])) {
      const kept = await peekHeld(client as HeldReadClient, FIND, {
        query: queryRecord(findParams({ ...query, limit }, unit, cursor)),
      });
      const parsed = FindPageSchema.safeParse(kept?.body);
      if (kept !== undefined && parsed.success) return { body: parsed.data, savedAt: kept.savedAt };
    }
    return undefined;
  },
  changes: async (_daemon, query, since) =>
    readable(
      FindDeltaSchema.safeParse(
        await read<unknown>(client, FIND, { query: queryRecord(changesParams(query, since)) }, false),
      ),
      'changed tasks',
    ),
  counts: async (_daemon, query, press) =>
    readable(
      BoardCountsResponseSchema.safeParse(await held<unknown>(client, COUNTS, queryRecord(countsParams(query)), press)),
      'counts',
    ),
  peekCounts: async (_daemon, query) => {
    const kept = await peekHeld(client as HeldReadClient, COUNTS, { query: queryRecord(countsParams(query)) });
    const parsed = BoardCountsResponseSchema.safeParse(kept?.body);
    return kept !== undefined && parsed.success ? { body: parsed.data, savedAt: kept.savedAt } : undefined;
  },
  history: async (_daemon, id, before) =>
    readable(
      HistoryPageSchema.safeParse(
        await read<unknown>(
          client,
          'GET /v1/board/tasks/:taskId/history',
          { params: { taskId: id }, ...(before === undefined ? {} : { query: { before: String(before) } }) },
          false,
        ),
      ),
      'a history',
    ),
  card: async (_daemon, id) => {
    const answer = await read<unknown>(client, 'GET /v1/board/tasks/:taskId', { params: { taskId: id } }, true);
    return answer === null ? null : readable(safeReadTask(answer), 'a task');
  },
  ids: async () =>
    readable(
      BoardIdsResponseSchema.safeParse(await read<unknown>(client, 'GET /v1/board/ids', {}, false)),
      'a list of tasks',
    ).ids,
  projects: async (_daemon, press = {}) => {
    try {
      const { projects } = readable(
        BoardProjectsResponseSchema.safeParse(await read<unknown>(client, PROJECTS, press, false)),
        'projects',
      );
      await keepNames(client, projects);
      return projects;
    } catch (failure) {
      // A device that may no longer read the projects must not keep drawing their names.
      if (isGrantRefusal(failure)) await keepNames(client, []);
      throw failure;
    }
  },
  peekProjectNames: async () => {
    const parsed = KeptProjectNamesSchema.safeParse((await peekHeld(client as HeldReadClient, PROJECTS))?.body);
    return parsed.success ? parsed.data.projects : [];
  },
  agenda: async (_daemon, ferret) => {
    try {
      const answer = await client.call<unknown>('GET /v1/ferrets/:ferretId/agenda', { params: { ferretId: ferret } });
      const parsed = AgendaListReadSchema.safeParse(answer);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  },
  version: async () => {
    try {
      const health = await client.call<{ readonly version?: unknown }>('GET /v1/health');
      return typeof health.version === 'string' ? health.version : null;
    } catch {
      return null;
    }
  },
  act: async (_daemon, id, request) => {
    const checked = CardActionRequestSchema.safeParse(request);
    if (!checked.success) return boardErr(writeError(0, checked.error.message, 'invalid'));
    return await write(
      client,
      'POST /v1/board/tasks/:taskId',
      { params: { taskId: id }, body: checked.data },
      answer => {
        const parsed = safeReadTask(answer);
        return parsed.success ? parsed.data : undefined;
      },
      writeError,
      'the daemon answered with a task this app cannot read',
    );
  },
  startState: async (_daemon, id) =>
    readable(
      TaskStartStateSchema.safeParse(
        await read<unknown>(client, 'GET /v1/board/tasks/:taskId/start', { params: { taskId: id } }, false),
      ),
      'who has this task in a shape',
    ),
  start: async (_daemon, id, key = crypto.randomUUID()) =>
    await write(
      client,
      'POST /v1/board/tasks/:taskId/start',
      { params: { taskId: id }, headers: { [REQUEST_ID_HEADER]: key } },
      answer => {
        const parsed = safeReadTaskStart(answer);
        return parsed.success ? parsed.data : undefined;
      },
      writeError,
      'the daemon answered with a start this app cannot read',
    ),
  specState: async (_daemon, id) => {
    try {
      const parsed = WorkSpecStateSchema.safeParse(
        await client.call<unknown>('GET /v1/board/tasks/:taskId/spec', { params: { taskId: id } }),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  },
  approveSpec: async (_daemon, id, version) => await approveSpec(client, id, version),
  designOf: async (_daemon, id, version) => await designFrom(andKeep(client), id, version),
  peekDesign: async (_daemon, id) => {
    const kept = fromKept(client);
    return kept === undefined ? null : await designFrom(kept, id).catch(() => null);
  },
  // The checksum names the text: what this device keeps under it is that page, and the machine is not asked for it again.
  designPart: async (_daemon, id, sha) =>
    await keptFirst(
      client,
      async from =>
        readable(
          DesignPartSchema.safeParse(
            await read<unknown>(
              from,
              'GET /v1/board/tasks/:taskId/design/parts/:sha',
              { params: { taskId: id, sha } },
              false,
            ),
          ),
          'a page',
        ),
      undefined,
      { ahead: true },
    ),
  approveDesign: async (_daemon, id, version) =>
    await write(
      client,
      'POST /v1/board/tasks/:taskId/design/approve',
      { params: { taskId: id }, body: { version } },
      answer => {
        const parsed = DesignWriteAnswerSchema.safeParse(answer);
        return parsed.success ? parsed.data : undefined;
      },
      writeError,
      'the daemon answered with a design this app cannot read',
    ),
  designComments: async (_daemon, id) => {
    const answer = await read<unknown>(
      client,
      'GET /v1/board/tasks/:taskId/design/comments',
      { params: { taskId: id } },
      true,
    );
    return answer === null ? null : readable(DesignCommentsAnswerSchema.safeParse(answer), 'comments').comments;
  },
  commentDesign: async (_daemon, id, act) => {
    const { route, params, body } = commentCall(act);
    return await write(
      client,
      route,
      { params: { taskId: id, ...params }, body },
      answer => {
        if (act.kind === 'send') {
          const sent = DesignCommentsSentSchema.safeParse(answer);
          return sent.success ? { kind: 'sent' as const, ...sent.data } : undefined;
        }
        const one = DesignCommentAnswerSchema.safeParse(answer);
        return one.success ? { kind: 'comment' as const, ...one.data } : undefined;
      },
      writeError,
      'the daemon answered with a comment this app cannot read',
    );
  },
  readDesignPage: async (_daemon, id, page, sha) => {
    await client.call('POST /v1/board/tasks/:taskId/design/read', { params: { taskId: id }, body: { page, sha } });
  },
  create: async (_daemon, request) => {
    const checked = CardCreateRequestSchema.safeParse(request);
    if (!checked.success) return boardErr(writeError(0, checked.error.message, 'invalid'));
    return await write(
      client,
      'POST /v1/board/tasks',
      { body: checked.data },
      answer => {
        const parsed = safeReadTask(answer);
        return parsed.success ? parsed.data : undefined;
      },
      writeError,
      'the daemon answered with a task this app cannot read',
    );
  },
});

/**
 * The owner's yes to a spec, as ONE call: `POST /v1/board/tasks/:taskId/spec/approve`. The agenda ask of a spec says the same
 * yes through its answer; this is the call a button on the topic page's Decisions row makes in place (E16's button is one line
 * over it). The refusal comes back as a value, so the button shows its sentence — {@link specApprovalRefusal} — and stays.
 */
export const approveSpec = async (
  client: BoardClient,
  id: TaskId,
  version?: number,
  key?: string,
): Promise<BoardResult<WorkSpecResponse, BoardWriteError>> =>
  await write(
    client,
    'POST /v1/board/tasks/:taskId/spec/approve',
    {
      params: { taskId: id },
      body: version === undefined ? {} : { version },
      ...(key === undefined ? {} : { headers: { [REQUEST_ID_HEADER]: key } }),
    },
    answer => {
      try {
        return readWorkSpec(answer);
      } catch {
        return undefined;
      }
    },
    writeError,
    'the daemon answered with a spec answer this app cannot read',
  );

/** What a button says when the yes was refused: the daemon's own sentence for a refusal it named, a plain one for the rest. */
export const specApprovalRefusal = (error: BoardWriteError): string => {
  if (error.message === BOARD_UNSURE_MESSAGE) return error.message;
  if (error.status === 0) return `Could not reach the daemon: ${error.message}`;
  if (error.status === 403) return `Only the owner can say yes here: ${error.message}`;
  if (error.status === 409 || error.status === 400 || error.status === 422) return error.message;
  return `The yes was not saved: ${error.message}`;
};
