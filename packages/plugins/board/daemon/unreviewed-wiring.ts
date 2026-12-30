/**
 * WORK NOBODY ELSE HAS LOOKED AT: how the rules about it meet the board's ports (docs/board.md "No review can run here"). It lives
 * here and not in `wiring.ts`, which a feature does not grow: `wiring.ts` makes the reader and the reason, calls this once and hands
 * it the ferrets' moves, dones and the owner's answers.
 */
import { type ApplyingAnswer, AskIdSchema, type AsksApiV2, clipAtWord, isOwner } from '@ferretry/core-asks/contract/v2';
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  type BoardProjectId,
  formatTaskRef,
  MAX_TASK_NOTE_LENGTH,
  type RoundRolesSource,
  type Task,
  type TaskId,
  type WorkStageRequest,
} from '../contract/index.ts';
import { GitChangeRead } from './adapters/change-read.ts';
import { AsksSpecTopics } from './adapters/spec-topics.ts';
import { UnreviewedAsks } from './adapters/unreviewed-asks.ts';
import type { AlertAbout, BoardCaller } from './lib/board/index.ts';
import {
  ACCEPT,
  asksAgainWords,
  endOf,
  type ItemApplied,
  LEAVE_OPEN,
  type NoReviewItems,
  NoReviewService,
  parseNoReviewEntry,
  REVIEW_IT,
} from './lib/work/no-review-service.ts';
import { roundsHere } from './lib/work/no-rounds.ts';
import { named, plural, type RealChange, shortSha } from './lib/work/real-change.ts';
import { fourAtTheEnd } from './lib/work/never-tiny.ts';
import { quickDoneOwed } from './lib/work/quick-path.ts';
import { isFinished, standsAt } from './lib/work/step-back.ts';
import { NO_ROUNDS_REASON, type NoRoundsWhy, type ReviewStanding } from './lib/work/review-gate.ts';

type Ferrets = Pick<FerretsApi, 'get' | 'workFolder'>;

/** The real change of a task in its holder's folder: since `from`, else since the task was made, or since the holder was, whichever came later. `counted`: with the lines of what is not committed. */
export const changeOf = (kernel: Pick<KernelPorts, 'spawn' | 'roots'>, ferrets: Ferrets, counted = false) => {
  const reader = new GitChangeRead(kernel.spawn);
  return async (task: Task, from?: string): Promise<RealChange> => {
    try {
      const holder = FerretIdSchema.safeParse(task.assignee ?? task.owner);
      const [ferret, place] = holder.success
        ? await Promise.all([ferrets.get(holder.data), ferrets.workFolder(holder.data)])
        : [];
      if (ferret === undefined || place === undefined)
        return { kind: 'unread', lacks: 'folder', why: 'its folder cannot be found' };
      const since =
        from ?? (Date.parse(ferret.createdAt) > Date.parse(task.createdAt) ? ferret.createdAt : task.createdAt);
      return await reader.read(
        place.folder,
        since,
        task.links.commits,
        kernel.roots.root('work', { ferret: ferret.id }),
        counted,
      );
    } catch (error) {
      return { kind: 'later', why: error instanceof Error ? error.message : String(error) };
    }
  };
};

/** How the owner gets reviews here, for each reason there are none. */
const HOW_TO_GET_REVIEWS: Readonly<Record<NoRoundsWhy, string>> = {
  'no-plan': 'Have it reviewed: you get a short plan for your yes first, because the reviewers check against it.',
  'one-runtime': 'To get reviews here, add a second runtime in Settings.',
  'no-git': 'To get reviews here, the folder has to be a git repository.',
  'empty-part': 'The work of the tasks it was split into is reviewed there, on its own.',
};

/** Why no review can run, for the owner. An empty part is only as empty as this folder and the task's links show. */
const WHY: Readonly<Record<NoRoundsWhy, string>> = {
  ...NO_ROUNDS_REASON,
  'no-plan': 'it has no plan with your yes, so there is nothing to review it against',
  'empty-part': 'no commit was found for its own part of the plan',
};

