/**
 * WORK NOBODY ELSE HAS LOOKED AT: how the rules about it meet the board's ports (docs/board.md "No review can run here"). It lives
 * here and not in `wiring.ts`, which a feature does not grow: `wiring.ts` makes the reader and the reason, calls this once and hands
 * it the ferrets' moves, dones and the owner's answers.
 */
import { type ApplyingAnswer, AskIdSchema, type AsksApiV2, isOwner } from '@ferretry/core-asks/contract/v2';
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  type BoardProjectId,
  formatTaskRef,
  type RoundRolesSource,
  type Task,
  type TaskId,
  type WorkStageRequest,
} from '../contract/index.ts';
import { GitChangeRead } from './adapters/change-read.ts';
import { AsksSpecTopics } from './adapters/spec-topics.ts';
import { UnreviewedAsks } from './adapters/unreviewed-asks.ts';
import type { BoardCaller } from './lib/board/index.ts';
import { type DependencyPorts, waitingOn } from './lib/work/dependencies.ts';
import {
  ACCEPT,
  type ItemApplied,
  LEAVE_OPEN,
  type NoReviewItems,
  NoReviewService,
  parseNoReviewEntry,
} from './lib/work/no-review-service.ts';
import { whyNoRounds } from './lib/work/no-rounds.ts';
import { named, plural, type RealChange, shortSha } from './lib/work/real-change.ts';
import { NO_ROUNDS_REASON, type NoRoundsWhy, type ReviewStanding, type WhyNoRounds } from './lib/work/review-gate.ts';

type Ferrets = Pick<FerretsApi, 'get' | 'workFolder'>;

/** The real change of a task in its holder's folder: since the task was made, or since the holder was, whichever came later. */
export const changeOf = (kernel: Pick<KernelPorts, 'spawn' | 'roots'>, ferrets: Ferrets) => {
  const reader = new GitChangeRead(kernel.spawn);
  return async (task: Task): Promise<RealChange> => {
    try {
      const holder = FerretIdSchema.safeParse(task.assignee ?? task.owner);
      const [ferret, place] = holder.success
        ? await Promise.all([ferrets.get(holder.data), ferrets.workFolder(holder.data)])
        : [];
      if (ferret === undefined || place === undefined)
        return { kind: 'unread', lacks: 'log', why: 'its folder cannot be found' };
      const since = Date.parse(ferret.createdAt) > Date.parse(task.createdAt) ? ferret.createdAt : task.createdAt;
      return await reader.read(
        place.folder,
        since,
        task.links.commits,
        kernel.roots.root('work', { ferret: ferret.id }),
      );
    } catch (error) {
      return { kind: 'later', why: error instanceof Error ? error.message : String(error) };
    }
  };
};

/** The answer to "can this task have rounds, and if not, why", for the review gate. */
export const noRoundsOf = (needs: {
  readonly store: {
    get(id: TaskId): Promise<Task | undefined>;
    childrenOf(ids: readonly TaskId[]): Promise<readonly Task[]>;
  };
  readonly change: (task: Task) => Promise<RealChange>;
  readonly roundRoles: () => readonly RoundRolesSource[];
  readonly nowMs: () => number;
}): WhyNoRounds =>
  whyNoRounds({
    get: async id => await needs.store.get(id),
    childrenOf: async ids => await needs.store.childrenOf(ids),
    change: needs.change,
    oneRuntime: async () => {
      const [source] = needs.roundRoles();
      return await source?.oneRuntime?.();
    },
    nowMs: needs.nowMs,
  });

/** How the owner gets reviews here, for each reason there are none. */
const HOW_TO_GET_REVIEWS: Readonly<Record<NoRoundsWhy, string>> = {
  'one-runtime': 'To get reviews here, add a second runtime in Settings.',
  'no-git': 'To get reviews here, the folder has to be a git repository.',
  'empty-part': 'Its work stands in the tasks it was split into: those are reviewed on their own.',
};

const asCode = (name: string): string => `\`${name}\``;

/** What git says of the change, for the owner: the size as it is, and whose hands it cannot know. */
const changeWords = (change: RealChange): string => {
  if (change.kind !== 'read') return change.kind === 'unread' ? `What changed cannot be read: ${change.why}.` : '';
  const lines = change.files.reduce((sum, file) => sum + file.lines, 0);
  const commits = change.commits.map(shortSha).map(asCode);
  return [
    ...(commits.length === 0
      ? ['No commit was made in its folder since the task began.']
      : [
          `Committed in its folder since the task began: ${plural(lines, 'line')} in ${plural(change.files.length, 'file')} (${named(change.files.map(file => asCode(file.path)))}), ${commits.length === 1 ? 'commit' : 'commits'} ${named(commits)}.`,
        ]),
    ...(change.uncommitted.length === 0
      ? []
      : [`Changed there and not committed, perhaps by somebody else: ${named(change.uncommitted.map(asCode))}.`]),
    ...(change.others.length === 0
      ? []
      : [`Other commits made there: ${named(change.others.map(shortSha).map(asCode))}.`]),
  ].join('\n');
};

