/**
 * THE SAME ITEM TWICE. A ferret that asks or tells what it has open already, word for word, said it once: the new one is made and joined into the first in the
 * same call ({@link joinItems}: its words stand whole on a tab there, and Undo is there), and the answer says so. Only its own, and only onto an older one,
 * so two equal ones written at the same moment never go into each other.
 *
 * ONE YES MUST NEVER STAND FOR TWO THINGS: the same is all a person reads and can press ({@link shownOf}), on the same topic. What differs in one word, one
 * answer, one tab or one link is another question: it is made, and the ferret is told of the one it looks like.
 */
import { type AgendaRound, type AnswerInput, type AskId, askReference, etagOf } from '../../../contract/v2/index.ts';
import { decidedLine } from '../finished.ts';
import { askedAlready, askedSentence, type NearNew, nearlySame, openTwin } from '../near.ts';
import type { TopicsContext } from './context.ts';
import { JOINED_TAB } from './joined-words.ts';
import { joinItems, type Side, sideOf } from './joining-items.ts';
import { lastAnswered, planWordsAtRound } from './new-need.ts';
import { type NewObjectWrite, topicOf } from './no-topic.ts';
import { numberOf, type StoredAgenda } from './service-parts.ts';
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

/** The words of an item, as they are stored, stood once, or are about to be written. */
interface Words {
  readonly why: string;
  readonly context: string | null;
  readonly document: StoredAgenda;
}

/**
 * All of an item that a person reads or can press under its title and its ask, as one text to compare: boxes, the first text, tabs, steps, sections, fields, the
 * answers with their details, what follows and its links. Left out: the ferret's pick and its reason (the question stays the same; {@link pickOf}), and a tab an
 * earlier join put there. `bareAsk`: without the words of the first box, which are the ask.
 */
const restOf = ({ context, document }: Words, bareAsk = false): string => {
  const { page } = document;
  const last = document.rounds.at(-1);
  const action = last?.action;
  const boxes = bareAsk ? page?.overview?.map((box, at) => (at === 0 ? { ...box, text: '' } : box)) : page?.overview;
  return JSON.stringify([
    document.whereWeAre.trim(),
    page === undefined
      ? (context ?? '').trim()
      : [
          page.type,
          boxes,
          page.tabs.filter(tab => !JOINED_TAB.test(tab.id)),
          page.steps,
          page.sections,
          page.need,
          page.basis,
          page.around,
        ],
    action?.type === 'choice' ? action.options : action,
    last?.after,
    document.links,
  ]);
};

const wordsOf = ({ row, stored }: Side): Words => ({ why: row.why, context: row.context, document: stored });

/**
 * All of it with its title, its ask and its topic. Nothing for a Request: it has an end, says what happens without an answer, and its yes carries something out,
 * so each is its own question.
 */
const shownOf = (side: Side): string | undefined => {
  const { row, object } = side;
  if (object.request_json !== null) return undefined;
  return JSON.stringify([
    oneSpace(row.title),
    oneSpace(row.why),
    restOf(wordsOf(side)),
    object.topic_id === row.id ? null : object.topic_id,
  ]);
};

/**
 * The refusal of a question the owner answered or put away already, or `undefined`. Two questions may share a title ("May I merge this?"), so it is the very same
 * only when ALL of it is: what stood there when they answered, whatever its ferret wrote on it since. One they put away may come back turned round in title and ask
 * and is still the same. What is no more in the store is no proof, and then it is asked: a real question is never swallowed.
 */
