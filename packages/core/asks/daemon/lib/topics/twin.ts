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
 * details, what follows, its links and its topic. Left out: the ferret's pick and its reason (the question stays the same; {@link pickOf}), and a tab an earlier
 * join put there. Nothing for a Request: it has an end, says what happens without an answer, and its yes carries something out, so each is its own question.
 */
const shownOf = ({ row, stored, object }: Side): string | undefined => {
  if (object.request_json !== null) return undefined;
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

/** The pick a person reads over the answers, and its reason. */
const pickOf = ({ stored }: Side): { readonly label?: string | undefined; readonly words: string } => {
  const action = stored.rounds.at(-1)?.action;
  if (action?.type !== 'choice') return { words: '' };
  const label = action.options.find(option => option.id === action.recommended)?.label;
  return { label, words: JSON.stringify([label, action.why]) };
};

export async function ontoItsTwin(
  ctx: TopicsContext,
  by: string,
  made: Made,
  asked: NearNew,
): Promise<OntoTwin | undefined> {
  const older = (await nearOpen(ctx, by)).filter(item => numberOf(item.id as AskId) < numberOf(made.id));
  let twin: { readonly id: string; readonly side: Side } | undefined;
  let mine: Side | undefined;
  for (const item of older) {
    if (openTwin(asked, [item]) === undefined) continue;
    mine ??= await sideOf(ctx, numberOf(made.id));
    const shown = shownOf(mine);
    if (shown === undefined) return undefined;
    const side = await sideOf(ctx, numberOf(item.id as AskId));
    if (shownOf(side) !== shown) continue;
    twin = { id: item.id, side };
    break;
  }
  if (twin === undefined || mine === undefined) return undefined;
  const joined = await joinItems(ctx, by, twin.id as AskId, {
    from: [made.id],
    same: true,
    why: 'the same question, word for word',
  });
  const row = await ctx.deps.store.ask(numberOf(joined.into));
  // The person reads the pick of the first: a ferret that gave it up is told so, and how to change it.
  const [picked, then] = [pickOf(mine), pickOf(twin.side)];
  const pick =
    picked.words === then.words
      ? ''
      : ` There the owner still reads ${then.label === undefined ? 'no pick of yours' : `your pick «${then.label}» and its reason`}, not the new one: fy agenda show ${joined.into} --yaml > f; change recommended and why; fy agenda put ${joined.into} --file f.`;
  return {
    id: joined.into,
    existing: true,
    etag: etagOf(joined.into, row?.version ?? 1),
    topic: topicOf(await objectOf(ctx, numberOf(joined.into))) ?? joined.into,
    hint: `${askReference(joined.into)} asks this already, word for word, so nothing new stands before the owner: this one is a tab there.${pick} Another question after all? fy agenda merge --undo ${made.id}`,
  };
}
