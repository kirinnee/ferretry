/**
 * The spec's wiring (Work wiring E3'): how the spec service, its asks and the topic's fields meet the board's own ports, and
 * what the owner's answer to one of those asks comes to. It lives here and not in `wiring.ts`, which a feature does not grow:
 * `wiring.ts` calls `specWiring` once, hands it the answers it does not know and spreads what it returns.
 *
 * ONE MECHANISM for every answer this consumes. The owner answers an AGENDA on the topic; Asks calls the board's `apply` hook
 * BEFORE it records the answer (and may call it twice for one answer), so the hook only CHECKS — whose answer it is, and that the
 * choice is one the question offered — and writes nothing. The effects are written from the COMMITTED answer (the answers feed,
 * after Asks recorded it), each as one task write (or one topic word) stamped with the answer id: a replay finds what the first
 * write answered before it looks at the task again, so an answer is applied once whoever delivers it and however often.
 */
import type { PlacesApi } from '@ferretry/core-asks/contract';
import {
  type ApplyingAnswer,
  type AsksApiV2,
  AskForbiddenError,
  AskIdSchema,
  isOwner,
} from '@ferretry/core-asks/contract/v2';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { formatTaskRef, type Task, type TaskId } from '../contract/index.ts';
import {
  AUTONOMY_ASK,
  AUTONOMY_OWN,
  AsksSpecAsks,
  SPEC_APPROVE,
  SPEC_CHANGE,
  SPEC_NOT_NOW,
  type SpecDoor,
} from './adapters/spec-asks.ts';
import { AsksSpecTopics } from './adapters/spec-topics.ts';
import { BoardError, BoardUnavailableError } from './lib/board/index.ts';
import {
  SpecService,
  parseAutonomyEntry,
  parseSpecEntry,
  type SpecEffects,
  type SpecRounds,
  type SpecTold,
} from './lib/work/spec-service.ts';
import { asksMergedGreen } from './lib/work/github-moves.ts';
import type { LeadLines } from './lib/work/lead-lines.ts';
import { finishCommand, finishedByHand, finishWords } from './lib/work/finish-line.ts';
import { roundsByHand, startsItsRounds } from './lib/work/rounds-by-hand.ts';
import { noteOf, withParkNote, withYesNote } from './lib/work/owner-note.ts';
import type { WorkHost, WorkPorts } from './lib/work/stage-service.ts';
import type { TellLead } from './tell-lead.ts';
import type { YesStarts } from './yes-starts.ts';

/** What applying one answer came to, in the words `wiring.ts`'s apply hook speaks. */
/** What an answer that came just after the lead's own yes comes to (`AskSourceV2.late`). */
export type SpecLate = 'applied' | { readonly ask: string };

export type SpecApplied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };

export interface SpecWiringPorts {
  readonly ports: WorkPorts;
  readonly host: WorkHost;
  readonly asks: Pick<
    AsksApiV2,
    | 'find'
    | 'show'
    | 'close'
    | 'closeIfRevision'
    | 'readAgenda'
    | 'topicFields'
    | 'readTopic'
    | 'topicEnd'
    | 'setTopicAutonomy'
  >;
  readonly door: SpecDoor;
  /** Whether a ferret can have an item now (the Agenda is on); with it off only the task's page has the question. */
  readonly items?: () => boolean;
  /** Told that the question about a task's plan is over: what the owner reads on the task ends with it. Never rejects. */
  readonly over?: (task: TaskId) => Promise<void>;
  /** Sends a line to the task's ferret, as the owner; absent when Asks cannot. */
  readonly tell: TellLead | undefined;
  /** Whether a line may be sent now: one to a stopped ferret may have to wait. */
  readonly lines: Pick<LeadLines, 'judge'>;
  /** Starts a ferret on an approved task nobody leads. */
  readonly yesStarts?: YesStarts;
  /** Whether the board itself starts approved work (`work.dispatch` is on): the lead is then not asked to do what a helper is started for. */
  readonly dispatching?: () => boolean;
  /** Whether rounds are in use (Loops is on): a make spec they cannot read is refused when it is written. */
  readonly rounds?: SpecRounds;
  /** Whether it is KNOWN that no rounds can run for the task here (nobody else to review it). */
  readonly noRounds?: (task: Task) => Promise<boolean>;
  /** A note on a task by the board, once per `requestId`: where the owner's word is written when no lead can be told. */
  readonly note?: (task: TaskId, text: string, requestId: string) => Promise<void>;
  readonly effects?: SpecEffects;
  /** What other plugins add to a plan and to the line after the owner's yes; absent: nobody adds. */
  readonly places?: Pick<PlacesApi, 'planLines' | 'says'>;
}