/** How an item names its task: by its title, on one line (the item's own title may have cut it short). */
export const inWords = (task: Pick<Task, 'title'>): string => `“${clipAtWord(task.title, 100)}”`;

/** The owner reads the risk of what nobody checked; a low one is not worth a line. */
const riskWords = (task: Task): string => {
  const risk = task.work.triage?.risk;
  return risk === undefined || risk.level === 'low'
    ? ''
    : `Risk by its triage: ${[risk.level, ...risk.tags].join(', ')}.`;
};

/**
 * What git says of the change, for the owner: the size as it is, and whose hands it cannot know. Counts only: the names of the files and
 * the commits are on the task ({@link changeNote}), one press away.
 */
const changeWords = (change: RealChange): string => {
  if (change.kind !== 'read') return change.kind === 'unread' ? `What changed cannot be read: ${change.why}.` : '';
  const lines = change.files.reduce((sum, file) => sum + file.lines, 0);
  return [
    ...(change.commits.length === 0
      ? ['No commit was made in its folder since the task began.']
      : [
          `Committed in its folder since the task began: ${plural(lines, 'line')} in ${plural(change.files.length, 'file')}. The names are on the task.`,
        ]),
    ...(change.uncommitted.length === 0
      ? []
      : [`Changed there and not committed, perhaps by somebody else: ${plural(change.uncommitted.length, 'file')}.`]),
    ...(change.others.length === 0
      ? []
      : [`Not linked to the task, but made there too: ${plural(change.others.length, 'commit')}.`]),
  ].join('\n');
};

/** The names behind {@link changeWords}, for the task's history, cut to what a note holds; `undefined` when there are none. */
const changeNote = (change: RealChange): string | undefined => {
  if (change.kind !== 'read') return undefined;
  const parts = [
    ['files', change.files.map(file => file.path)],
    ['commits', change.commits.map(shortSha)],
    ['not committed', change.uncommitted],
    ['other commits', change.others.map(shortSha)],
  ] as const;
  const said = parts.flatMap(([what, names]) => (names.length === 0 ? [] : [`${what}: ${named(names)}`]));
  return said.length === 0
    ? undefined
    : `what the owner is asked about: ${said.join('; ')}`.slice(0, MAX_TASK_NOTE_LENGTH);
};

export interface UnreviewedNeeds {
  readonly ports: {
    readonly store: {
      get(id: TaskId): Promise<Task | undefined>;
      childrenOf(ids: readonly TaskId[]): Promise<readonly Task[]>;
      workAt(stages: readonly ['work']): Promise<readonly Task[]>;
    };
    readonly clock: { now(): string };
  };
  readonly change: (task: Task) => Promise<RealChange>;
  /** Whoever runs the rounds: it says whether this machine has a second runtime to review on. */
  readonly roundRoles: () => readonly RoundRolesSource[];
  readonly standing: (task: Task) => Promise<ReviewStanding>;
  readonly asks: Pick<
    AsksApiV2,
    'raiseAgenda' | 'find' | 'show' | 'close' | 'topicFields' | 'topicEnd' | 'standingTopic'
  >;
  /** One message to a ferret about a task, typed once per key; a stopped ferret is started again for it, or finds it on the task (`about`). */
  readonly send: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<void>;
  readonly projectName: (project: BoardProjectId) => Promise<string>;
  readonly otherwiseRefused: (task: Task) => Promise<Error | undefined>;
  readonly move: (id: TaskId, request: WorkStageRequest, caller: BoardCaller, requestId: string) => Promise<unknown>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  readonly warn: (message: string) => void;
}

