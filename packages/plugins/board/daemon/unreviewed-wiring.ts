/**
 * WORK NOBODY ELSE HAS LOOKED AT: how the rules about it meet the board's ports (docs/board.md "No review can run here"). It lives
 * here and not in `wiring.ts`, which a feature does not grow: `wiring.ts` makes the reader and the reason, calls this once and hands
 * it the ferrets' moves, dones and the owner's answers.
 */
import { type ApplyingAnswer, AskIdSchema, type AsksApiV2, clipAtWord, isOwner } from '@ferretry/core-asks/contract/v2';
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { BoardProjectId, RoundRolesSource, Task, TaskId, WorkStageRequest } from '../contract/index.ts';
import { GitChangeRead } from './adapters/change-read.ts';
import { AsksSpecTopics } from './adapters/spec-topics.ts';
import { UnreviewedAsks } from './adapters/unreviewed-asks.ts';
import type { AlertAbout, BoardCaller } from './lib/board/index.ts';
import {
  ACCEPT,
  type ItemApplied,
  LEAVE_OPEN,
  NoReviewService,
  parseNoReviewEntry,
  REVIEW_IT,
} from './lib/work/no-review-service.ts';
import { roundsHere } from './lib/work/no-rounds.ts';
import type { RealChange } from './lib/work/real-change.ts';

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

/** How an item names its task: by its title, on one line (the item's own title may have cut it short). */
export const inWords = (task: Pick<Task, 'title'>): string => `“${clipAtWord(task.title, 100)}”`;

export interface UnreviewedNeeds {
  readonly ports: {
    readonly store: {
      get(id: TaskId): Promise<Task | undefined>;
      childrenOf(ids: readonly TaskId[]): Promise<readonly Task[]>;
    };
  };
  readonly change: (task: Task) => Promise<RealChange>;
  /** Whoever runs the rounds: it says whether this machine has a second runtime to review on. */
  readonly roundRoles: () => readonly RoundRolesSource[];
  readonly asks: Pick<
    AsksApiV2,
    'raiseAgenda' | 'find' | 'show' | 'close' | 'topicFields' | 'topicEnd' | 'standingTopic'
  >;
  /** One message to a ferret about a task, typed once per key; a stopped ferret is started again for it, or finds it on the task (`about`). */
  readonly send: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<void>;
  readonly projectName: (project: BoardProjectId) => Promise<string>;
  readonly move: (id: TaskId, request: WorkStageRequest, caller: BoardCaller, requestId: string) => Promise<unknown>;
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

  const rounds = roundsHere({
    childrenOf: async ids => await needs.ports.store.childrenOf(ids),
    change: needs.change,
    oneRuntime: async () => await needs.roundRoles()[0]?.oneRuntime?.(),
  });
  const service = new NoReviewService({
    get: async id => await needs.ports.store.get(id),
    openUnder: async prefix => await asks.openUnder(prefix),
    moveAsOwner: async (id, request, requestId) => await needs.move(id, request, { kind: 'owner' }, requestId),
    // The Board's ordinary message to the task's lead (a helper's goes to its lead); a stopped one is started for it.
    tell: async (task, text, key) =>
      await needs.send(task.assignee ?? task.owner, text, key, { task: task.id, start: true }),
    warn: needs.warn,
  });

  return {
    /** For the other rule about work nobody looked at (`built-first-wiring.ts`): the same item, topic and look. */
    asks,
    topicOf,
    rounds,
    /** The Board asks this no more: a lead moves its task by itself. What still stands open closes. */
    tidy: async (): Promise<void> => await service.closeAll(),
    /** An answer to one of these items; `undefined` when the entry is another's. Before it is recorded it is only checked. */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<ItemApplied | undefined> => {
      const item = parseNoReviewEntry(entry);
      if (item === undefined) return undefined;
      const { effect, text } = answer.answer;
      if (effect !== 'choose') {
        // Written instead of pressed: it settles nothing, and it reaches the task's lead.
        if (committed && effect !== 'dismiss' && text !== undefined)
          await service.wrote(item.id, text, answer.answerId);
        return 'applied';
      }
      if (!isOwner(answer.by)) return { refused: 'only the owner accepts work without a review', kind: 'final' };
      const choice = answer.answer.choice;
      if (choice !== ACCEPT && choice !== REVIEW_IT && choice !== LEAVE_OPEN)
        return { refused: 'that is not one of the answers this question offers', kind: 'final' };
      return await service.answered(item, choice, answer.answerId, committed);
    },
  };
}