export interface UnreviewedNeeds {
  readonly ports: DependencyPorts & {
    readonly store: { get(id: TaskId): Promise<Task | undefined> };
    readonly clock: { now(): string };
  };
  readonly change: (task: Task) => Promise<RealChange>;
  readonly standing: (task: Task) => Promise<ReviewStanding>;
  readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'show' | 'close' | 'topicFields' | 'standingTopic'>;
  /** One message to a ferret, typed once per key. */
  readonly send: (ferret: string, text: string, key: string) => Promise<void>;
  readonly projectName: (project: BoardProjectId) => Promise<string>;
  readonly otherwiseRefused: (task: Task) => Promise<Error | undefined>;
  readonly move: (id: TaskId, request: WorkStageRequest, caller: BoardCaller, requestId: string) => Promise<unknown>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  readonly warn: (message: string) => void;
}

export function unreviewedWiring(needs: UnreviewedNeeds) {
  const asks = new UnreviewedAsks(needs.asks);
  const topics = new AsksSpecTopics(needs.asks, needs.projectName);

  /** The task's own topic, else its project's one standing topic for the owner's yes. */
  const topicOf = async (task: Task): Promise<string> => {
    const own = task.work.topic ?? (await topics.standing(task.projectId));
    if (own === undefined) throw new Error('no topic could be made to ask on');
    return AskIdSchema.parse(own.id);
  };

  /** The Board's ordinary message to the task's lead (a helper's goes to its lead). What it says also stands in the task's history. */
  const tell = async (task: Task, text: string, key: string): Promise<void> =>
    await needs.send(task.assignee ?? task.owner, text, key);

  const items: NoReviewItems = {
    raise: async (entry, task, why, change) => {
      const ref = formatTaskRef(task);
      await asks.raise(entry, {
        task,
        topic: await topicOf(task),
        about: 'Built, not reviewed',
        premise: `Its ferret says ${ref} is built; nobody else has looked. No review can run here: ${NO_ROUNDS_REASON[why]}.`,
        context: [`Task: ${ref}`, changeWords(change), HOW_TO_GET_REVIEWS[why]].filter(line => line !== '').join('\n'),
        whereWeAre: `${ref} waits at work until you accept it, or until a review can run.`,
        presses: [
          { id: ACCEPT, label: 'Accept without a review', detail: 'It counts as built on your word.' },
          { id: LEAVE_OPEN, label: 'Leave it open', detail: 'It stays at work. A new commit asks you again.' },
        ],
        // An empty part holds nothing to review; anything else was checked by nobody but its own ferret.
        recommended: why === 'empty-part' ? ACCEPT : LEAVE_OPEN,
        why:
          why === 'empty-part'
            ? 'Nothing was made in this part itself, so there is nothing in it to review.'
            : 'Nobody but its own ferret has checked it, so look at it yourself before you accept it.',
        after: 'Accept moves the task to Built and tells its ferret. Leave it open changes nothing.',
      });
    },
    state: async entry => await asks.state(entry),
    openUnder: async prefix => await asks.openUnder(prefix),
  };

  const service = new NoReviewService({
    get: async id => await needs.ports.store.get(id),
    standing: needs.standing,
    change: needs.change,
    otherwiseRefused: needs.otherwiseRefused,
    waitsFor: async task => (await waitingOn(task, needs.ports)).map(each => formatTaskRef(each.ref)),
    items,
    moveAsOwner: async (id, request, requestId) => await needs.move(id, request, { kind: 'owner' }, requestId),
    note: needs.note,
    tell,
    warn: needs.warn,
  });

  return {
    /** Before a ferret's stage move: raises what the owner has to be asked, so the refusal that follows is true. */
    beforeMove: async (id: TaskId, request: WorkStageRequest, caller: BoardCaller): Promise<void> =>
      await service.beforeMove(id, request, caller),
    /**
     * A ferret said done on a task the gate keeps at work: raises what the owner has to be asked. Answers the sentence to say INSTEAD of
     * the gate's own when that would not be true (the owner answered already, the item could not be raised), and for a case that is
     * the owner's a key of its own for each done, so a later one is never silent. Never rejects.
     */
    afterDone: async (id: TaskId): Promise<{ readonly words?: string; readonly key?: string }> => {
      const key = String(Date.parse(needs.ports.clock.now()));
      try {
        return (await service.beforeRefusal(id)) ? { key } : {};
      } catch (error) {
        return { key, words: error instanceof Error ? error.message : String(error) };
      }
    },
    tidy: async (): Promise<void> => await service.tidy(),
    /** An answer to one of these items; `undefined` when the entry is another's. Before it is recorded it is only checked. */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<ItemApplied | undefined> => {
      const item = parseNoReviewEntry(entry);
      if (item === undefined) return undefined;
      if (answer.answer.effect !== 'choose') return 'applied';
      if (!isOwner(answer.by)) return { refused: 'only the owner accepts work without a review', kind: 'final' };
      const choice = answer.answer.choice;
      if (choice !== ACCEPT && choice !== LEAVE_OPEN)
        return { refused: 'that is not one of the answers this question offers', kind: 'final' };
      return await service.answered(item.id, item.version, choice, answer.answerId, committed);
    },
  };
}