const OWNER = { kind: 'owner' } as const;
const SPEC_CHOICES: readonly string[] = [SPEC_APPROVE, SPEC_CHANGE, SPEC_NOT_NOW];
const AUTONOMY_CHOICES: readonly string[] = [AUTONOMY_OWN, AUTONOMY_ASK];

/** The send id of one decision: from the answer's id when it is an answer of the owner's (a replay is the same line), else from the task, the version and the verb. */
const FEED_REQUEST = /^board\.spec-(?:approve|change|park|late)\.(.+)$/u;
const sendIdOf = (told: SpecTold): string => {
  const answered = told.requestId === undefined ? null : FEED_REQUEST.exec(told.requestId);
  return answered?.[1] === undefined
    ? `spec-${told.verb}-${told.task.id}-v${String(told.version)}`
    : `spec-${told.verb === 'park' ? 'park-' : ''}answer-${answered[1]}`;
};

/** What the yes also did to other tasks, and what it left out and why: one sentence, or nothing when the plan touched no other task. */
const fitsLine = (told: SpecTold): string => {
  const fits = told.fits;
  if (fits === undefined) return '';
  const did = fits.done.length === 0 ? '' : ` His yes also: ${fits.done.join('; ')}.`;
  const left = fits.left.length === 0 ? '' : ` Not done: ${fits.left.join('; ')}.`;
  return `${did}${left}`;
};

/**
 * What the task's lead is told: the decision, what other plugins say of it, then what the owner wrote with it: last, so nothing behind it is
 * read as their words.
 */
const leadLine = (
  told: SpecTold,
  said: readonly string[],
  ...how: readonly [boardStarts: boolean, rounds: boolean, noLoop: boolean]
): string => {
  const line = [decisionLine(told, ...how), ...said].join(' ');
  if (told.verb === 'approve') return withYesNote(line, told.note, `version ${String(told.version)}`);
  return told.verb === 'park' ? withParkNote(line, told.note) : line;
};

