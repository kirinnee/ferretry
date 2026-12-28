import { type AsksApiV2, AskIdSchema, topicReference } from '@ferretry/core-asks/contract/v2';
import type { AskRef, BoardProjectId, Task } from '../../contract/index.ts';
import { topicsNamedIn } from '../lib/work/named-topic.ts';
import type { NamedTopics } from '../lib/work/threads.ts';
import { allRows } from './asks.ts';

export interface NamedTopicsNeeds {
  readonly asks: Pick<AsksApiV2, 'find' | 'readTopic'>;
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
export class AsksNamedTopics implements NamedTopics {
  constructor(private readonly needs: NamedTopicsNeeds) {}

  async named(ferret: string, task: Task, topic: string): Promise<{ readonly ref: AskRef } | { readonly why: string }> {
    // The project's own approvals topic is the Board's: nobody puts a task there by name.
    const open = (await allRows(this.needs.asks, { type: ['topic'], state: ['open'] })).filter(
      row => row.raisedBy !== 'daemon',
    );
    const wanted = open.find(row => row.id === topic);
    if (wanted === undefined) return { why: `${topicReference(topic)} is not an open topic you can use` };
    const messages = await this.needs.ownerFor(ferret, task);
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
      if (others.length === 0) return { ref: await this.refOf(topic, wanted.raiser ?? ferret) };
      for (const other of others) besides.add(other);
    }
    const all = [topic, ...besides].map(topicReference).sort().join(', ');
    return { why: `the owner's message fits more than one open topic (${all})` };
  }

  /** The topic's project is that of its tasks, and of the ferret that raised it while it has none. */
  private async isIn(topic: string, raiser: string | undefined, project: BoardProjectId): Promise<boolean> {
    const projects = await this.needs.projectsOn(topic);
    if (projects.size > 0) return projects.has(project);
    return raiser !== undefined && (await this.needs.projectOf(raiser)) === project;
  }

  /** The topic as every task on it keeps it: under its lead (`fy topic move` writes the same). */
  private async refOf(topic: string, raiser: string): Promise<AskRef> {
    const read = await this.needs.asks.readTopic?.(AskIdSchema.parse(topic));
    return { ferret: read?.lead ?? raiser, id: topic };
  }
}
