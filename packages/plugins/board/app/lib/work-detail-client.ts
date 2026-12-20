/**
 * THE THREE READS A WORK TASK'S DETAIL MAKES BESIDE THE TASK ITSELF: `GET /v1/rounds/:task` (the latest round), `GET /v1/rounds/:task/run`
 * (where the run stands) and `GET /v1/watches/:task` (the watch). Each answer is parsed with the loops' own schema (parse, don't
 * validate) and a read the daemon cannot answer (no such round, no loops plugin, a refusal) is `null`: the section then says it has
 * nothing, and the rest of the detail is untouched. Reads only: nothing here writes.
 */

import {
  type RoundRunRow,
  RoundRunRowSchema,
  type RoundsAnswer,
  RoundsAnswerSchema,
  type WatchRow,
  WatchRowSchema,
} from '@ferretry/plugin-loops/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { TaskId } from '../../contract/index.ts';

/** What the detail reads of a task's loops: any part may be `null` when the daemon has none of it. */
export interface WorkLoopsRead {
  readonly rounds: RoundsAnswer | null;
  readonly run: RoundRunRow | null;
  readonly watch: WatchRow | null;
}

export const NO_LOOPS: WorkLoopsRead = { rounds: null, run: null, watch: null };

const readOne = async <Answer>(
  client: Pick<PluginClient, 'call'>,
  route: string,
  id: TaskId,
  parse: (answer: unknown) => Answer | null,
): Promise<Answer | null> => {
  try {
    return parse(await client.call<unknown>(route, { params: { task: id } }));
  } catch {
    return null;
  }
};

const parsedOr =
  <Answer>(schema: { safeParse: (value: unknown) => { success: true; data: Answer } | { success: false } }) =>
  (answer: unknown): Answer | null => {
    const parsed = schema.safeParse(answer);
    return parsed.success ? parsed.data : null;
  };

/** The port over the generated client. The three reads go out together; none can fail the others. */
export const clientWorkLoops =
  (client: Pick<PluginClient, 'call'>): ((id: TaskId) => Promise<WorkLoopsRead>) =>
  async id => {
    const [rounds, run, watch] = await Promise.all([
      readOne(client, 'GET /v1/rounds/:task', id, parsedOr(RoundsAnswerSchema)),
      readOne(client, 'GET /v1/rounds/:task/run', id, parsedOr(RoundRunRowSchema)),
      readOne(client, 'GET /v1/watches/:task', id, parsedOr(WatchRowSchema)),
    ]);
    return { rounds, run, watch };
  };
