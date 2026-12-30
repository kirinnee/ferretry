import { type AskFull, type AskRef, answeredInChat } from '@ferretry/core-asks/contract/v2';
import type { PlaceThing } from '@ferretry/core-asks/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { TaskId, TaskView } from '@ferretry/plugin-board/contract';
import type { Mark } from '../../contract/index.ts';
import { type MarkBook, together } from './mark-book.ts';

/** What ddd asks the owners of the things: only who holds one, and what an item is about. */
export interface ThingReads {
  /** `undefined` too while Board is off. */
  task(
    id: TaskId,
  ): Promise<
    | (Pick<TaskView, 'owner' | 'assignee' | 'effectiveTopic' | 'work'> & Partial<Pick<TaskView, 'lane' | 'badges'>>)
    | undefined
  >;
  ask(
    ref: AskRef,
  ): Promise<Pick<AskFull, 'type' | 'from' | 'about' | 'raisedBy' | 'raiser' | 'raiseKey' | 'request'> | undefined>;
  /** The tasks an item of a topic is about. */
  itemTasks(ref: AskRef): Promise<readonly string[]>;
  /** Whether the first ferret leads the second one, or is it. */
  mayTouch(caller: FerretId, target: FerretId): boolean;
}

/** A thing somebody may put a mark on, and the topic its mark is also shown on. */
export interface Markable {
  readonly topic?: string;
}

const isAsk = (id: string): boolean => id.startsWith('A');

/** The things a mark stands on: who may put one there, and which mark one shows. */
export class Things {
  constructor(
    private readonly reads: ThingReads,
    private readonly book: MarkBook,
  ) {}

  /**
   * The thing, when it exists and `ferret` works on it or leads the one that does (the owner: whenever it exists). An item Ferretry itself asks
   * about a ferret (a permission, a merge) is `from` that ferret too, and no ferret's words may stand beside the owner's yes to it.
   */
  async reach(id: string, ferret: FerretId | undefined): Promise<Markable | undefined> {
    const mine = (holder: string | null | undefined): boolean =>
      ferret === undefined || (typeof holder === 'string' && this.reads.mayTouch(ferret, holder as FerretId));
    if (isAsk(id)) {
      const ask = await this.reads.ask(id as AskRef);
      const ferrets = ferret === undefined || ask?.type === 'topic' || (ask !== undefined && answeredInChat(ask));
      return ask !== undefined && ferrets && mine(ask.from) ? {} : undefined;
    }
    const task = await this.reads.task(id as TaskId);
    if (task === undefined || !(mine(task.owner) || mine(task.assignee))) return undefined;
    const topic = task.effectiveTopic?.id;
    return topic === undefined ? {} : { topic };
  }

  /**
   * The ferret that works on a task that still goes on (its assignee, else its owner), whose project folder says where the task stands; a thing
   * that is no task, and a task that is done, superseded or dropped, has none.
   */
  async holderOf(id: string): Promise<FerretId | undefined> {
    if (isAsk(id)) return undefined;
    const task = await this.reads.task(id as TaskId);
    if (task?.lane === 'done' || task?.badges?.some(badge => badge === 'superseded' || badge === 'dropped') === true)
      return undefined;
    const holder = task?.assignee ?? task?.owner;
    return typeof holder === 'string' && holder !== '' ? (holder as FerretId) : undefined;
  }

  /** The plan of a task as it stands, and whether it may be built on: somebody said yes to it. */
  async planOf(id: string): Promise<{ readonly markdown: string; readonly agreed: boolean } | undefined> {
    const spec = (await this.reads.task(id as TaskId))?.work.spec;
    return spec?.markdown === undefined ? undefined : { markdown: spec.markdown, agreed: spec.approved !== undefined };
  }

  /** The mark a thing shows, by its id alone: an item and a topic are both `A7`, so Asks says which one it is. */
  async shownById(id: string): Promise<Mark | undefined> {
    if (!isAsk(id)) return await this.shown({ kind: 'task', id });
    return await this.shown({ kind: (await this.reads.ask(id as AskRef))?.type === 'topic' ? 'topic' : 'item', id });
  }

  /** The mark a thing shows: its own, or for a topic and an item without one, that of the tasks they are about, their crossings too. */
  async shown(thing: Pick<PlaceThing, 'kind' | 'id'>): Promise<Mark | undefined> {
    if (thing.kind === 'topic') return await this.book.ofTopic(thing.id);
    const own = await this.book.of(thing.id);
    if (own !== undefined || thing.kind === 'task') return own;
    const about = (await this.reads.ask(thing.id as AskRef))?.about;
    const tasks = about?.kind === 'task' ? [about.ref] : await this.reads.itemTasks(thing.id as AskRef);
    return together((await Promise.all(tasks.map(task => this.book.of(task)))).filter(mark => mark !== undefined));
  }
}
