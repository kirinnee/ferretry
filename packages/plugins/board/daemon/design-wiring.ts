/**
 * The designs' wiring: the store, the owner's item, the lines to the task's ferret, and what the owner's answer comes to. As with a spec
 * (`spec-wiring.ts`), the hook that runs before Asks records an answer only CHECKS; everything is written from the recorded answer, once.
 */
import { type ApplyingAnswer, type AsksApiV2, isOwner } from '@ferretry/core-asks/contract/v2';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { DesignsDbFile } from '../contract/designs-db.ts';
import { type DesignPage, formatTaskRef, MAX_HELD_LINE, type Task, type TaskId } from '../contract/index.ts';
import type { BoardDoor } from './board-door.ts';
import { AsksDesignAsks } from './adapters/design-asks.ts';
import { SPEC_APPROVE, SPEC_CHANGE, SPEC_NOT_NOW } from './adapters/spec-asks.ts';
import { SqliteDesignStore } from './adapters/store/design-store.ts';
import { lazyBoardDb } from './adapters/store/lazy-db.ts';
import { type BoardCaller, BoardError, BoardUnavailableError } from './lib/board/index.ts';
import type { SerialRun } from './lib/projects/serial.ts';
import { commentLines } from './lib/work/design-comment-rules.ts';
import { DesignComments } from './lib/work/design-comments.ts';
import type { DesignHeard, DesignStore, DesignTold } from './lib/work/design-ports.ts';
import { namePages, parseDesignEntry } from './lib/work/design-rules.ts';
import { DesignService } from './lib/work/design-service.ts';
import type { LeadLines } from './lib/work/lead-lines.ts';
import { noteOf, withYesNote } from './lib/work/owner-note.ts';
import type { SpecService } from './lib/work/spec-service.ts';
import type { WorkHost, WorkPorts, WorkService } from './lib/work/stage-service.ts';
import type { SpecApplied, SpecLate } from './spec-wiring.ts';
import type { TellLead } from './tell-lead.ts';
import type { YesStarts } from './yes-starts.ts';

export const DESIGNS_DB_WORKER_URL = new URL('./adapters/store/designs-db.worker.ts', import.meta.url);

/** The designs of this machine. Opened by the first look at one, closed with the daemon. */
export const designStoreOf = (
  kernel: Pick<KernelPorts, 'workers' | 'clock' | 'state' | 'ids' | 'lifecycle'>,
  serial: SerialRun,
): DesignStore => {
  const db = lazyBoardDb({
    workers: kernel.workers,
    clock: kernel.clock,
    file: { url: DESIGNS_DB_WORKER_URL, def: DesignsDbFile },
  });
  kernel.lifecycle.onStop(async () => await db.close());
  return new SqliteDesignStore({ db, state: kernel.state, serial, mint: () => kernel.ids.mint('design') });
};

export interface DesignWiringPorts {
  readonly designs: DesignStore;
  readonly ports: WorkPorts;
  readonly host: WorkHost;
  readonly spec: Pick<SpecService, 'judgeDesign' | 'requireMaySayDesign' | 'topicOf'>;
  readonly work: Pick<WorkService, 'move' | 'discoveryHolds'>;
  readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'close' | 'closeIfRevision' | 'readAgenda'>;
  readonly door: Pick<BoardDoor, 'raise'>;
  /** Whether a ferret can have an item now (the Agenda is on); with it off only the task's page has the question. */
  readonly items?: () => boolean;
  /** Told that the question about a task's design is over: what the owner reads on the task ends with it. Never rejects. */
  readonly over?: (task: TaskId) => Promise<void>;
  readonly tell: TellLead | undefined;
  readonly lines: Pick<LeadLines, 'judge'>;
  /** Starts a ferret on a task nobody leads, whose spec is next. */
  readonly yesStarts?: YesStarts;
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  readonly warn: (message: string) => void;
  readonly mint: () => string;
}

const OWNER = { kind: 'owner' } as const;
const CHOICES: readonly string[] = [SPEC_APPROVE, SPEC_CHANGE, SPEC_NOT_NOW];
const FEED_REQUEST = /^board\.design-(?:approve|change|park)\.(.+)$/u;

/** The answer's own id names its line, so the same answer again is the same line. `design-` also says that its version is no spec's. */
const sendIdOf = (told: DesignTold): string => {
  const answered = told.requestId === undefined ? null : FEED_REQUEST.exec(told.requestId);
  if (told.verb === 'comments') return `design-comments-${told.task.id}-${told.requestId ?? ''}`;
  return answered?.[1] === undefined
    ? `design-${told.verb}-${told.task.id}-v${String(told.version)}`
    : `design-${told.verb === 'park' ? 'park-' : ''}answer-${answered[1]}`;
};

const sentence = (words: string): string => (/[.!?…]$/u.test(words) ? words : `${words}.`);