/** The decision, in one or two plain sentences. */
const decisionLine = (told: SpecTold, boardStarts: boolean, rounds: boolean, noLoop: boolean): string => {
  const ref = formatTaskRef({ id: told.task.id });
  const plan = `the spec of ${ref} (version ${String(told.version)})`;
  if (told.late === true && told.verb === 'approve') return `The owner approved ${plan} as well: go on with it.`;
  if (told.late === true)
    return `The owner wants changes to ${plan}, which came after your yes: ${told.words?.trim() || 'they wrote no words, so ask what to change.'} ${ref} has ended already: make a new task for it.`;
  if (told.verb === 'approve') {
    const also = fitsLine(told);
    // The yes passes a task that waits on another one, and it then stays at its spec: "go on" would be untrue until it is free.
    const blocked = told.waitsFor !== undefined;
    const waitsFor = (told.waitsFor ?? []).map(each => formatTaskRef(each)).join(', ');
    const waiting = waitsFor === '' ? 'something else' : waitsFor;
    if (boardStarts)
      return `${
        blocked
          ? `The owner approved ${plan}: it still waits for ${waiting}, and the board starts it when it is free.`
          : `The owner approved ${plan}: the board starts it.`
      }${also}`;
    // "Go on with it" was read as "build it yourself": the ferret that starts the rounds is told that step.
    if (rounds && startsItsRounds(told.task)) {
      // The owner said yes to a plan that says "no loop": an order to start rounds would undo that word, and rounds cost money.
      const approved = `The owner approved ${plan}${noLoop ? ', with no loop' : ''}`;
      // A plan that says "merged green" is checked by the merge of its pull request: no round reads such a plan.
      const step = asksMergedGreen(told.task.work.spec?.markdown)
        ? `build it yourself, for it needs no rounds. ${finishWords(told.task)}`
        : noLoop
          ? `build it yourself, run its checks, then finish it with ${finishCommand(told.task)} and report.`
          : roundsByHand(told.task);
      return `${
        blocked ? `${approved}: it still waits for ${waiting}. When it is free, ${step}` : `${approved}: now ${step}`
      }${also}`;
    }
    const finish = finishedByHand(told.task, !rounds || noLoop) ? ` ${finishWords(told.task)}` : '';
    return `${
      blocked
        ? `The owner approved ${plan}: it still waits for ${waiting}; go on when it is free.`
        : `The owner approved ${plan}: go on with it.`
    }${finish}${also}`;
  }
  if (told.verb === 'park')
    return `The owner said not now to ${plan}: do not go on with it until the owner asks for it, and put it aside (fy task stage ${told.task.id} parked).`;
  const words = (told.words ?? '').trim();
  return words === ''
    ? `The owner wants changes to ${plan} but wrote no words: ask the owner what to change, then write a new version.`
    : `The owner wants changes to ${plan}: ${/[.!?…]$/u.test(words) ? words : `${words}.`} Write a new version.`;
};

const withoutNote = ({ note: _note, ...rest }: SpecTold): SpecTold => rest;

