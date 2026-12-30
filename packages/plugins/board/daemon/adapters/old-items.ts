/**
 * THE ITEMS THE BOARD RAISED BEFORE IT STOPPED (docs/board.md "The program raises nothing by itself"). What still stands open of the kinds that go the road now
 * (`board-door.ts`) goes by itself, once: what it said is put on its task FIRST, whole, and then the item is closed, by the machine and not by the owner. An
 * end between the two does the first again, which is the same line. One the owner wrote on, or answered, stays theirs until they press it.
 *
 * A question for a yes stays open whatever its age, and so does the one how a topic runs: a yes to it counts as ever.
 */
import { createHash } from 'node:crypto';
import type { AgendaRead, AskId } from '@ferretry/core-asks/contract/v2';
import type { Task, TaskId } from '../../contract/index.ts';
import type { BoardAsks, RoadKind } from '../board-door.ts';
import type { UnreadMarks } from '../job-result-wiring.ts';
import { allRows, boardKeyOf } from './asks.ts';

/** `task`: what it said stands on its task from now on; `way`: and how to go on from there too. `again`: the thing itself is still there, and is said again along the road. */
const OLD: Readonly<Record<Exclude<RoadKind, 'autonomy' | 'said'>, 'task' | 'way' | 'again'>> = {
  result: 'task',
  'built-first': 'task',
  'lead-line': 'way',
  'not-shown': 'again',
  'pull-notices': 'again',
};
const CLOSED = 'The Board raises no item of its own any more';

export interface OldItemsNeeds {
  readonly asks: Pick<BoardAsks, 'find' | 'show' | 'close' | 'readAgenda'>;
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  readonly put: UnreadMarks['put'];
  readonly warn: (message: string) => void;
}

/** Whether the owner said anything to it: then it is a talk, and not the Board's to end. */
const isTheirs = (read: AgendaRead): boolean =>
  read.answering === true ||
  (read.talk ?? 0) > 0 ||
  read.agenda.rounds.some(round => (round as { readonly reply?: unknown }).reply !== undefined);

export class OldItems {
  private over = false;

  constructor(private readonly needs: OldItemsNeeds) {}

  /** On the Board's clock, until one look found nothing left to do. Never rejects. */
  async look(): Promise<void> {
    if (this.over) return;
    let left = false;
    for (const [kind, goes] of Object.entries(OLD))
      try {
        for (const { id } of await allRows(this.needs.asks, { keyPrefix: boardKeyOf(`${kind}:`), state: ['open'] }))
          if (!(await this.end(id, goes))) left = true;
      } catch (error) {
        left = true;
        this.needs.warn(`the old items of the Board (${kind}) wait for the next look: ${String(error)}`);
      }
    this.over = !left;
  }

  /** `false`: it cannot be read now, so nobody can say what it holds or whether the owner wrote on it. It stays for a later look. */
  private async end(id: AskId, goes: 'task' | 'way' | 'again'): Promise<boolean> {
    const read = await this.needs.asks.readAgenda?.(id);
    if (read === undefined) {
      // The notices about pull requests were raised plainly and read as no agenda. What the owner says to an open one closes it, so it holds none of their words.
      const plain = goes === 'again' ? await this.needs.asks.show(id) : undefined;
      if (plain === undefined || plain.type === 'agenda') return false;
      await this.close(id, goes);
      return true;
    }
    if (isTheirs(read)) return true;
    const [about] = read.agenda.links.tasks;
    const task = about === undefined ? undefined : await this.needs.get(about as TaskId);
    if (goes !== 'again' && task !== undefined && task.dropped === null) {
      const { title, premise, context } = read.agenda;
      const last = read.agenda.rounds.at(-1);
      // Its presses go with it: what they would have done is a line to its ferret now. What a Got it does is said by none but the one that shows a way on.
      const after =
        last?.action.type !== 'got-it' ? 'Write its ferret what you want done.' : goes === 'way' ? last.after : '';
      await this.needs.put(task.id, title, [premise, context, after].filter(Boolean).join('\n\n'), `old.${id}`);
    }
    await this.close(id, goes);
    return true;
  }

  private async close(id: AskId, goes: 'task' | 'way' | 'again'): Promise<void> {
    await this.needs.asks.close(
      id,
      { reason: 'superseded', note: goes !== 'again' ? `${CLOSED}: what it said stands on the task.` : `${CLOSED}.` },
      { requestId: `board.old-item.${createHash('sha256').update(id).digest('hex').slice(0, 24)}` },
    );
  }
}
