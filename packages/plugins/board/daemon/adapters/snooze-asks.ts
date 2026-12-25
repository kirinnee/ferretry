/**
 * THE ONE QUESTION A SNOOZE MAY PUT TO THE OWNER: nothing a task waits for can come any more, and no live ferret holds it. It is one
 * agenda per snooze (its raise key names the task and the moment the snooze was set), so a restart or a second look never asks twice.
 *
 * The owner's answer is applied as every answer the Board takes (`spec-wiring.ts`): the hook before it is recorded only checks, and the
 * recorded answer writes once, stamped with the answer's id.
 */
import { createHash } from 'node:crypto';
import { type ApplyingAnswer, type AsksApiV2, AskIdSchema, clipAtWord, isOwner } from '@ferretry/core-asks/contract/v2';
import {
  type AskRef,
  type BoardProjectId,
  CardIdSchema,
  formatTaskRef,
  type SnoozeEnd,
  snoozeEndWords,
  snoozeWhy,
  type Task,
  type TaskActionRequest,
  type TaskId,
  type WorkSnooze,
} from '../../contract/index.ts';
import { BoardError, BoardUnavailableError } from '../lib/board/errors.ts';
import { allRows, boardKeyOf, entryOfKey } from './asks.ts';

const WAKE = 'wake';
const DROP = 'drop';
const LEAVE = 'leave';
const CHOICES: readonly string[] = [WAKE, DROP, LEAVE];

/** What the task waited for, after "It waited for". */
const waitedFor = (end: SnoozeEnd): string => {
  if (end.kind === 'merged') return `pull request ${String(end.number)} to merge`;
  if (end.kind === 'done') return `&${end.task} to be done`;
  return snoozeEndWords(end);
};

const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;

const entryOf = (task: TaskId, since: string): string => `snooze:${task}:${since}`;
const ENTRY = /^snooze:([^:]+):(.+)$/u;

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

export interface SnoozeAsksPorts {
  readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'show' | 'close'>;
  /** The project's standing approvals topic: where a question goes whose task came from no topic. */
  readonly standing: (project: BoardProjectId) => Promise<AskRef | undefined>;
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** Acts on a task as the owner, once per request id. */
  readonly act: (id: TaskId, request: TaskActionRequest, requestId: string) => Promise<unknown>;
}

type Applied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };

export class SnoozeAsks {
  constructor(private readonly ports: SnoozeAsksPorts) {}

  /** Asks what becomes of the task. `false`: there is nowhere to ask, so nobody was told. */
  async raise(task: Task, snooze: WorkSnooze, reasons: readonly string[]): Promise<boolean> {
    const topic = task.work.topic ?? (await this.ports.standing(task.projectId));
    if (topic === undefined || this.ports.asks.raiseAgenda === undefined) return false;
    const ref = formatTaskRef(task);
    const happened = `It waited for ${snooze.ends.map(waitedFor).join(' or for ')}. ${reasons.map(sentence).join(' ')}`;
    const key = boardKeyOf(entryOf(task.id, snooze.since));
    await this.ports.asks.raiseAgenda(
      {
        agenda: {
          title: `What becomes of ${clipAtWord(task.title, 33)}`,
          topic: AskIdSchema.parse(topic.id),
          premise: clipAtWord(happened, 280),
          context: [`Task: ${ref} ${task.title}`, happened, `${snoozeWhy(snooze)}.`].join('\n'),
          whereWeAre: `Nobody works on ${ref}, and it does not wake by itself.`,
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  { id: WAKE, label: 'Wake it', detail: 'It is work to do again, from now on.' },
                  { id: DROP, label: 'Drop it', detail: 'It ends, and nobody works on it.' },
                  { id: LEAVE, label: 'Leave it asleep', detail: 'It sleeps on, and you are not asked again.' },
                ],
                // A choice must recommend one: the press that changes nothing, as the reason does not say whether the task is still wanted.
                recommended: LEAVE,
                why: 'It changes nothing. What happened does not say whether you still want this task.',
              },
              after: `No answer: it stays asleep, nothing is lost. For another time, say it to any ferret: “snooze ${ref} until Monday”.`,
            },
          ],
          links: { tasks: [task.id], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: requestIdOf('snooze', key), raiseKey: key },
    );
    return true;
  }

  /** The questions still open, by task, with the start of the snooze each is about. */
  async open(): Promise<ReadonlyMap<TaskId, string>> {
    const rows = await allRows(this.ports.asks, { keyPrefix: boardKeyOf('snooze:'), state: ['open'] });
    const found = new Map<TaskId, string>();
    // A row of the list has no key: the few that match are read in full.
    for (const row of rows) {
      const named = ENTRY.exec(entryOfKey((await this.ports.asks.show(row.id))?.raiseKey ?? ''));
      if (named?.[1] !== undefined && named[2] !== undefined) found.set(named[1], named[2]);
    }
    return found;
  }

  /** The question is over: the task woke, was put off again or ended without the owner's answer. */
  async settle(task: TaskId, since: string): Promise<void> {
    const open = await this.ports.asks.find({ key: boardKeyOf(entryOf(task, since)), state: ['open'] });
    for (const ask of open.rows)
      await this.ports.asks.close(ask.id, { reason: 'superseded' }, { requestId: requestIdOf('snooze-close', ask.id) });
  }

  /** The owner's answer; `undefined` when the entry is not a snooze's. */
  async apply(entry: string, answer: ApplyingAnswer, committed: boolean): Promise<Applied | undefined> {
    const named = ENTRY.exec(entry);
    const id = CardIdSchema.safeParse(named?.[1]);
    if (named === null || !id.success) return undefined;
    if (answer.answer.effect !== 'choose') return 'applied';
    if (!isOwner(answer.by)) return { refused: 'only the owner says what becomes of this task', kind: 'final' };
    const { choice } = answer.answer;
    if (choice === undefined || !CHOICES.includes(choice))
      return { refused: 'that is not one of the answers this question offers', kind: 'final' };
    if (!committed) {
      const now = (await this.ports.get(id.data))?.work.snooze?.since;
      return now === named[2]
        ? 'applied'
        : { refused: 'the task does not sleep on that wait any more, so nothing was changed', kind: 'gone' };
    }
    if (choice === LEAVE) return 'applied';
    const reason = 'the owner’s answer: what it waited for can no longer happen';
    try {
      await this.ports.act(
        id.data,
        choice === WAKE ? { action: 'wake', reason } : { action: 'drop', reason },
        `board.snooze-${choice}.${answer.answerId}`,
      );
      return 'applied';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof BoardUnavailableError) return { refused: message, kind: 'transient' };
      return { refused: message, kind: error instanceof BoardError && error.code === 'invalid' ? 'gone' : 'final' };
    }
  }
}