export function unreviewedWiring(needs: UnreviewedNeeds) {
  const asks = new UnreviewedAsks(needs.asks);
  const topics = new AsksSpecTopics(needs.asks, needs.projectName);

  /** The task's own topic, else its project's one standing topic for the owner's yes. While topics are off: its own, or none. */
  const topicOf = async (task: Task): Promise<string | undefined> => {
    const off = topics.off();
    const own = task.work.topic ?? (off ? undefined : await topics.standing(task.projectId));
    if (own === undefined && off) return undefined;
    if (own === undefined) throw new Error('no topic could be made to ask on');
    return AskIdSchema.parse(own.id);
  };

  /** The Board's ordinary message to the task's lead (a helper's goes to its lead). What it says also stands in the task's history. */
  const tell = async (task: Task, text: string, key: string, start: boolean): Promise<void> =>
    await needs.send(task.assignee ?? task.owner, text, key, { task: task.id, start });

  const items: NoReviewItems = {
    raise: async (entry, task, why, change) => {
      const again = asksAgainWords(parseNoReviewEntry(entry)?.at ?? '').replace('the owner', 'you');
      const found = change.kind === 'read' ? change.commits : [];
      const lost = task.links.commits.filter(commit => !found.some(sha => sha.startsWith(commit)));
      const linked =
        lost.length === 0 ? '' : `Linked to it, but not found in its folder: ${plural(lost.length, 'commit')}.`;
      const names = changeNote(change);
      // The names are an extra: a note that cannot be written never keeps the question from the owner.
      if (names !== undefined)
        await needs
          .note(task.id, names, `board.names.${entry}`)
          .catch((error: unknown) =>
            needs.warn(`the names of what changed are not in the history of ${formatTaskRef(task)}: ${String(error)}`),
          );
      if (why === 'unseen') {
        const four = fourAtTheEnd(task);
        const ends = endOf(task) === 'built' ? 'Built' : 'Done';
        // The sentence is the owner's to read first, and it is the same for each of the four.
        return await asks.raise(entry, {
          task,
          topic: await topicOf(task),
          about: 'Needs your look',
          premise: 'Nobody else has looked at this yet.',
          context: [
            four === undefined ? '' : `It is about ${four.what}.`,
            // An act changes no code: "no commit" and "no git" would say nothing of it.
            task.work.kind === 'make' || found.length > 0 ? changeWords(change) : '',
            linked,
            riskWords(task),
          ]
            .filter(line => line !== '')
            .join('\n')
            .replaceAll(/^/gmu, '- '),
          whereWeAre: `${inWords(task)} waits at work until you accept it.`,
          presses: [
            { id: ACCEPT, label: 'Accept it', detail: `It moves to ${ends} on your word.` },
            {
              id: LEAVE_OPEN,
              label: 'Leave it open',
              detail: 'Nothing moves. This stays here, so you can accept it later.',
            },
          ],
          recommended: LEAVE_OPEN,
          why: 'Only the ferret that did it has seen it, so look at it yourself before you accept it.',
          after: `Accept moves the task to ${ends} and tells its ferret. Leave it open changes nothing.`,
        });
      }
      await asks.raise(entry, {
        task,
        topic: await topicOf(task),
        about: 'Built, not reviewed',
        premise: `Its ferret says it is built; nobody else has looked. No review can run here: ${WHY[why]}.`,
        context: [changeWords(change), linked, riskWords(task), HOW_TO_GET_REVIEWS[why]]
          .filter(line => line !== '')
          .join('\n')
          // As a list: the page runs plain lines together.
          .replaceAll(/^/gmu, '- '),
        whereWeAre: `${inWords(task)} waits at work until you accept it, or until a review can run.`,
        presses: [
          { id: ACCEPT, label: 'Accept without a review', detail: 'It counts as built on your word.' },
          why === 'no-plan'
            ? {
                id: REVIEW_IT,
                label: 'Have it reviewed',
                detail: 'You get a short plan for your yes, then somebody else builds and checks it.',
              }
            : { id: LEAVE_OPEN, label: 'Leave it open', detail: `It stays at work, and ${again}.` },
        ],
        recommended: why === 'no-plan' ? REVIEW_IT : LEAVE_OPEN,
        why:
          why === 'empty-part'
            ? 'It may have worked in another folder that is not linked to the task, so look before you accept it.'
            : 'Nobody but its own ferret has checked it, so look at it yourself before you accept it.',
        after:
          why === 'no-plan'
            ? 'Accept moves the task to Built and tells its ferret. Have it reviewed sends its ferret to write the plan.'
            : 'Accept moves the task to Built and tells its ferret. Leave it open changes nothing.',
      });
    },
    state: async entry => await asks.state(entry),
    openUnder: async prefix => await asks.openUnder(prefix),
  };

  const rounds = roundsHere({
    childrenOf: async ids => await needs.ports.store.childrenOf(ids),
    change: needs.change,
    oneRuntime: async () => await needs.roundRoles()[0]?.oneRuntime?.(),
  });
  const service = new NoReviewService({
    get: async id => await needs.ports.store.get(id),
    standing: needs.standing,
    rounds,
    change: needs.change,
    otherwiseRefused: needs.otherwiseRefused,
    items,
    moveAsOwner: async (id, request, requestId) => await needs.move(id, request, { kind: 'owner' }, requestId),
    note: needs.note,
    tell,
    warn: needs.warn,
  });

  return {
    /** For the other rule about work nobody looked at (`built-first-wiring.ts`): the same item, topic and look. */
    asks,
    topicOf,
    rounds,
    /** For the review gate: why no review can run for a task, only while the owner has the item that asks him about it. */
    owned: async (id: TaskId): Promise<NoRoundsWhy | undefined> => service.owned(id),
    /** Before a ferret's stage move: raises what the owner has to be asked, so the refusal that follows is true. */
    beforeMove: async (id: TaskId, request: WorkStageRequest, caller: BoardCaller): Promise<void> =>
      await service.beforeMove(id, request, caller),
    /**
     * A ferret said done on a task the gate keeps at work: raises what the owner has to be asked. Answers the sentence to say INSTEAD of
     * the gate's own when that would not be true (the owner answered already, the item could not be raised), and for a case that is
     * the owner's a key of its own for each done, so a later one is never silent; `ended` when the owner had taken the same work before and
     * the task ended on that. Never rejects.
     */
    afterDone: async (
      id: TaskId,
    ): Promise<{ readonly words?: string; readonly key?: string; readonly ended?: true }> => {
      const key = String(Date.parse(needs.ports.clock.now()));
      try {
        if (!(await service.beforeRefusal(id))) return {};
        const task = await needs.ports.store.get(id);
        return task === undefined || !isFinished(standsAt(task)) ? { key } : { ended: true };
      } catch (error) {
        return { key, words: error instanceof Error ? error.message : String(error) };
      }
    },
    /** The Board is about to end a tiny task by itself: whether the owner is asked about it instead. */
    askedInstead: async (id: TaskId): Promise<boolean> => await service.askedInstead(id),
    tidy: async (): Promise<void> => {
      await service.tidy();
      // A done kept while something held the task (a pull request, another task): once that is over nothing finishes one of the four, so he is asked.
      try {
        for (const task of await needs.ports.store.workAt(['work']))
          if (quickDoneOwed(task)) await service.askedInstead(task.id);
      } catch (error) {
        needs.warn(`whether the owner has to look at a finished task was not looked at: ${String(error)}`);
      }
    },
    /** An answer to one of these items; `undefined` when the entry is another's. Before it is recorded it is only checked. */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<ItemApplied | undefined> => {
      const item = parseNoReviewEntry(entry);
      if (item === undefined) return undefined;
      const { effect, text } = answer.answer;
      if (effect !== 'choose') {
        // Written instead of pressed: it settles nothing, and it reaches the task's lead.
        if (committed && effect !== 'dismiss' && text !== undefined) await service.wrote(item, text, answer.answerId);
        return 'applied';
      }
      if (!isOwner(answer.by)) return { refused: 'only the owner accepts work without a review', kind: 'final' };
      const choice = answer.answer.choice;
      if (choice !== ACCEPT && choice !== (item.why === 'no-plan' ? REVIEW_IT : LEAVE_OPEN))
        return { refused: 'that is not one of the answers this question offers', kind: 'final' };
      return await service.answered(item, choice, answer.answerId, committed, text);
    },
  };
}
