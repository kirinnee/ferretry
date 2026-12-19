import { ApiError, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import {
  MAX_TOPIC_TASKS,
  parseTaskRef,
  type TaskId,
  type TaskResponse,
  type TopicTasksResponse,
} from '../../contract/index.ts';
import { BoardError } from '../lib/board/index.ts';
import { pathParameter } from './http.ts';

/** What the topic route needs of the board: the ids on a topic and one task's view. */
export interface TopicTasksSubsystem {
  ids(ask: string, limit: number): Promise<readonly string[]>;
  card(id: TaskId): Promise<TaskResponse>;
}

/**
 * `GET /v1/board/topics/:ask`: the tasks a topic holds, each as the board's own view. A task that is gone between the id list and its
 * read (a refusal of `not-found`) is left out; any other failure is the read's failure.
 */
export function topicTasksRoutes(board: TopicTasksSubsystem): { readonly 'GET /v1/board/topics/:ask': RouteHandler } {
  return {
    'GET /v1/board/topics/:ask': async call => {
      const ask = AskIdSchema.safeParse(pathParameter(call, 'ask', 'topic'));
      if (!ask.success) throw new ApiError(400, 'the topic in the path is not an ask id', 'invalid');
      let listed: readonly string[];
      try {
        listed = await board.ids(ask.data, MAX_TOPIC_TASKS + 1);
      } catch {
        throw new ApiError(503, 'the board could not list the tasks on this topic', 'unavailable');
      }
      const tasks: TopicTasksResponse['tasks'][number][] = [];
      for (const raw of listed.slice(0, MAX_TOPIC_TASKS)) {
        const parsed = parseTaskRef(raw);
        if (!parsed.ok) continue;
        try {
          tasks.push((await board.card(parsed.value.id)).card);
        } catch (error) {
          if (!(error instanceof BoardError && error.code === 'not-found')) throw error;
        }
      }
      return jsonResponse({ ask: ask.data, tasks, more: listed.length > MAX_TOPIC_TASKS } satisfies TopicTasksResponse);
    },
  };
}