export function specWiring(wiring: SpecWiringPorts) {
  /** The words the owner's yes gives a lead that starts the rounds, for a plan that was taken with no word of the owner's now. */
  const nextStep = async (task: Task, ferret: string): Promise<string | undefined> => {
    if (wiring.dispatching?.() === true || wiring.rounds?.inUse() !== true) return undefined;
    if (!startsItsRounds(task) || task.owner !== ferret || asksMergedGreen(task.work.spec?.markdown)) return undefined;
    const decision = await wiring.ports.loops?.of(task.id);
    if (decision === undefined || decision === 'unreadable' || decision.loop !== 'yes') return undefined;
    return (await wiring.noRounds?.(task)) === true ? undefined : `Now ${roundsByHand(task)}`;
  };

  /**
   * The owner's word on a plan reaches the task's LEAD once, through Asks' own `tell` (its outbox: one row per send id, kept across restarts,
   * sent until it is taken). A line there speaks as the owner and starts a stopped ferret, so `lines` says first whether it may be sent now. It is written before the answers feed moves its cursor past the answer, and a
   * replay of the same answer is the same send id, so it is never twice and, once the write is done, never none. A lead that cannot be named,
   * or an Asks that cannot tell, is never silent: the word is noted on the task, where the page already says to write the lead a line.
   */
  const told = async (event: SpecTold): Promise<void> => {
    const boardStarts = wiring.dispatching?.() === true;
    // Read now, not when the plan was written. A decision that cannot be read is no "no loop": the line is then as without one.
    const decision = await wiring.ports.loops?.of(event.task.id).catch(() => undefined);
    const noLoop = decision !== undefined && decision !== 'unreadable' && decision.loop === 'no';
    const { waitsFor, ...free } = event;
    const lead = event.task.owner;
    const { id, projectId, work } = event.task;
    const said =
      event.verb === 'approve'
        ? await wiring.places?.says({
            verb: 'approved',
            stage: work.stage,
            task: { kind: 'task', id, project: projectId },
            ferret: lead,
          })
        : undefined;
    const words = (of: SpecTold): string =>
      leadLine(of, said ?? [], boardStarts, wiring.rounds?.inUse() === true, noLoop);
    const line = words(event);
    const { tell } = wiring;
    // A task that still waits on another one is not started by the yes: its page says on what.
    if (event.verb === 'approve' && event.late !== true && !boardStarts && event.waitsFor === undefined)
      if ((await wiring.yesStarts?.(event.task, line, sendIdOf(event), words(withoutNote(event)))) === true)
        // A ferret that is started for it reads the note in its brief: it is not said to that one a second time.
        return;
    if (tell === undefined || !FerretIdSchema.safeParse(lead).success) {
      await wiring.note?.(
        event.task.id,
        `the board could not tell the lead of this task what the owner decided; write it a line: ${line}`.slice(
          0,
          2000,
        ),
        `board.spec-untold.${sendIdOf(event)}`,
      );
      return;
    }
    try {
      const hears = await wiring.lines.judge({
        ...event,
        line,
        nothingToDo: boardStarts,
        sendId: sendIdOf(event),
        ...(waitsFor === undefined || waitsFor.length === 0 ? {} : { onceFree: words(free) }),
      });
      if (hears !== undefined) await tell(hears, line, sendIdOf(event));
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      // An answer of the owner's comes through the feed: it is not finished until the lead is told, and the feed tries it again. A yes typed at
      // the machine is written and cannot be asked again (a second one is "approved already"): the word is noted on the task instead.
      if (FEED_REQUEST.test(event.requestId ?? '')) throw new BoardUnavailableError(`telling ${lead} failed: ${why}`);
      await wiring.note?.(
        event.task.id,
        `the board could not tell ${lead} what the owner decided (${why}); write it a line: ${line}`.slice(0, 2000),
        `board.spec-untold.${sendIdOf(event)}`,
      );
    }
  };
  const service = new SpecService(
    wiring.ports,
    wiring.host,
    new AsksSpecTopics(wiring.asks),
    new AsksSpecAsks(wiring.asks, wiring.door, wiring.items, wiring.over),
    {
      ...wiring.effects,
      told,
      nextStep,
      planLines: async (task, version, markdown) =>
        (await wiring.places?.planLines({
          task: { kind: 'task', id: task.id, project: task.projectId },
          version,
          markdown,
        })) ?? [],
      ...(wiring.rounds === undefined ? {} : { rounds: wiring.rounds }),
    },
  );

  const refused = (refusal: string, kind: 'gone' | 'transient' | 'final'): SpecApplied => ({ refused: refusal, kind });

  /** A write that failed: the answer is stale (a version that moved on), the board was unavailable (try again), or it is the board's verdict. */
  const failed = (error: unknown): SpecApplied => {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof BoardUnavailableError) return refused(message, 'transient');
    if (error instanceof BoardError && (error.code === 'version-conflict' || error.code === 'invalid'))
      return refused(message, 'gone');
    return refused(message, 'final');
  };

  /** What is checked before anything is written, by the hook and the feed alike: whose answer, and whether the choice is one offered. */
  const checked = (answer: ApplyingAnswer, choices: readonly string[], who: string): SpecApplied | undefined => {
    if (!isOwner(answer.by)) return refused(who, 'final');
    const choice = answer.answer.choice;
    return choice !== undefined && choices.includes(choice)
      ? undefined
      : refused('that is not one of the answers this question offers', 'final');
  };

  /**
   * The owner's choice on a spec: Approve says the yes, Change tells the task, Not now tells the task. Each is one task write stamped with
   * the answer id, so the same answer from the hook, the feed or a retry is one write. Before the answer is recorded (the hook) it
   * writes nothing: it only says whether the version is still waiting for a yes.
   */
  const answerSpec = async (
    entry: string,
    answer: ApplyingAnswer,
    committed: boolean,
  ): Promise<SpecApplied | undefined> => {
    const spec = parseSpecEntry(entry);
    if (spec === undefined) return undefined;
    // Any other act of the owner (a dismissal, a done) is not an answer to the question: nothing to apply.
    if (answer.answer.effect !== 'choose') return 'applied';
    const refusal = checked(answer, SPEC_CHOICES, 'only the owner answers a spec’s yes');
    if (refusal !== undefined) return refusal;
    if (!committed)
      return (await service.waitingFor(spec.id, spec.version))
        ? 'applied'
        : refused('that spec version is not waiting for a yes any more, so nothing was moved', 'gone');
    const id: TaskId = spec.id;
    const at = `${answer.answerId}`;
    try {
      const { choice, text } = answer.answer;
      const note = noteOf(text);
      const said = { version: spec.version, ...(note === undefined ? {} : { note }) };
      if (choice === SPEC_APPROVE) await service.approve(id, said, OWNER, `board.spec-approve.${at}`, answer.at);
      else if (choice === SPEC_CHANGE)
        await service.change(id, { version: spec.version, text }, OWNER, `board.spec-change.${at}`, answer.at);
      else await service.park(id, said, OWNER, `board.spec-park.${at}`);
      return 'applied';
    } catch (error) {
      return failed(error);
    }
  };

  /** The owner's word on a topic: written by Asks, which checks the answer is his and the option is one of the two, from the recorded answer. */
  const answerAutonomy = async (
    entry: string,
    answer: ApplyingAnswer,
    committed: boolean,
  ): Promise<SpecApplied | undefined> => {
    const topic = parseAutonomyEntry(entry);
    if (topic === undefined) return undefined;
    if (answer.answer.effect !== 'choose') return 'applied';
    const refusal = checked(answer, AUTONOMY_CHOICES, 'only the owner says how a topic runs');
    if (refusal !== undefined) return refusal;
    const id = AskIdSchema.safeParse(topic);
    if (!id.success || wiring.asks.setTopicAutonomy === undefined)
      return refused('this build cannot record a topic’s word', 'final');
    // Before the answer is recorded there is no proof to write from: the hook only checks, the recorded answer is what is written.
    if (!committed) return 'applied';
    try {
      await wiring.asks.setTopicAutonomy(
        id.data,
        answer.answer.choice === AUTONOMY_OWN ? 'own' : 'ask',
        { answerId: answer.answerId },
        { requestId: `board.autonomy.${answer.answerId}` },
      );
      return 'applied';
    } catch (error) {
      // Asks' own refusal of a proof it does not accept is the board's final word; anything else may clear by itself.
      return refused(
        error instanceof Error ? error.message : String(error),
        error instanceof AskForbiddenError ? 'final' : 'transient',
      );
    }
  };

  return {
    service,
    /** An answer that came just after the lead said yes itself; `undefined`: the entry is no spec's, or nothing is left to do with it. */
    late: async (entry: string, answer: ApplyingAnswer): Promise<SpecLate | undefined> => {
      const spec = parseSpecEntry(entry);
      const { choice, text } = answer.answer;
      if (spec === undefined || choice === undefined || !SPEC_CHOICES.includes(choice)) return undefined;
      const words = noteOf(text);
      return await service.pressedLate(
        spec.id,
        {
          version: spec.version,
          yes: choice === SPEC_APPROVE,
          after: answer.ask,
          ...(words === undefined ? {} : { words }),
        },
        OWNER,
        `board.spec-late.${answer.answerId}`,
        answer.at,
      );
    },
    /** The answers of a spec's question that take the owner's words along. */
    wordsWith: (entry: string): readonly string[] => (parseSpecEntry(entry) === undefined ? [] : SPEC_CHOICES),
    /**
     * An answer to a spec's or a topic's agenda; `undefined` when the entry is neither (the caller goes on to the gates).
     * `committed` says Asks has recorded the answer (the feed): only then is anything written.
     */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<SpecApplied | undefined> =>
      (await answerSpec(entry, answer, committed)) ?? (await answerAutonomy(entry, answer, committed)),
  };
}
