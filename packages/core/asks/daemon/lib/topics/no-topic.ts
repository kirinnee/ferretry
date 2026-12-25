/**
 * AN ITEM WITH NO TOPIC. While the Topics plugin is off nothing makes a topic, so an item is on none. That is STORED as the item's own id in
 * `topic_id`, never NULL: an older build reads NULL as a topic that does not exist and refuses every rewrite, and an old item was always read as
 * being on itself. Every read therefore still answers a topic, and `topic === id` means "none".
 *
 * Nothing is moved when topics are switched: an item keeps the topic it has (off), and one made with none stays without (on again).
 */
import { AskRefusedError } from '../../../contract/v2/index.ts';
import { idText } from '../store/rows.ts';
import type { Who } from './service-parts.ts';
import type { ObjectDb, ObjectWrite } from './statements.ts';

/** A create that is on no topic: which id that is becomes known only when the item gets its own. */
export const NO_TOPIC = 'none';

/** A create before it has an id. */
export type NewObjectWrite = Omit<ObjectWrite, 'topicId'> & {
  readonly topicId: ObjectWrite['topicId'] | typeof NO_TOPIC;
};

/** The write as it is stored under `id`. BEFORE its words are hashed: the hash holds the topic, so a later rewrite of the same words is no change. */
export const writeAs = (write: NewObjectWrite, id: number): ObjectWrite => ({
  ...write,
  topicId: write.topicId === NO_TOPIC ? id : write.topicId,
});

type Placed = Pick<ObjectDb, 'ask_id' | 'topic_id'>;

/** The topic a stored item is on, or `undefined`: it is on none. */
export const topicOf = (object: Placed) =>
  object.topic_id === null || object.topic_id === object.ask_id ? undefined : idText(object.topic_id);

/** What a new item that names no topic is told while topics are on. */
export const NAME_THE_ITEMS_TOPIC = 'name the topic: `topic: A12`, or make one with it: `newTopic: "<title>"`';
export const NAME_THE_AGENDAS_TOPIC = 'name the topic this agenda is on: `topic: A12`';

/**
 * Refuses a create that names no topic while topics are on, as the shape itself did before. A daemon part is never refused: its question
 * must reach the owner whatever the switch says at that moment.
 */
export function requireNoneAllowed(off: boolean, who: Who, sentence: string): void {
  if (!off && who.raisedBy !== 'daemon') throw new AskRefusedError(sentence, 'invalid');
}

/**
 * Refuses a rewrite that moves an item. What names no topic leaves it where it is: always for an item on none, and for every item while topics
 * are off. While they are on, a rewrite of an item on a topic names it, as it always did (`unnamed` is the sentence).
 */
export function requireSameTopic(
  object: Placed,
  named: string | undefined,
  off: boolean,
  sentences: { readonly moved: string; readonly unnamed: string },
): void {
  if (object.topic_id === null || (named !== undefined && idText(object.topic_id) !== named))
    throw new AskRefusedError(sentences.moved, 'invalid');
  if (named === undefined && !off && topicOf(object) !== undefined)
    throw new AskRefusedError(sentences.unnamed, 'invalid');
}
