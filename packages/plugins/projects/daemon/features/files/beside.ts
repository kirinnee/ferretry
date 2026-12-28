import type { BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import { ProjectFolderRefused } from './build.ts';
import { IndexCacheBusy } from './cache.ts';
import type { AskLists } from './lists.ts';
import {
  LISTS_METHOD,
  type ListsAnswer,
  ListsAnswerSchema,
  type ListsApi,
  type ListsAsk,
  MAX_FORGOTTEN,
} from './wire.ts';

/** How long one question may take: a first list has 15 seconds of its own, and its folder must be held and answered too. */
export const LISTS_DEADLINE_MS = 20_000;

/** What one question about a project's files brought. */
export interface Listed extends Omit<Extract<ListsAnswer, { kind: 'held' }>, 'kind'> {
  /** The program that lists large projects did not answer, so this is the daemon's own small list. */
  readonly reduced: boolean;
}

/** One registered place of a project. */
export interface Place {
  readonly id: string;
  readonly path: string;
}

export interface ProjectListsDeps {
  /** The list program (`fyd work`), or nothing where none is hosted. */
  readonly peer: () => BusPeer<ListsApi> | undefined;
  /** The daemon's own lists, with small limits: they answer while the program does not. */
  readonly own: AskLists;
  /** Drops one of the daemon's own lists. */
  readonly forgetOwn: (key: string) => void;
  readonly newId: () => BusRequestId;
  readonly warn: (sentence: string) => void;
}

/**
 * A PROJECT'S FILES AS THE ROUTES ASK FOR THEM. The list program is asked first, every time; when it is not there, or answers
 * something other than agreed, the daemon answers from its own small list and says so (`reduced`). The daemon keeps no list of
 * its own as long as the program answers.
 *
 * What the daemon hears about changes is only counted here and told with the next question: a ferret that ends a turn starts
 * no process and keeps none alive.
 */
export class ProjectLists {
  private readonly places = new Map<string, { changes: number; generation: number }>();
  private forgotten: string[] = [];
  /** The answer that broke the agreement was said; not again until one keeps it. */
  private complained = false;

  constructor(private readonly deps: ProjectListsDeps) {}

  async ask(act: ListsAsk['act'], place: Place, what: Pick<ListsAsk, 'query' | 'showHidden'>): Promise<Listed> {
    const known = this.places.get(place.id) ?? { changes: 0, generation: 0 };
    this.places.set(place.id, known);
    const key = `${place.id}#${String(known.generation)}`;
    const forget = [...this.forgotten];
    const ask: ListsAsk = { act, key, path: place.path, changes: known.changes, forget, ...what };
    const beside = await this.beside(ask);
    if (beside === undefined) return this.held(place.id, await this.deps.own({ ...ask, forget: [] }), true);
    this.forgotten = this.forgotten.filter(told => !forget.includes(told));
    this.deps.forgetOwn(key);
    return this.held(place.id, beside, false);
  }

  /** Something may have changed the project's files: its list is rebuilt behind the next read. */
  invalidate(id: string): void {
    const known = this.places.get(id);
    if (known !== undefined) known.changes += 1;
  }

  /** The project's list is not to be answered from any longer, by anyone. */
  evict(id: string): void {
    const known = this.places.get(id);
    if (known === undefined) return;
    const key = `${id}#${String(known.generation)}`;
    known.generation += 1;
    this.deps.forgetOwn(key);
    // One more than can be told is never asked for again either: it goes when the program needs the room or ends.
    this.forgotten = [...this.forgotten, key].slice(-MAX_FORGOTTEN);
  }

  private held(id: string, answer: ListsAnswer, reduced: boolean): Listed {
    if (answer.kind === 'busy') throw new IndexCacheBusy();
    if (answer.kind === 'refused') {
      if (answer.reason === 'private') this.evict(id);
      throw new ProjectFolderRefused(answer.reason);
    }
    const { kind: _held, ...rest } = answer;
    return { ...rest, reduced };
  }

  /** The program's answer, or nothing when the daemon has to answer itself. */
  private async beside(ask: ListsAsk): Promise<ListsAnswer | undefined> {
    const answer = await this.deps.peer()?.call(this.deps.newId(), LISTS_METHOD, ask, {
      deadlineMs: LISTS_DEADLINE_MS,
    });
    if (answer === undefined) return undefined;
    if (!answer.ok) {
      // It is there and at work: a second list of the same folder beside it would only make both slower.
      const atWork = answer.error.code === 'timeout' || answer.error.code === 'busy';
      return atWork ? { kind: 'busy' } : undefined;
    }
    const read = ListsAnswerSchema.safeParse(answer.value);
    if (!read.success && !this.complained)
      this.deps.warn(
        'the program that lists project files answered something else than agreed, so its answer is not used',
      );
    this.complained = !read.success;
    return read.success ? read.data : undefined;
  }
}