/** What the task's ferret is told: one or two plain sentences, then the comments that come with them. */
export const designLine = (told: DesignTold): string => {
  const comments = told.comments ?? [];
  const said = told.verb === 'comments' ? commentsHead(told) : answerLine(told);
  // Last, after the comments, and never cut for them.
  const note = withYesNote('', told.note, `version ${String(told.version)}`);
  const left = told.open ?? 0;
  const open =
    left === 0
      ? ''
      : ` ${left === 1 ? 'A comment they sent before still waits' : `${String(left)} comments they sent before still wait`} for your answer: fy task comments ${told.task.id}`;
  if (comments.length === 0) return `${said}${open}${note}`;
  const head =
    told.verb === 'comments'
      ? said
      : `${said} ${comments.length === 1 ? 'They wrote a comment' : `They wrote ${String(comments.length)} comments`} on its pages.${open}`;
  return `${head}\n${commentLines(told.task.id, comments, MAX_HELD_LINE - head.length - note.length - 1)}${note}`;
};

const commentsHead = ({ task, version, comments = [] }: DesignTold): string =>
  `The owner wrote ${comments.length === 1 ? 'a comment' : `${String(comments.length)} comments`} on the design of ${formatTaskRef(task)} (version ${String(version)}). What shall change comes in the next version:`;

const answerLine = (told: DesignTold): string => {
  const { id } = told.task;
  const ref = formatTaskRef({ id });
  const design = `the design of ${ref} (version ${String(told.version)})`;
  const done = told.task.work.stage === 'done';
  if (told.verb === 'park' && done)
    return `The owner does not decide on ${design} now: ${told.later === true ? 'the version before it counts, ' : ''}${ref} stays done, and there is nothing to do.`;
  if (told.verb === 'park')
    return told.later === true
      ? `The owner does not decide on ${design} now: the version before it counts, go on with that one.`
      : `The owner said not now to ${design}: do not go on with it until the owner asks for it, and put it aside (fy task stage ${id} parked).`;
  if (told.verb === 'approve') {
    if (told.late === true) return `The owner approved ${design} as well: go on with your work.`;
    if (told.later === true)
      return `The owner approved ${design}: it counts from now on. Look at what the spec of ${ref} says about the changed pages, and change it where it no longer fits.`;
    if (told.holds !== undefined)
      return `The owner approved ${design}, but ${ref} could not go on by itself: ${sentence(told.holds)} Settle that, then go on.`;
    if (told.task.work.kind === 'find-out')
      return `The owner approved ${design}: it is the result, and the task is done.`;
    return `The owner approved ${design}: now write the spec from it (fy task spec ${id} --file <file>). ${namePages(id)}`;
  }
  const words = (told.words ?? '').trim();
  const again = `hand over a new version (fy task design ${id} --from <folder>).`;
  // A design is taken only from a task at its Discovery: the way out of Done is said with the wish, not first in a refusal. Behind the rest: the chat
  // knows the owner's words by what stands after them.
  const first = done
    ? ` ${ref} is done: take it out of Done first (fy task stage ${id} ${told.task.work.kind === 'find-out' ? 'work' : 'discovery'} --reason "<why>").`
    : '';
  return words === ''
    ? `The owner wants changes to ${design} but wrote no words: ask what to change, then ${again}${first}`
    : `The owner wants changes to ${design}: ${sentence(words)} Find out what that needs, then ${again}${first}`;
};

