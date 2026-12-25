/** The open topics of a machine (`GET /v1/topics`), newest started first, parsed at the boundary and walked to the end of what one page shows. */
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import type { TopicCall } from '../../contract/index.ts';

const TOPIC_LIST = 'GET /v1/topics';
/** The most pages one draw reads: past it the list says that it is cut. */
const MAX_PAGES = 10;

const TopicRowSchema = z.object({
  id: AskIdSchema,
  title: z.string(),
  summary: z.string().optional(),
  at: z.string(),
});
const TopicListSchema = z.object({ rows: z.array(TopicRowSchema), next: z.string().nullish() });
type TopicRow = z.infer<typeof TopicRowSchema>;

export interface TopicList {
  readonly rows: readonly TopicRow[];
  /** More topics are open than were read. */
  readonly cut: boolean;
}

export const readTopics = async (client: TopicCall): Promise<TopicList> => {
  // By id: a topic that moved while the pages were read may show on two of them.
  const rows = new Map<string, TopicRow>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query: Record<string, string> = cursor === undefined ? { limit: '100' } : { limit: '100', cursor };
    const read = TopicListSchema.parse(await client.call(TOPIC_LIST, { query }));
    for (const row of read.rows) rows.set(row.id, row);
    if (typeof read.next !== 'string') return { rows: [...rows.values()], cut: false };
    cursor = read.next;
  }
  return { rows: [...rows.values()], cut: true };
};
