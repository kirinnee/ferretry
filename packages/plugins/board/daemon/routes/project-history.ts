import type { RouteHandler } from '@ferretry/kernel/contract';
import { type ProjectHistoryPage, type ProjectHistoryQuery, ProjectHistoryQuerySchema } from '../../contract/index.ts';
import { queryOf, refused } from './find.ts';
import { answer } from './http.ts';

/** The project-wide history: what the agenda's Log and a topic's Log tab read. */
export interface ProjectHistorySubsystem {
  page(query: ProjectHistoryQuery): Promise<ProjectHistoryPage>;
}

const FIELDS = ['project', 'topic', 'before', 'limit'] as const;

/**
 * `GET /v1/board/history`: a page of the history of every public task of a project (or of one topic), never held (its tail
 * moves with every write). A query that is not usable is a 400 that says which field.
 */
export function projectHistoryRoutes(history: ProjectHistorySubsystem): {
  readonly 'GET /v1/board/history': RouteHandler;
} {
  return {
    'GET /v1/board/history': async call => {
      const parsed = ProjectHistoryQuerySchema.safeParse(queryOf(call, FIELDS));
      if (!parsed.success) return refused('history query', parsed.error);
      const query = parsed.data;
      return await answer(async () => await history.page(query));
    },
  };
}
