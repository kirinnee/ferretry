/**
 * THE PROJECT-WIDE HISTORY, through the one generated client (`GET /v1/board/history`): what happened to tasks across a
 * project or a topic, newest first, a page at a time. The answer is parsed with the board's own schema (parse, don't
 * validate): a daemon that answers otherwise is an error, never a half-read page. Not held on the device (its tail moves
 * with every write). A refusal throws {@link BoardReadError}, as every board read does.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type ProjectHistoryPage,
  ProjectHistoryPageSchema,
  type ProjectHistoryQueryInput,
} from '../../contract/index.ts';
import { read } from './board-client.ts';

/** One page of the history: the first page, or the one after the `next` cursor a page named (`before`). */
export const fetchProjectHistory = async (
  client: Pick<PluginClient, 'call'>,
  query: ProjectHistoryQueryInput,
): Promise<ProjectHistoryPage> => {
  const fields = Object.fromEntries(
    Object.entries(query)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => [name, String(value)]),
  );
  return ProjectHistoryPageSchema.parse(await read<unknown>(client, 'GET /v1/board/history', { query: fields }, false));
};
