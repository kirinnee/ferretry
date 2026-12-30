/**
 * ONE COMMAND FROM A WISH TO ITS TRIAGED TASK (`fy task triage --new`, `POST /v1/board/triage`): the task is made with the owner's own words
 * and triaged in the same step, so that asking for a triage costs a ferret one command and nothing it has to copy.
 *
 * The words are the owner's: the newest message that may be a wish, or the ones the ferret names, which must stand in a message of
 * the owner's. A ferret nobody wrote to (a schedule started it) makes a task that says so: its ask is the ferret's.
 *
 * An open task that looks like the same thing is named once, before anything is made (`alike-tasks.ts`); with `another`, the reason it is
 * another one, the same command goes through and the reason stands in the task's story.
 */
import {
  type TaskCreateRequestInput,
  CardCreateRequestSchema,
  formatTaskRef,
  MAX_TASK_NOTE_LENGTH,
  type Task,
  type TaskId,
  type TaskResponse,
  type WorkMoveResponse,
  type WorkTriageNewRequest,
  type WorkTriageRequest,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import { askOf, bornTitle, ferretAskSource } from '../board/ferret-tasks.ts';
import { isUntriaged } from '../work/quick-path.ts';
import { alikeTasks, alikeTasksRefusal, type OpenTask, openTaskOf } from './alike-tasks.ts';
import { lastWish, lastWords, mayBeWish, type Sent, standIn } from './owner-messages.ts';

/** Whose words the task holds, as every reader of an ask's source knows it (`taskAskedBy`). */
const OWNERS_MESSAGE = 'owner (message)';

export interface NewTaskPorts {
  readonly create: (
    request: ReturnType<typeof CardCreateRequestSchema.parse>,
    caller: BoardCaller,
    requestId?: string,
    /** Run before anything is made and after a repeat of the request was answered: it refuses by throwing. */
    first?: () => Promise<void>,
  ) => Promise<TaskResponse>;
  readonly triage: (
    id: TaskId,
    request: WorkTriageRequest,
    caller: BoardCaller,
    requestId?: string,
  ) => Promise<WorkMoveResponse>;
  readonly open: (ferret: string) => Promise<readonly Task[]>;
  /** The open tasks of the ferret's project that may be about the same thing. It answers none when it cannot say: work never goes unfiled for it. */
  readonly near: (
    ferret: string,
    made: { readonly title: string; readonly ask: string },
  ) => Promise<readonly OpenTask[]>;
  /** Writes a line in a task's story, as the ferret, once per request id. */
  readonly note: (id: TaskId, text: string, caller: BoardCaller, requestId?: string) => Promise<unknown>;
  readonly sent: (ferret: string) => Promise<readonly Sent[]>;
  /** Everything the owner wrote to the ferret, the message it was started with among it, oldest first. */
  readonly written: (ferret: string) => Promise<readonly string[]>;
}

export class NewTriagedTask {
  constructor(private readonly ports: NewTaskPorts) {}

  async make(request: WorkTriageNewRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse> {
    if (caller.kind !== 'ferret')
      throw new BoardError(
        'invalid',
        'a ferret makes and triages its own task in one step: from a terminal, name the ferret with --session',
      );
    const { ask: named, title, another, ...triage } = request;
    const ask = await this.askFor(caller.ferret, named, title);
    // The command a second time, or a task the Board made of the same message before it was triaged: that one is triaged, no second is made.
    const held = await this.ports.open(caller.ferret);
    const waiting = held.find(
      task => task.owner === caller.ferret && isUntriaged(task) && sameWords(task.ask.text, ask.text),
    );
    const born = bornTitle(ask.text, title);
    const made =
      waiting ??
      (
        await this.ports.create(
          CardCreateRequestSchema.parse({
            kind: 'feature',
            title: born,
            ask,
          } satisfies TaskCreateRequestInput),
          caller,
          requestId === undefined ? undefined : `${requestId}:new`,
          another === undefined
            ? async () => await this.refuseAlike(caller.ferret, { title: born, ask: ask.text }, held)
            : undefined,
        )
      ).card;
    try {
      if (another !== undefined && waiting === undefined)
        await this.ports.note(
          made.id,
          `Why this is a new task: ${another}`.slice(0, MAX_TASK_NOTE_LENGTH),
          caller,
          requestId === undefined ? undefined : `${requestId}:another`,
        );
      return await this.ports.triage(
        made.id,
        { ...triage, ...(title === undefined ? {} : { title }) },
        caller,
        requestId === undefined ? undefined : `${requestId}:triage`,
      );
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      // The task stands and waits: the same command again, or this one, triages it.
      throw new BoardError(
        error.code,
        `${formatTaskRef(made)} is made, but not triaged yet: ${error.message} (go on with \`fy task triage ${made.id} …\`)`,
        error.allowed,
      );
    }
  }

  /** The ferret's own open tasks and the ones the board's search finds: the search may be a moment behind what the ferret just made. */
  private async refuseAlike(
    ferret: string,
    made: { readonly title: string; readonly ask: string },
    held: readonly Task[],
  ): Promise<void> {
    const open = [...(await this.ports.near(ferret, made)), ...held.flatMap(openTaskOf)];
    const alike = alikeTasks(made, open, ferret);
    if (alike.length > 0) throw new BoardError('invalid', alikeTasksRefusal(alike, ferret));
  }

  private async askFor(ferret: string, named: string | undefined, title: string | undefined) {
    const [sent, written] = await Promise.all([this.ports.sent(ferret), this.ports.written(ferret)]);
    const theirs = [...written, ...sent.filter(each => each.byOwner).map(each => each.text)];
    if (named !== undefined && theirs.length > 0) {
      if (!standIn(named, theirs))
        throw new BoardError(
          'invalid',
          'those words are in no message the owner wrote to you: copy three or more of them from the message, or leave --ask out and the newest one is taken',
        );
      return askOf(named, OWNERS_MESSAGE);
    }
    const wish = lastWish(sent)?.text ?? written.findLast(mayBeWish) ?? lastWords(sent)?.text;
    if (wish !== undefined) return askOf(wish, OWNERS_MESSAGE);
    // Nobody wrote to it: what the task is for is in the ferret's own words, and the task says that they are.
    const own = named ?? title;
    if (own === undefined || own.trim() === '')
      throw new BoardError('invalid', 'nobody wrote to this ferret yet: say what the task is for with --ask "<words>"');
    return askOf(own, ferretAskSource(ferret));
  }
}

const sameWords = (one: string, other: string): boolean => standIn(one, [other]) || standIn(other, [one]);
