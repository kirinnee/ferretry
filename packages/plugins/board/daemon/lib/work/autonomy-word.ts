/** What the lead of a topic hears once: whether its ferrets ask the owner each time is the owner's word, and the topic's own page has the press for it. */
import type { AskRef, Task } from '../../../contract/index.ts';
import type { RoadWord } from './one-road.ts';
import { wholeName } from './whole-words.ts';

export interface AutonomyDraft {
  readonly topic: AskRef;
  /** The topic's name now. */
  readonly title: string | undefined;
  /** The task whose plan the owner just said yes to. */
  readonly task: Task;
  /** Every task on the topic that has a plan: the story of one of them says whether this was said. */
  readonly tasks: readonly Pick<Task, 'id' | 'createdAt'>[];
  /** Puts it on the task when no ferret can hear it. */
  readonly put: (line: string, toRead: string, key: string) => Promise<void>;
}

/** What the title of a topic may take of the words. */
const TITLE = 80;

export const autonomyWhat = (topic: AskRef): string =>
  `the plans of topic ${topic.id} come to the owner one by one, and the topic's page can change that`;

export const autonomyWord = ({ topic, title, task, put }: AutonomyDraft): RoadWord => {
  const name = title === undefined ? undefined : wholeName(title, TITLE);
  const line = `The owner has said yes to a second plan on the topic ${topic.id}${name === undefined ? '' : ` (${name})`}. Every plan on it comes to them until they say otherwise, and only they can: on the topic's page, "Keep going" lets its ferrets build what they planned themselves. If you think it would spare them questions, ask them on an item of yours on that topic and say where the press is. You decide.`;
  const key = `autonomy:${topic.id}`;
  return {
    ...{ task: task.id, key, since: task.createdAt, ferret: task.owner, what: autonomyWhat(topic) },
    line,
    leadLine: async () => line,
    ...{ onlyToRead: true, startsNobody: true },
    settled: async () => false,
    leave: async () =>
      await put(
        'You can let the ferrets of its topic go on without asking you each time.',
        `Every plan on ${name === undefined ? 'its topic' : `the topic ${name}`} comes to you until you say otherwise. On the topic's page, "Keep going" lets its ferrets build what they planned themselves. Risky steps still come to you. If that is not what you want, do nothing.`,
        key,
      ),
  };
};
