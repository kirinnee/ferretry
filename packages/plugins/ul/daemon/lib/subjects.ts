import type { ShownSubject, WordSpace } from '../../contract/index.ts';

/** What UL needs to know about the world to find the namespaces of a text. Every read is optional or may say "not there". */
export interface WordWorld {
  /** An item or topic: who raised it, and whether it is a topic. `undefined` when there is none. */
  ask(id: string): Promise<{ readonly from: string; readonly topic: boolean } | undefined>;
  /** The topic an item stands in. */
  topicOfItem(item: string): Promise<string | undefined>;
  /** A task's topic and project; `undefined` when Board is off or does not know it. */
  task(id: string): Promise<{ readonly topic?: string; readonly project?: string } | undefined>;
  /** The project of the folder a ferret works in; `undefined` when Projects is off, the ferret has no folder or no project owns it. */
  projectOfFerret(ferret: string): Promise<string | undefined>;
  /** `false` when Projects is on and does not know the project; `true` otherwise (Projects off: nothing to ask). */
  projectKnown(id: string): Promise<boolean>;
}

/** What a caller is: the owner, or one ferret. */
export type Caller = { readonly ferret: string | undefined };

/** The text is not there for this caller: a stranger and a missing one look the same. */
export class NotThere extends Error {
  override readonly name = 'NotThere';
  constructor(readonly what: string) {
    super(`there is no such ${what}`);
  }
}

const own = (caller: Caller, from: string): boolean => caller.ferret === undefined || caller.ferret === from;

/**
 * The namespaces a text stands in, nearest first, for one caller. A ferret reads the words of an item or topic only when it raised it;
 * a project's words are the repository's and are read by every caller. A project that cannot be found leaves its namespace out and is
 * never an error of the text.
 */
export class WordPlaces {
  constructor(private readonly world: WordWorld) {}

  /** The namespace a write goes to: an item or topic the caller may touch. */
  async writable(caller: Caller, subject: ShownSubject): Promise<WordSpace> {
    if (subject.kind !== 'item' && subject.kind !== 'topic') throw new NotThere(subject.kind);
    const ask = await this.world.ask(subject.id);
    if (ask === undefined || ask.topic !== (subject.kind === 'topic') || !own(caller, ask.from))
      throw new NotThere(subject.kind);
    return { kind: subject.kind, id: subject.id };
  }

  async of(caller: Caller, subject: ShownSubject): Promise<WordSpace[]> {
    switch (subject.kind) {
      case 'item': {
        const first = await this.writable(caller, subject);
        const ask = await this.world.ask(subject.id);
        const topic = await this.topicFor(caller, await this.world.topicOfItem(subject.id), subject.id);
        return [
          first,
          ...topic,
          ...(await this.project(ask === undefined ? undefined : await this.world.projectOfFerret(ask.from))),
        ];
      }
      case 'topic': {
        const first = await this.writable(caller, subject);
        const ask = await this.world.ask(subject.id);
        return [
          first,
          ...(await this.project(ask === undefined ? undefined : await this.world.projectOfFerret(ask.from))),
        ];
      }
      case 'task': {
        const task = await this.world.task(subject.id);
        if (task === undefined) throw new NotThere('task');
        const topic = await this.topicFor(caller, task.topic, undefined);
        const project = await this.project(task.project);
        return [...topic, ...project];
      }
      case 'ferret': {
        if (caller.ferret !== undefined && caller.ferret !== subject.id) throw new NotThere('ferret');
        return await this.project(await this.world.projectOfFerret(subject.id));
      }
      case 'project': {
        if (!(await this.world.projectKnown(subject.id))) throw new NotThere('project');
        return [{ kind: 'project', id: subject.id }];
      }
    }
  }

  /** The topic's namespace, only where the caller may read it. */
  private async topicFor(caller: Caller, topic: string | undefined, item: string | undefined): Promise<WordSpace[]> {
    if (topic === undefined || topic === item) return [];
    const ask = await this.world.ask(topic);
    return ask !== undefined && ask.topic && own(caller, ask.from) ? [{ kind: 'topic', id: topic }] : [];
  }

  private async project(id: string | undefined): Promise<WordSpace[]> {
    return id === undefined ? [] : [{ kind: 'project', id }];
  }
}
