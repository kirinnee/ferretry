/**
 * AN ITEM WITH NO TOPIC: its ferret named none, or the Topics plugin is off and nothing makes one. That is STORED as the item's own id in
 * `topic_id`, never NULL: an older build reads NULL as a topic that does not exist and refuses every rewrite, and an old item was always read as
 * being on itself. Every read therefore still answers a topic, and `topic === id` means "none".
 *
 * Nothing is moved when topics are switched: an item keeps the topic it has (off), and one made with none stays without (on again).
 */
import { AskRefusedError } from '../../../contract/v2/index.ts';
import { idText } from '../store/rows.ts';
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

/** Refuses a rewrite that moves an item. What names no topic leaves it where it is. */
export function requireSameTopic(object: Placed, named: string | undefined, sentence: string): void {
  if (object.topic_id === null || (named !== undefined && idText(object.topic_id) !== named))
    throw new AskRefusedError(sentence, 'invalid');
}
