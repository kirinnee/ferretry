/**
 * The board's routes as the plugin client speaks them: the only place the CLI half knows a route key. Everything
 * above depends on {@link BoardGateway} / {@link ProjectGateway}. The client attaches the caller's own credential, so
 * the acting ferret is never a parameter. Every answer is parsed with its contract schema before anything above reads
 * it (today's gateways did the same), so a daemon that answers otherwise is an error, never a half-read value.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type BoardProjectId,
  BoardProjectsResponseSchema,
  type BoardQueryInput,
  type BoardSkipRequest,
  BoardSkipResponseSchema,
  BoardSwitchSchema,
  type TaskActionRequestInput,
  type TaskCreateRequestInput,
  readBoard,
  readTask,
  readMergeGate,
  readTaskMerge,
  type TaskMergeRequest,
  type TaskMergeUndoRequest,
} from '../../contract/index.ts';
import type { BoardGateway, FerretDirectoryEntry, ProjectGateway } from './ports.ts';
import type { RelatedResponse } from './related.ts';

const QUERY_FIELDS = [
  'project',
  'ferret',
  'kind',
  'prState',
  'activity',
  'state',
  'query',
  'visibility',
  'cursor',
  'limit',
] as const;

const queryOf = (query: BoardQueryInput): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const field of QUERY_FIELDS) {
    const value = query[field];
    if (value !== undefined) out[field] = String(value);
  }
  return out;
};

/** What `GET /v1/ferrets` answers, read for names only: a list of ferret records, bare or under `ferrets`. */
const directoryOf = (answer: unknown): readonly FerretDirectoryEntry[] => {
  const rows = Array.isArray(answer)
    ? answer
    : typeof answer === 'object' && answer !== null && Array.isArray((answer as { ferrets?: unknown }).ferrets)
      ? ((answer as { ferrets: unknown[] }).ferrets as unknown[])
      : [];
  return rows.flatMap(row => {
    if (typeof row !== 'object' || row === null) return [];
    const { id, name } = row as { id?: unknown; name?: unknown };
    return typeof id === 'string' ? [{ id, name: typeof name === 'string' ? name : undefined }] : [];
  });
};

export class ClientBoardGateway implements BoardGateway {
  constructor(private readonly client: PluginClient) {}

  async board(query: BoardQueryInput) {
    return readBoard(await this.client.call<unknown>('GET /v1/board', { query: queryOf(query) }));
  }

  async card(id: string) {
    return readTask(await this.client.call<unknown>('GET /v1/board/tasks/:taskId', { params: { taskId: id } }));
  }

  async create(request: TaskCreateRequestInput) {
    return readTask(await this.client.call<unknown>('POST /v1/board/tasks', { body: request }));
  }

  async act(id: string, request: TaskActionRequestInput) {
    return readTask(
      await this.client.call<unknown>('POST /v1/board/tasks/:taskId', {
        params: { taskId: id },
        body: request,
      }),
    );
  }

  async skip(request: BoardSkipRequest) {
    return BoardSkipResponseSchema.parse(await this.client.call<unknown>('POST /v1/board/skip', { body: request }));
  }

  async projects() {
    return BoardProjectsResponseSchema.parse(await this.client.call<unknown>('GET /v1/board/projects'));
  }

  async ferrets(): Promise<readonly FerretDirectoryEntry[]> {
    return directoryOf(await this.client.call<unknown>('GET /v1/ferrets'));
  }

  async mergeGate(pr: string) {
    return readMergeGate(await this.client.call<unknown>('GET /v1/board/merge-gate', { query: { pr } }));
  }

  async join(into: string, request: TaskMergeRequest) {
    return readTaskMerge(
      await this.client.call<unknown>('POST /v1/board/tasks/:taskId/merge', {
        params: { taskId: into },
        body: request,
      }),
    );
  }

  async undo(old: string, request: TaskMergeUndoRequest) {
    return readTaskMerge(
      await this.client.call<unknown>('POST /v1/board/tasks/:taskId/merge/undo', {
        params: { taskId: old },
        body: request,
      }),
    );
  }

  async related(request: { kind: 'card'; title: string; ask?: string }) {
    return await this.client.call<RelatedResponse>('POST /v1/search/related', { body: request });
  }
}

export class ClientProjectGateway implements ProjectGateway {
  constructor(private readonly client: PluginClient) {}

  async projects() {
    return BoardProjectsResponseSchema.parse(await this.client.call<unknown>('GET /v1/board/projects'));
  }

  async switchOf(projectId: BoardProjectId) {
    return BoardSwitchSchema.parse(
      await this.client.call<unknown>('GET /v1/board/projects/:projectId/switch', { params: { projectId } }),
    );
  }

  async setSwitch(projectId: BoardProjectId, on: boolean) {
    return BoardSwitchSchema.parse(
      await this.client.call<unknown>('PUT /v1/board/projects/:projectId/switch', {
        params: { projectId },
        body: { on },
      }),
    );
  }
}
