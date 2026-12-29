/**
 * ONE COMMAND FROM A WISH TO ITS TRIAGED TASK (`fy task triage --new`, `POST /v1/board/triage`): the task is made with the owner's own words
 * and triaged in the same step, so that asking for a triage costs a ferret one command and nothing it has to copy.
 *
 * The words are the owner's: the newest message that may be a wish, or the ones the ferret names, which must stand in a message of
 * the owner's. A ferret nobody wrote to (a schedule started it) makes a task that says so: its ask is the ferret's.
 */
import {
  type TaskCreateRequestInput,
  CardCreateRequestSchema,
  formatTaskRef,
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
import { lastWish, lastWords, mayBeWish, type Sent, standIn } from './owner-messages.ts';

/** Whose words the task holds, as every reader of an ask's source knows it (`taskAskedBy`). */
const OWNERS_MESSAGE = 'owner (message)';

export interface NewTaskPorts {
  readonly create: (
    request: ReturnType<typeof CardCreateRequestSchema.parse>,
    caller: BoardCaller,
    requestId?: string,
  ) => Promise<TaskResponse>;
  readonly triage: (
    id: TaskId,
    request: WorkTriageRequest,
    caller: BoardCaller,
    requestId?: string,
  ) => Promise<WorkMoveResponse>;
  readonly open: (ferret: string) => Promise<readonly Task[]>;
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
    const { ask: named, title, ...triage } = request;
    const ask = await this.askFor(caller.ferret, named, title);
    // The command a second time, or a task the Board made of the same message before it was triaged: that one is triaged, no second is made.
    const waiting = (await this.ports.open(caller.ferret)).find(
      task => task.owner === caller.ferret && isUntriaged(task) && sameWords(task.ask.text, ask.text),
    );
    const made =
      waiting ??
      (
        await this.ports.create(
          CardCreateRequestSchema.parse({
            kind: 'feature',
            title: bornTitle(ask.text, title),
            ask,
          } satisfies TaskCreateRequestInput),
          caller,
          requestId === undefined ? undefined : `${requestId}:new`,
        )
      ).card;
    try {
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
