/**
 * THE SAME QUESTION TWICE. A ferret that asks what it has open already, word for word, asked it once: the new one is made and joined into the first in the
 * same call ({@link joinItems}: its words stand whole on a tab there, and Undo is there), and the answer says so. Only its own, and only onto an older one,
 * so two equal ones written at the same moment never go into each other.
 *
 * ONE YES MUST NEVER STAND FOR TWO THINGS: the same is all a person reads and can press ({@link shownOf}), on the same topic. What differs in one word, one
 * answer, one tab or one link is another question: it is made, and the ferret is told of the one it looks like.
 */
import { type AskId, askReference, etagOf } from '../../../contract/v2/index.ts';
import { type NearNew, openTwin } from '../near.ts';
import type { TopicsContext } from './context.ts';
import { JOINED_TAB } from './joined-words.ts';
import { joinItems, type Side, sideOf } from './joining-items.ts';
import { topicOf } from './no-topic.ts';
import { numberOf } from './service-parts.ts';
import { nearOpen } from './topic-writes.ts';
import { type Made, objectOf } from './write-parts.ts';

/** What a create answers when its question went onto the one that was open. */
export interface OntoTwin extends Made {
  /** Nothing new was made: the caller says so. */
  readonly existing: true;
  /** The topic that one is on; its own id when it is on none. */
  readonly topic: AskId;
  readonly hint: string;
}

const oneSpace = (words: string): string => words.trim().replaceAll(/\s+/gu, ' ');

/**
 * All of an item that a person reads or can press, as one text to compare: title, boxes, the first text, tabs, steps, sections, fields, the answers with their
 * details, what follows, its links and its topic. Left out: the ferret's pick and its reason (the question stays the same), and a tab an earlier join put there.
 */
const shownOf = ({ row, stored, object }: Side): string => {
  const { page } = stored;
  const last = stored.rounds.at(-1);
  const action = last?.action;
  return JSON.stringify([
    oneSpace(row.title),
    oneSpace(row.why),
    stored.whereWeAre.trim(),
    page === undefined
      ? (row.context ?? '').trim()
      : [page.type, page.overview, page.tabs.filter(tab => !JOINED_TAB.test(tab.id)), page.steps, page.sections],
    action?.type === 'choice' ? action.options : action,
    last?.after,
    stored.links,
    object.topic_id === row.id ? null : object.topic_id,
  ]);
};

export async function ontoItsTwin(
  ctx: TopicsContext,
  by: string,
  made: Made,
  asked: NearNew,
): Promise<OntoTwin | undefined> {
  const older = (await nearOpen(ctx, by)).filter(item => numberOf(item.id as AskId) < numberOf(made.id));
  let twin: (typeof older)[number] | undefined;
  let mine: string | undefined;
  for (const item of older) {
    if (openTwin(asked, [item]) === undefined) continue;
    mine ??= shownOf(await sideOf(ctx, numberOf(made.id)));
    if (shownOf(await sideOf(ctx, numberOf(item.id as AskId))) !== mine) continue;
    twin = item;
    break;
  }
  if (twin === undefined) return undefined;
  const joined = await joinItems(ctx, by, twin.id as AskId, {
    from: [made.id],
    same: true,
    why: 'the same question, word for word',
  });
  const row = await ctx.deps.store.ask(numberOf(joined.into));
  return {
    id: joined.into,
    existing: true,
    etag: etagOf(joined.into, row?.version ?? 1),
    topic: topicOf(await objectOf(ctx, numberOf(joined.into))) ?? joined.into,
    hint: `${askReference(joined.into)} asks this already, word for word, so nothing new stands before the owner: this one is a tab there. Another question after all? fy agenda merge --undo ${made.id}`,
  };
}
