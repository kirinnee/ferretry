import type { ShownSubject, SpaceThing, WordSpace } from '../../contract/index.ts';
import { partSpaces, type ProjectPlace, projectSpaces } from './project-place.ts';

/** The keys of the parts of a project a text belongs to, nearest first: what the contributors of `ul.spaces` name. Never throws; no names is no parts. */
export type PartKeys = (thing: SpaceThing) => Promise<readonly string[]>;

/** What UL needs to know about the world to find the namespaces of a text. Every read is optional or may say "not there". */
export interface WordWorld {
  /** An item or topic: who raised it, and whether it is a topic. `undefined` when there is none. */
  ask(id: string): Promise<{ readonly from: string; readonly topic: boolean } | undefined>;
  /** The topic an item stands in. */
  topicOfItem(item: string): Promise<string | undefined>;
  /** A task's topic and project; `undefined` when Board is off or does not know it. */
  task(
    id: string,
  ): Promise<{ readonly topic?: string; readonly project?: string; readonly ferret?: string } | undefined>;
  /** Whether `caller` is `target` or one of its leads: the one lineage rule of Ferrets, the same Asks reads by. */
  mayTouch(caller: string, target: string): boolean;
  /** The project of the folder a ferret works in, and the repository of that project the folder belongs to; `undefined` when Projects is off, the ferret has no folder or no project owns it. */
  projectOfFerret(ferret: string): Promise<ProjectPlace | undefined>;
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

/**
 * The namespaces a text stands in, nearest first, for one caller. The rule is Asks': a ferret reads and writes the words of an item or
 * topic that it raised or that a helper of its own raised (`mayTouch`), and the owner every one. A topic is read by every ferret, as
 * `fy topic show` reads any topic, so a topic's words come with an item or task whoever leads that topic. A project's words are the
 * repository's and are read by every caller. A project that cannot be found leaves its namespace out and is never an error of the text.
 */
export class WordPlaces {
  constructor(
    private readonly world: WordWorld,
    /** Asked only once the caller may read the text, and only when the text has a project to read the parts in. */
    private readonly partKeys: PartKeys = async () => [],
  ) {}

  /** The namespaces of the parts a text belongs to in its project, nearest first (before the words of the whole project). */
  private async parts(place: ProjectPlace | undefined, thing: SpaceThing): Promise<WordSpace[]> {
    return place === undefined ? [] : partSpaces(place, await this.partKeys(thing));
  }

  private mayTouch(caller: Caller, from: string): boolean {
    return caller.ferret === undefined || this.world.mayTouch(caller.ferret, from);
  }

  /** The namespace a write goes to: an item or topic the caller may touch. */
  async writable(caller: Caller, subject: ShownSubject): Promise<WordSpace> {
    if (subject.kind !== 'item' && subject.kind !== 'topic') throw new NotThere(subject.kind);
    const ask = await this.world.ask(subject.id);
    if (ask === undefined || ask.topic !== (subject.kind === 'topic') || !this.mayTouch(caller, ask.from))
      throw new NotThere(subject.kind);
    return { kind: subject.kind, id: subject.id };
  }

  async of(caller: Caller, subject: ShownSubject): Promise<WordSpace[]> {
    switch (subject.kind) {
      case 'item': {
        const first = await this.writable(caller, subject);
        const ask = await this.world.ask(subject.id);
        const topic = await this.topicFor(await this.world.topicOfItem(subject.id), subject.id);
        const place = ask === undefined ? undefined : await this.world.projectOfFerret(ask.from);
        // item, topic, the parts it belongs to, the project
        return [
          first,
          ...topic,
          ...(await this.parts(place, { kind: 'item', id: subject.id })),
          ...projectSpaces(place),
        ];
      }
      case 'topic': {
        // Read by every ferret, as fy topic show reads any topic; only a write needs the lineage.
        const ask = await this.world.ask(subject.id);
        if (ask === undefined || !ask.topic) throw new NotThere('topic');
        const place = await this.world.projectOfFerret(ask.from);
        return [
          { kind: 'topic', id: subject.id },
          ...(await this.parts(place, { kind: 'topic', id: subject.id })),
          ...projectSpaces(place),
        ];
      }
      case 'task': {
        const task = await this.world.task(subject.id);
        if (task === undefined) throw new NotThere('task');
        const topic = await this.topicFor(task.topic, undefined);
        // The ferret that holds the task gives the repository; a ferret of another project, or none, leaves the project folder alone.
        // A task that is on no project yet (Board files a new task a little after it is made) is read in the project of the ferret that holds it.
        const holder = task.ferret === undefined ? undefined : await this.world.projectOfFerret(task.ferret);
        const place: ProjectPlace | undefined =
          task.project === undefined ? holder : holder?.project === task.project ? holder : { project: task.project };
        return [...topic, ...(await this.parts(place, { kind: 'task', id: subject.id })), ...projectSpaces(place)];
      }
      case 'ferret': {
        if (caller.ferret !== undefined && !this.world.mayTouch(caller.ferret, subject.id))
          throw new NotThere('ferret');
        return projectSpaces(await this.world.projectOfFerret(subject.id));
      }
      case 'project': {
        if (!(await this.world.projectKnown(subject.id))) throw new NotThere('project');
        return [{ kind: 'project', id: subject.id }];
      }
    }
  }

  /** The topic's namespace: every ferret may read a topic. */
  private async topicFor(topic: string | undefined, item: string | undefined): Promise<WordSpace[]> {
    if (topic === undefined || topic === item) return [];
    const ask = await this.world.ask(topic);
    return ask?.topic === true ? [{ kind: 'topic', id: topic }] : [];
  }
}
