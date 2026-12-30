import { CONTEXT_LIMITS, type Mark } from '../../contract/index.ts';

/** Where the marks are kept, one small file each. A file that cannot be read is left out of `all` and never written over. */
export interface MarkStore {
  all(): Promise<ReadonlyMap<string, Mark>>;
  write(id: string, mark: Mark): Promise<void>;
  remove(id: string): Promise<void>;
}

/** The marks of every thing, held in memory after one read: a page asks for two hundred at once and waits a fifth of a second. */
export class MarkBook {
  private held: Promise<Map<string, Mark>> | undefined;

  constructor(private readonly store: MarkStore) {}

  /** Reads the marks once; a read that fails is made again at the next call. */
  private async marks(): Promise<Map<string, Mark>> {
    this.held ??= this.store.all().then(
      all => new Map(all),
      (error: unknown) => {
        this.held = undefined;
        throw error;
      },
    );
    return await this.held;
  }

  async warm(): Promise<void> {
    await this.marks();
  }

  async of(id: string): Promise<Mark | undefined> {
    return (await this.marks()).get(id);
  }

  /** What a topic with no mark of its own shows: the contexts its tasks stand in, the first ones, and every crossing of theirs. */
  async ofTopic(topic: string): Promise<Mark | undefined> {
    const marks = await this.marks();
    const own = marks.get(topic);
    return own ?? together([...marks.values()].filter(mark => mark.topic === topic));
  }

  async set(id: string, mark: Mark | undefined): Promise<void> {
    const marks = await this.marks();
    if (mark === undefined) {
      await this.store.remove(id);
      marks.delete(id);
    } else {
      await this.store.write(id, mark);
      marks.set(id, mark);
    }
  }
}

/** Several marks as one: their contexts once each, the first ones, and every crossing once: none may go unsaid where the owner reads it. */
export function together(marks: readonly Mark[]): Mark | undefined {
  const contexts = new Map(marks.flatMap(mark => mark.contexts).map(context => [context.name.toLowerCase(), context]));
  const crossings = new Map(
    marks.flatMap(mark => mark.crossings).map(each => [JSON.stringify([each.context, each.why]), each]),
  );
  return contexts.size === 0
    ? undefined
    : { contexts: [...contexts.values()].slice(0, CONTEXT_LIMITS.perThing), crossings: [...crossings.values()] };
}
