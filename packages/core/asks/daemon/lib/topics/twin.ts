/**
 * THE SAME QUESTION TWICE. A ferret that asks what it has open already, word for word, asked it once: the new one is made and joined into the first in the
 * same call ({@link joinItems}: its words stand whole on a tab there, and Undo is there), and the answer says so. Only its own, and only onto an older one,
 * so two equal ones written at the same moment never go into each other.
 */
import { type AskId, askReference, etagOf } from '../../../contract/v2/index.ts';
import { type NearNew, openTwin } from '../near.ts';
import type { TopicsContext } from './context.ts';
import { joinItems } from './joining-items.ts';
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

export async function ontoItsTwin(
  ctx: TopicsContext,
  by: string,
  made: Made,
  asked: NearNew,
): Promise<OntoTwin | undefined> {
  const older = (await nearOpen(ctx, by)).filter(item => numberOf(item.id as AskId) < numberOf(made.id));
  const twin = openTwin(asked, older);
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
    hint: `${askReference(joined.into)} asks this already, word for word, so nothing new stands before the owner: your new words are on a tab there. Look whether its answers still fit: fy agenda show ${joined.into}`,
  };
}