export function designWiring(wiring: DesignWiringPorts) {
  const told = async (event: DesignTold): Promise<DesignHeard> => {
    const line = designLine(event);
    const sendId = sendIdOf(event);
    const lead = event.task.owner;
    const kept = async (why: string): Promise<DesignHeard> => {
      await wiring.note(
        event.task.id,
        `the board could not tell the lead of this task what the owner decided${why}; write it a line: ${line}`.slice(
          0,
          2000,
        ),
        `board.design-untold.${sendId}`,
      );
      return 'noted';
    };
    // A design that is the result, one that came later, and a task that could not go on have nothing to start.
    const goesOn =
      event.verb === 'approve' &&
      event.later !== true &&
      event.holds === undefined &&
      event.task.work.kind !== 'find-out';
    // A ferret that is started for it reads the note in its brief: it is not said to that one a second time.
    const { note: _note, ...bare } = event;
    const started = designLine(bare);
    if (goesOn && (await wiring.yesStarts?.(event.task, line, sendId, started)) === true) return 'told';
    if (wiring.tell === undefined || !FerretIdSchema.safeParse(lead).success) return await kept('');
    try {
      const said = {
        task: event.task,
        version: event.version,
        line,
        sendId,
        // The design of a job that only finds out is its result: the task is done with the yes. A "not now" to a later design leaves the one before it standing.
        nothingToDo:
          event.verb === 'approve'
            ? event.task.work.kind === 'find-out'
            : event.verb === 'park' && (event.later === true || event.task.work.stage === 'done'),
        // A comment asks for something to change, so it waits and is sent as such an answer does.
        verb: event.verb === 'comments' ? ('change' as const) : event.verb,
        ...(event.answeredAt === undefined ? {} : { answeredAt: event.answeredAt }),
        ...(event.verb === 'comments'
          ? {
              joins: `The owner also wrote comments on the design of ${formatTaskRef(event.task)}: fy task comments ${event.task.id}`,
            }
          : {}),
      };
      const hears = await wiring.lines.judge(said);
      if (hears === undefined) return 'waits';
      await wiring.tell(hears, line, sendId);
      return 'told';
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      // An answer that comes through the feed is not finished until the ferret is told: the feed tries it again.
      if (FEED_REQUEST.test(event.requestId ?? '')) throw new BoardUnavailableError(`telling ${lead} failed: ${why}`);
      return await kept(` (${why})`);
    }
  };

  const comments = new DesignComments({
    work: wiring.ports,
    host: wiring.host,
    designs: wiring.designs,
    told,
    mint: wiring.mint,
  });
  const service = new DesignService({
    comments,
    work: wiring.ports,
    host: wiring.host,
    designs: wiring.designs,
    approvals: {
      judge: async (task, pages, text, newDecisions) =>
        await wiring.spec.judgeDesign(task, textsOf(pages, text), newDecisions),
      requireMaySay: async (task, judged, caller) => await wiring.spec.requireMaySayDesign(task, judged, caller),
      topicOf: async task => await wiring.spec.topicOf(task),
    },
    asks: new AsksDesignAsks(wiring.asks, wiring.door, wiring.items, wiring.over),
    move: async (task: Task, to, caller: BoardCaller, requestId) => {
      await wiring.work.move(
        task.id,
        {
          stage: to,
          reason: 'its design is approved',
          ...(to === 'spec' ? { discovery: { settle: [], add: [], outcome: { outcome: 'clear' as const } } } : {}),
        },
        caller,
        `${requestId}.${to}`,
      );
    },
    holds: async task => await wiring.work.discoveryHolds(task),
    told,
    warn: wiring.warn,
    mint: wiring.mint,
  });

  const refused = (refusal: string, kind: 'gone' | 'transient' | 'final'): SpecApplied => ({ refused: refusal, kind });

  return {
    service,
    comments,
    /** An answer that came just after the lead said yes itself (`AskSourceV2.late`); `undefined` for any other entry. */
    late: async (entry: string, answer: ApplyingAnswer): Promise<SpecLate | undefined> => {
      const design = parseDesignEntry(entry);
      const { choice, text } = answer.answer;
      if (design === undefined || choice === undefined || !CHOICES.includes(choice)) return undefined;
      if (choice === SPEC_APPROVE) {
        const words = noteOf(text);
        const request = { version: design.version, ...(words === undefined ? {} : { words }) };
        const press = `board.design-approve.${answer.answerId}`;
        return await service.approvedLate(design.id, request, OWNER, press, answer.at);
      }
      const ask = await service.pressedLate(design.id, design.version, OWNER);
      return ask === undefined ? undefined : { ask };
    },
    /** The answers of a design's question that take the owner's words along: "Not now" writes nothing on the task, so it has no place for them. */
    wordsWith: (entry: string): readonly string[] =>
      parseDesignEntry(entry) === undefined ? [] : [SPEC_APPROVE, SPEC_CHANGE],
    /** An answer to a design's item; `undefined` for any other entry. `committed`: Asks has recorded it, so now it is written. */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<SpecApplied | undefined> => {
      const design = parseDesignEntry(entry);
      if (design === undefined) return undefined;
      // Any other act of the owner (a dismissal, a done) is no answer to the question: nothing to apply.
      if (answer.answer.effect !== 'choose') return 'applied';
      if (!isOwner(answer.by)) return refused('only the owner answers a design’s yes', 'final');
      const { choice, text } = answer.answer;
      if (choice === undefined || !CHOICES.includes(choice))
        return refused('that is not one of the answers this question offers', 'final');
      const { id, version } = design;
      try {
        if (!committed) {
          if (choice === SPEC_APPROVE && (await service.waitingFor(id, version)))
            await service.requireWhole(id, version);
          return (await service.waitingFor(id, version))
            ? 'applied'
            : refused('that version of the design does not wait for a yes any more, so nothing was moved', 'gone');
        }
        const at = answer.answerId;
        const note = noteOf(text);
        if (choice === SPEC_APPROVE)
          await service.approve(
            id,
            { version, ...(note === undefined ? {} : { note }) },
            OWNER,
            `board.design-approve.${at}`,
            answer.at,
          );
        else if (choice === SPEC_CHANGE)
          await service.change(id, version, text ?? '', OWNER, `board.design-change.${at}`, answer.at);
        else await service.park(id, version, OWNER, `board.design-park.${at}`);
        return 'applied';
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof BoardUnavailableError) return refused(message, 'transient');
        return refused(
          message,
          error instanceof BoardError && (error.code === 'version-conflict' || error.code === 'invalid')
            ? 'gone'
            : 'final',
        );
      }
    },
  };
}

async function* textsOf(
  pages: readonly DesignPage[],
  text: (page: DesignPage) => Promise<string>,
): AsyncGenerator<string> {
  for (const page of pages) yield await text(page);
}
