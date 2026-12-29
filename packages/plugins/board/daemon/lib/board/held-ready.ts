/**
 * HELD READY (docs/board.md "A plain question makes no task"): the daemon makes a task for the owner's first message. When the turn only read and answered,
 * nobody sees that task, counts it or is reminded of it, until something is work.
 *
 * - A task is born SEEN and goes out of sight at the end of a turn when the ferret only read (`reading-turn.ts`) since the task was made, and gave an answer.
 *   Anything it did, or an end with no reply, leaves the task in sight, or brings it back: no wish is lost with a ferret that broke off.
 * - It has no field of its own. {@link FIRST_MESSAGE} names what the task was made for; out of sight is `private` by DEFAULT, which no other task of the
 *   owner's own on the top level is. Every write of it shows it (`BoardService.write`), and a build that does not know this reads a private task.
 */
import { askedAtNote, factsFromHistory, factsOf, prHistory, type Task, type TaskId } from '../../../contract/index.ts';
import { BoardError } from './errors.ts';
import { sinceThen, type TurnCameTo, turnCameTo } from './reading-turn.ts';
import type { TranscriptEvent } from './transcript-events.ts';
import { BOARD_CHECK_TAIL } from './turn-check.ts';
import { deriveTaskTitle, isBornTitle } from './task-title.ts';
import { type VisibilityFacts, defaultVisibility, withDefaultVisibility } from './visibility.ts';

/** The source of an ask that is the owner's first message to a ferret, and names no work by itself. */
export const FIRST_MESSAGE = 'owner (first message)';

type HeldFacts = VisibilityFacts & Pick<Task, 'work' | 'dropped'>;

/** Whether the daemon made it for a first message and nobody has triaged it. */
const forFirstMessage = (task: HeldFacts): boolean =>
  task.ask.source === FIRST_MESSAGE &&
  task.visibilitySource === 'default' &&
  task.dropped === null &&
  task.work.stage === 'triage' &&
  task.work.triage === undefined &&
  defaultVisibility(task) === 'public';

/** Whether it is out of sight. */
export const isHeldReady = (task: HeldFacts): boolean => forFirstMessage(task) && task.visibility === 'private';

/** Whether nothing was ever done with it, so that a turn that only read may take it out of sight. */
export const isUntouched = (task: Task): boolean =>
  forFirstMessage(task) &&
  prHistory(task).length === 0 &&
  task.links.branch === null &&
  task.links.commits.length === 0 &&
  task.files.length === 0 &&
  task.history.every(event => event.type === 'created');

/** What a write of a task that was out of sight stores: the task as everybody sees it, also when that very write triages it. */
export const shown = (before: Task | undefined, next: Task): Task =>
  before !== undefined && isHeldReady(before) ? withDefaultVisibility(next) : next;

/** One of the owner's messages, and when they sent it. */
export interface HisMessage {
  readonly text: string;
  readonly at: string;
}

/**
 * When the message came that made it work; `undefined`: the first one did. A fact of the task, for a read carries only the newest notes of its story; a task
 * from before the fact has the line alone.
 */
export const askedAt = (task: Pick<Task, 'history' | 'facts'>): string | undefined =>
  factsOf(task).askedAt ?? factsFromHistory(task.history).askedAt;

/**
 * The task with what the owner wrote since it was made ADDED to its ask, never in place of the first words: "can we delete the old accounts?" and then "yes,
 * go" is about deleting. A name nobody chose is made anew from the last message that has words enough for one.
 */
export const askedLater = (task: Task, later: readonly HisMessage[], limit: number): Task => {
  if (!forFirstMessage(task) || later.length === 0) return task;
  const news = later.map(each => each.text.trim()).filter(text => text !== '' && !task.ask.text.includes(text));
  if (news.length === 0) return task;
  // Too long: the first words and the newest stand, what lies between goes.
  let text = [task.ask.text, ...news].join('\n\n');
  for (let from = 1; text.length > limit && from < news.length; from += 1)
    text = [task.ask.text, ...news.slice(from)].join('\n\n');
  if (text.length > limit) {
    const last = (news.at(-1) ?? '').slice(0, Math.floor(limit / 2));
    text = `${task.ask.text.slice(0, limit - last.length - 2)}\n\n${last}`;
  }
  const naming = news.findLast(each => each.split(/\s+/u).length >= 4);
  const title =
    naming !== undefined && isBornTitle(task.title, task.ask.text)
      ? (deriveTaskTitle(naming) ?? task.title)
      : task.title;
  return { ...task, ask: { ...task.ask, text }, title };
};

