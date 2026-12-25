/**
 * THE TINY TASK: how `tiny-service.ts` meets the board's ports (docs/board.md "A tiny task is judged by its real change"). The change is
 * read by the same reader, and the owner's item is the same kind of item, as for work no review can run for (`unreviewed-wiring.ts`).
 */
import { type ApplyingAnswer, isOwner } from '@ferretry/core-asks/contract/v2';
import type { Task, TaskId, TaskRef, WorkStageRequest } from '../contract/index.ts';
import { type AlertAbout, type BoardCaller, mutatingWork, type TranscriptEvent } from './lib/board/index.ts';
import { plural, type RealChange } from './lib/work/real-change.ts';
import type { WorkHost, WorkPorts } from './lib/work/stage-service.ts';
import { type TinyApplied, type TinyItem, TinyService } from './lib/work/tiny-service.ts';
import { type PlanWords, sizeWords } from './lib/work/tiny-change.ts';
import type { UnreviewedAsks } from './adapters/unreviewed-asks.ts';
import { changeNote, changeWords, inWords } from './unreviewed-wiring.ts';

const GOT_IT = 'got-it';
const REVIEW = 'review';
/** The most transcript events looked through for an edit, asked only when git cannot say what changed. */
const EDIT_TAIL = 400;

/** `tiny:<task>:<newest commit>`: one item for what the owner was shown; more work after it is another question. */
const TINY = 'tiny:';
const entryOf = (id: TaskId, newest: string): string => `${TINY}${id}:${newest}`;
const ENTRY = /^tiny:([A-Za-z0-9]+):([0-9a-z]+)$/u;
const parseEntry = (entry: string): { readonly task: TaskId; readonly newest: string } | undefined => {
  const [, id, newest] = ENTRY.exec(entry) ?? [];
  return id === undefined || newest === undefined ? undefined : { task: id as TaskId, newest };
};

export interface TinyNeeds {
  readonly ports: WorkPorts;
  readonly host: WorkHost;
  /** The one kind of item about work nobody else has looked at, and the topic it stands on. */
  readonly asks: Pick<UnreviewedAsks, 'raise' | 'state' | 'openUnder'>;
  readonly topicOf: (task: Task) => Promise<string>;
  readonly change: (task: Task) => Promise<RealChange>;
  readonly focusOf: (ferret: string) => Promise<TaskRef | null>;
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[]>;
  readonly send: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<void>;
  readonly move: (id: TaskId, request: WorkStageRequest, caller: BoardCaller) => Promise<unknown>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  readonly plan: (task: Task) => Promise<PlanWords>;
  readonly rounds: (task: Task) => Promise<boolean>;
  readonly warn: (message: string) => void;
}

/** The change in one sentence. With no commit of it, the ferret said that none of the files lying there is its own: the owner reads that as said, not as checked. */
const sizeSentence = (change: TinyItem['change']): string => {
  if (change === undefined) return 'Nobody can say what changed: its folder has no git';
  if (change.files.length > 0) return sizeWords(change.files);
  if (change.uncommitted.length === 0) return 'Its ferret says it changed no file, and no commit of it was found';
  return `Its ferret says it changed nothing; ${plural(change.uncommitted.length, 'file')} in its folder ${change.uncommitted.length === 1 ? 'is' : 'are'} not committed`;
};

/** The item: what changed, that nobody else looked, and the presses. */
export const itemOf = ({ task, change, review }: TinyItem) => {
  // No file of it was seen: then nothing speaks for a Got it but the ferret, there is nothing to review, and it is the one press.
  const seen = change !== undefined && change.files.length > 0;
  return {
    task,
    about: 'Small change done',
    premise: `${sizeSentence(change)}. ${seen ? '' : 'Only its ferret’s word stands for this. '}Nobody else looked at it.`,
    context: change === undefined ? '' : changeWords(change),
    whereWeAre: `${inWords(task)} is built.`,
    presses: [
      { id: GOT_IT, label: 'Got it', detail: 'The task is done.' },
      ...(review && seen
        ? [
            {
              id: REVIEW,
              label: 'Have it reviewed',
              detail: 'It then writes a short plan for your yes, and somebody else builds and checks it.',
            },
          ]
        : []),
    ],
    recommended: GOT_IT,
    why: seen ? 'It is a small change to files that are easy to put right.' : 'Only its ferret’s word stands for this.',
    after: 'Got it finishes the task.',
  };
};

export function tinyWiring(needs: TinyNeeds) {
  const service = new TinyService({
    work: needs.ports,
    host: needs.host,
    change: needs.change,
    edited: async (ferret, since) => {
      // Its own tool calls only: a user message in between would cut the look at the last turn.
      const calls = (await needs.tail(ferret, EDIT_TAIL)).filter(
        event => event.kind === 'tool-call' && !(Date.parse(event.timestamp ?? '') < Date.parse(since)),
      );
      return mutatingWork(calls, 'fy').some(seen => seen !== 'fy new');
    },
    focusOf: needs.focusOf,
    item: {
      raise: async (newest, item) => {
        const names = item.change === undefined ? undefined : changeNote(item.change);
        if (names !== undefined) await needs.note(item.task.id, names, `board.names.${entryOf(item.task.id, newest)}`);
        await needs.asks.raise(entryOf(item.task.id, newest), {
          ...itemOf(item),
          topic: await needs.topicOf(item.task),
        });
      },
      state: async (id, newest) => await needs.asks.state(entryOf(id, newest)),
      open: async id =>
        (await needs.asks.openUnder(id === undefined ? TINY : `${TINY}${id}:`)).flatMap(item => {
          const asked = parseEntry(item.entry);
          return asked === undefined ? [] : [{ ...asked, close: item.close }];
        }),
    },
    say: async (ferret, text, key, about) => {
      await needs
        .send(ferret, text, key, about)
        .catch((error: unknown) => needs.warn(`${ferret} could not be told about its tiny task: ${String(error)}`));
    },
    tell: async (task, text, key) =>
      await needs.send(task.assignee ?? task.owner, text, key, { task: task.id, start: true }),
    note: needs.note,
    noteDone: async (id, ferret, message) =>
      await needs.note(
        id,
        message === undefined || message.trim() === '' ? `${ferret} says it is done` : `done: ${message}`,
        `board.tiny-done.${id}.${needs.ports.clock.now()}`,
      ),
    move: needs.move,
    plan: needs.plan,
    rounds: needs.rounds,
    warn: needs.warn,
  });
  return {
    around: service.around.bind(service),
    done: service.done.bind(service),
    turnEnded: service.turnEnded.bind(service),
    tidy: service.tidy.bind(service),
    /** An answer to a tiny task's item; `undefined` when the entry is another's. Before it is recorded it is only checked. */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<TinyApplied | undefined> => {
      const asked = parseEntry(entry);
      if (asked === undefined) return undefined;
      const { effect, text } = answer.answer;
      // The item with one press is a plain Got it: its answer is "done", with no choice in it.
      if (effect !== 'choose' && effect !== 'done') {
        if (committed && effect !== 'dismiss' && text !== undefined)
          await service.wrote(asked.task, text, answer.answerId);
        return 'applied';
      }
      if (!isOwner(answer.by)) return { refused: 'only the owner answers this', kind: 'final' };
      const choice = effect === 'done' ? GOT_IT : answer.answer.choice;
      if (choice !== GOT_IT && choice !== REVIEW)
        return { refused: 'that is not one of the answers this question offers', kind: 'final' };
      return await service.answered(asked, choice, answer.answerId, committed);
    },
  };
}
