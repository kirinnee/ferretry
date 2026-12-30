/** The topics of a machine or of one ferret (`GET /v1/topics`), newest started first, parsed at the boundary and walked to the end of what one page shows. */
import { AskIdSchema, type TidyLineView, TidyLinesSchema } from '@ferretry/core-asks/contract/v2';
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
  /** The ferret that leads it, and the caller that raised it. */
  from: z.string().optional(),
  raiser: z.string().optional(),
});
const TopicListSchema = z.object({ rows: z.array(TopicRowSchema), next: z.string().nullish() });
export type TopicRow = z.infer<typeof TopicRowSchema>;

export interface TopicList {
  readonly rows: readonly TopicRow[];
  /** More topics are open than were read. */
  readonly cut: boolean;
}

const readRows = async (
  client: TopicCall,
  wanted: Readonly<Record<string, string>> = {},
  pages = MAX_PAGES,
): Promise<TopicList> => {
  // By id: a topic that moved while the pages were read may show on two of them.
  const rows = new Map<string, TopicRow>();
  let cursor: string | undefined;
  for (let page = 0; page < pages; page += 1) {
    const query = { ...wanted, limit: '100', ...(cursor === undefined ? {} : { cursor }) };
    const read = TopicListSchema.parse(await client.call(TOPIC_LIST, { query }));
    for (const row of read.rows) rows.set(row.id, row);
    if (typeof read.next !== 'string') return { rows: [...rows.values()], cut: false };
    cursor = read.next;
  }
  return { rows: [...rows.values()], cut: true };
};

/** Every open topic of the machine. */
export const readTopics = (client: TopicCall): Promise<TopicList> => readRows(client);

/** Whose a topic is: the ferret that leads or raised it, the rule Asks tells a ferret its own topics by. */
const ofFerret = (list: TopicList, ferret: string): TopicList => ({
  ...list,
  rows: list.rows.filter(row => row.from === ferret || row.raiser === ferret),
});

/** The open topics of one ferret. */
export const readTopicsOf = async (client: TopicCall, ferret: string): Promise<TopicList> =>
  ofFerret(await readRows(client), ferret);

/** The topics of one ferret that were archived. */
export const readEarlierTopicsOf = async (client: TopicCall, ferret: string): Promise<TopicList> =>
  ofFerret(await readRows(client, { state: 'archived' }), ferret);

/** Every closed topic of the machine (archived: closed by the owner, by its ferret, or by itself after a time), newest first. */
export const readClosedTopics = (client: TopicCall): Promise<TopicList> => readRows(client, { state: 'archived' });

/** The number on the foot while it is shut: ONE read of one page (a hundred), "100+" when more are closed. The whole list is read when the foot is opened. */
export const readClosedCount = (client: TopicCall): Promise<TopicList> => readRows(client, { state: 'archived' }, 1);

const TIDY_LINES = 'GET /v1/tidy';

/** The one line of what a ferret did to this topic by itself (closed, deleted, joined into another), while its Undo stands; none otherwise. A failed read is none. */
export const readTidyLineOf = async (client: TopicCall, id: string): Promise<TidyLineView | undefined> => {
  try {
    const { lines } = TidyLinesSchema.parse(await client.call(TIDY_LINES, { query: { ask: id } }));
    return lines.find(line => line.ask === id && line.what === 'topic' && line.live);
  } catch {
    return undefined;
  }
};

/**
 * What ferrets tidied up by themselves in the last 30 days (`GET /v1/tidy`): the lines the closed foot reads beside the closed topics
 * ("Zeus closed it: all done") with their Undo, and the topics a ferret deleted. A read that fails is no line: the list stands without it.
 */
export const readTidyLines = async (client: TopicCall): Promise<readonly TidyLineView[]> => {
  try {
    return TidyLinesSchema.parse(await client.call(TIDY_LINES, { query: { limit: '100' } })).lines.filter(
      line => line.what === 'topic' && line.live,
    );
  } catch {
    return [];
  }
};