export async function refusedAsAsked(
  ctx: TopicsContext,
  by: string,
  asked: NearNew,
  write: Pick<NewObjectWrite, 'premise' | 'context' | 'document'>,
): Promise<string | undefined> {
  const mine: Words = { why: write.premise, context: write.context, document: write.document as StoredAgenda };
  const open = await nearOpen(ctx, by);
  for (const item of askedAlready(asked, open)) {
    const id = numberOf(item.id as AskId);
    const side = await sideOf(ctx, id);
    // Two words can be the ones they answered: what stands there now (an answer just given is filed only when something is written after it, and what they
    // put away stands as it was), and what stood when they last answered (a result may stand there since). The very same as either is the same question.
    const answered = side.row.state === 'answered' ? 0 : lastAnswered(side.stored.rounds);
    const kept =
      answered === 0 ? undefined : await ctx.deps.store.one<{ content_json: string }>(planWordsAtRound(id, answered));
    const stood = [wordsOf(side), ...(kept === undefined ? [] : [JSON.parse(kept.content_json) as Words])];
    const same = stood.some(then =>
      item.putAway === true
        ? restOf(mine, true) === restOf(then, true)
        : oneSpace(mine.why) === oneSpace(then.why) && restOf(mine) === restOf(then),
    );
    if (same) return askedSentence(item, 'fy', await theirWords(ctx, side, answeredRound(side)));
  }
  const action = mine.document.rounds.at(-1)?.action;
  for (const item of open) {
    // The very same question with one word changed, and the same answers to press: their answer is told, and nothing is made.
    if (asked.tells === true || item.answered !== true || item.putAway === true || !nearlySame(asked, item)) continue;
    const side = await sideOf(ctx, numberOf(item.id as AskId));
    const round = answeredRound(side);
    if (action === undefined || pressedOf(action) !== pressedOf(round.action)) continue;
    return askedSentence(item, 'fy', await theirWords(ctx, side, round));
  }
  return undefined;
}

/** The round they replied to: the last one of an answered item, else the last that has an answer, else the one that stands there with their words on it. */
const answeredRound = ({ row, stored: { rounds } }: Side): AgendaRound =>
  (row.state === 'answered' ? rounds.at(-1) : rounds[(lastAnswered(rounds) || rounds.length) - 1]) as AgendaRound;

/** The answers a round has to press, whatever their order and ids: a round with none is no question to compare. */
const pressedOf = (action: AgendaRound['action']): string | symbol =>
  action.type === 'choice' || action.type === 'form'
    ? JSON.stringify([
        action.type,
        (action.type === 'choice' ? action.options : action.fields)
          .map(each => oneSpace(each.label).toLowerCase())
          .toSorted(),
      ])
    : Symbol(action.type);

/** What the owner said there: their answer, else the words they wrote on it while it stayed open. */
async function theirWords(ctx: TopicsContext, { row }: Side, round: AgendaRound): Promise<string | undefined> {
  const answer = row.answer_json === null ? round.reply?.answer : (JSON.parse(row.answer_json) as AnswerInput);
  const { action } = round;
  if (answer?.text !== undefined && answer.choice === undefined) return answer.text;
  if (answer !== undefined)
    return decidedLine(answer as never, id =>
      action.type === 'choice' ? action.options.find(option => option.id === id)?.label : undefined,
    );
  const written = await ctx.deps.store.one<{ text: string }>({
    sql: "SELECT text FROM ask_messages WHERE ask_id = ? AND (who = 'host' OR who LIKE 'device:%') ORDER BY seq DESC LIMIT 1",
    params: [row.id],
  });
  return written?.text;
}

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
    why: asked.tells === true ? 'the same notice, word for word' : 'the same question, word for word',
  });
  const row = await ctx.deps.store.ask(numberOf(joined.into));
  // The person reads the pick of the first: a ferret that gave it up is told so, and how to change it.
  const [picked, then] = [pickOf(mine), pickOf(twin.side)];
  const change = (what: string): string =>
    `fy agenda show ${joined.into} --yaml > f; change ${what}; fy agenda put ${joined.into} --file f.`;
  const pick =
    picked.words === then.words
      ? ''
      : ` There the owner still reads ${then.label === undefined ? 'no pick of yours' : `your pick «${then.label}» and its reason`}, not the new one: ${change('recommended and why')}`;
  // The smaller number is the more urgent. One that is asked again with less haste, or with no word of it, takes nothing from the first.
  const [now, before] = [mine.row.urgency, twin.side.row.urgency];
  const haste =
    now < before
      ? ` It keeps urgency ${String(before)} there, not ${String(now)}: ${change(`urgency to ${String(now)}`)}`
      : '';
  const [says, other] = asked.tells === true ? ['says', 'notice'] : ['asks', 'question'];
  return {
    id: joined.into,
    existing: true,
    etag: etagOf(joined.into, row?.version ?? 1),
    topic: topicOf(await objectOf(ctx, numberOf(joined.into))) ?? joined.into,
    hint: `${askReference(joined.into)} ${says} this already, word for word, so nothing new stands before the owner: this one is a tab there.${pick}${haste} Another ${other} after all? fy agenda merge --undo ${made.id}`,
  };
}