export interface HeldReadyPorts {
  readonly focusOf: (ferret: string) => Promise<{ readonly id: TaskId } | null>;
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** `undefined`: the conversation cannot be read now. */
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[] | undefined>;
  /** Stores `next` of the task, as the board's upkeep. */
  readonly write: (id: TaskId, next: (held: Task) => Task | null) => Promise<void>;
  /** A line in the story of the task, by the daemon: from then on it is a task like every other. */
  readonly note: (id: TaskId, text: string, key: string) => Promise<void>;
  /** What the owner wrote to the ferret since the task was made, oldest first. */
  readonly later: (task: Task) => Promise<readonly HisMessage[]>;
  readonly warn: (message: string) => void;
}

/** Takes the task of a plain question out of sight, and brings it back. */
export class HeldReady {
  constructor(private readonly ports: HeldReadyPorts) {}

  /**
   * The end of a turn, or of the ferret. Never rejects. A conversation that cannot be read says nothing: the task is in sight, nothing is written in its story,
   * and the next turn judges everything since the task was made.
   */
  async turnEnded(ferret: string): Promise<void> {
    try {
      const task = await this.taskOf(ferret);
      if (task === undefined) return;
      const came = await this.cameTo(ferret, task).catch((error: unknown) => {
        this.notLookedAt(ferret, error);
        return 'unread' as const;
      });
      if (came === 'answered') {
        if (!isHeldReady(task))
          await this.ports.write(task.id, held => (isUntouched(held) ? { ...held, visibility: 'private' } : null));
        return;
      }
      if (isHeldReady(task)) await this.ports.write(task.id, held => held);
      if (came !== 'worked') return;
      const newest = (await this.ports.later(task).catch(() => [])).at(-1);
      await this.ports.note(
        task.id,
        newest === undefined ? 'work began on it before anybody triaged it' : askedAtNote(newest.at),
        `board.work-began-${task.id}`,
      );
    } catch (error) {
      if (!(error instanceof BoardError)) this.notLookedAt(ferret, error);
    }
  }

  /** Whether the ferret, saying done, only answered a question: then there is no task to speak of. */
  async isPlainAnswer(ferret: string): Promise<boolean> {
    try {
      const task = await this.taskOf(ferret);
      const came = task === undefined ? 'worked' : await this.cameTo(ferret, task);
      return came !== 'worked' && came !== 'unread';
    } catch {
      return false;
    }
  }

  /** The same for a done nobody heard: a conversation that cannot be read is no answer. */
  async wasPlainAnswer(ferret: string): Promise<boolean | 'unread'> {
    const task = await this.taskOf(ferret);
    if (task === undefined) return false;
    const came = await this.cameTo(ferret, task).catch(() => 'unread' as const);
    return came === 'unread' ? came : came !== 'worked';
  }

  private async taskOf(ferret: string): Promise<Task | undefined> {
    const focus = await this.ports.focusOf(ferret);
    const task = focus === null ? undefined : await this.ports.get(focus.id);
    return task !== undefined && isUntouched(task) ? task : undefined;
  }

  private async cameTo(ferret: string, task: Task): Promise<TurnCameTo | 'unread'> {
    const events = await this.ports.tail(ferret, BOARD_CHECK_TAIL);
    return events === undefined ? 'unread' : turnCameTo(sinceThen(events, task.createdAt, BOARD_CHECK_TAIL));
  }

  private notLookedAt(ferret: string, error: unknown): void {
    this.ports.warn(`the task of ${ferret}'s first message was not looked at: ${String(error)}`);
  }
}
