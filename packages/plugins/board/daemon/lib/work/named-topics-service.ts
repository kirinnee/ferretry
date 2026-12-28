import { topicReference } from '@ferretry/core-asks/contract/v2';
import type { AskRef, BoardProjectId, Task } from '../../../contract/index.ts';
import { type OpenTopic, topicsNamedIn } from './named-topic.ts';
import type { NamedTopics } from './threads.ts';

export interface NamedTopicsPorts {
  /** Every open topic of the machine that is a person's or a ferret's, with the ferret that raised it. */
  readonly open: () => Promise<readonly (OpenTopic & { readonly raiser?: string | undefined })[]>;
  /** The ferret that leads a topic; `undefined`: the one that raised it. */
  readonly leadOf: (topic: string) => Promise<string | undefined>;
  /** What the OWNER wrote about THIS task, from the stored messages (`ConversationLedger.ownerFor`), never from the task's own text. Throws when it cannot be read. */
  readonly ownerFor: (ferret: string, task: Task) => Promise<readonly string[]>;
  /** The projects of the tasks on a topic. */
  readonly projectsOn: (topic: string) => Promise<ReadonlySet<BoardProjectId>>;
  readonly projectOf: (ferret: string) => Promise<BoardProjectId>;
}

/**
 * The open topics a ferret did not raise, for the one the owner's own message names. It is that one only when a message of his names exactly ONE open topic of
 * the task's project; every doubt is a "no" with its reason, and whatever cannot be read throws.
 */
export class NamedTopicsService implements NamedTopics {
  constructor(private readonly ports: NamedTopicsPorts) {}

  async named(ferret: string, task: Task, topic: string): Promise<{ readonly ref: AskRef } | { readonly why: string }> {
    const open = await this.ports.open();
    const wanted = open.find(row => row.id === topic);
    if (wanted === undefined) return { why: `${topicReference(topic)} is not an open topic you can use` };
    const messages = await this.ports.ownerFor(ferret, task);
    const naming = messages.map(message => topicsNamedIn(message, open)).filter(named => named.has(topic));
    if (naming.length === 0) return { why: `the owner's message does not name the topic ${topicReference(topic)}` };
    if (!(await this.isIn(topic, wanted.raiser, task.projectId)))
      return { why: `${topicReference(topic)} is a topic of another project` };
    const besides = new Set<string>();
    for (const named of naming) {
      const others: string[] = [];
      for (const other of named)
        if (other !== topic && (await this.isIn(other, open.find(row => row.id === other)?.raiser, task.projectId)))
          others.push(other);
      // One message of his that names it alone is enough.
      // It is kept as every task on it keeps it: under its lead (`fy topic move` writes the same).
      if (others.length === 0)
        return { ref: { ferret: (await this.ports.leadOf(topic)) ?? wanted.raiser ?? ferret, id: topic } };
      for (const other of others) besides.add(other);
    }
    const all = [topic, ...besides].map(topicReference).sort().join(', ');
    return { why: `the owner's message fits more than one open topic (${all})` };
  }

  /** The topic's project is that of its tasks, and of the ferret that raised it while it has none. */
  private async isIn(topic: string, raiser: string | undefined, project: BoardProjectId): Promise<boolean> {
    const projects = await this.ports.projectsOn(topic);
    if (projects.size > 0) return projects.has(project);
    return raiser !== undefined && (await this.ports.projectOf(raiser)) === project;
  }
}
