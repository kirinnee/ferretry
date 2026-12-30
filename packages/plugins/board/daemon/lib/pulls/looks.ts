/**
 * ONE LOOK (docs/board.md "A merge wakes the lead"). After the watcher has asked GitHub and written what it said onto the tasks, this says for every pull request and
 * everybody it matters to what is TRUE now, and hands it over whole. It is the same at every look and at every start, so an event that was lost, doubled or late changes
 * nothing, and what is no longer true is over by itself.
 *
 * - WHAT WAS TRUE BEFORE this machine began to look is listed and wakes nobody (`began`, `waiting`).
 * - NO ANSWER of GitHub is never "nothing is true": an open pull request it did not answer for is left out. What is over (merged, closed) stands on the task's own row, so
 *   that is said without asking again, also while GitHub can not be reached.
 * - A task that is done, dropped or given to another project is looked at as long as a notice about it is open.
 * - Before a merge is written the task is noted as owed: a stop between the write and the notice is made good at the next start.
 */
import {
  type Follow,
  type FollowRequest,
  livePrs,
  MAX_FOLLOWS,
  FOLLOWED_BY_DEFAULT,
  prUrlParts,
  type PullEvent,
  type PullsFile,
  type PullTimes,
  type Task,
  type TaskId,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import type { BoardDiagnostics } from '../board/ports.ts';
import type { PrObservation } from '../board/pr-cache.ts';
import { prKey } from '../github/plan.ts';
import type { PullTalk } from '../github/query.ts';
import { isPhase } from '../work/step-back.ts';
import { afterGreen, followedTruth, openTruth, overTruth, type PullBefore, seenNow, waitsWords } from './truth.ts';
import type { HeldPull, PullHearer, PullLook, PullNotices, TrueNow } from './types.ts';

/** What the watcher found at one look. */
export interface Seen {
  /** The tasks it watches, as they are after its writes. */
  readonly tasks: readonly Task[];
  /** How each pull request stood on its task before this look. */
  readonly before: ReadonlyMap<string, PullBefore>;
  /** What GitHub answered for, by `owner/name#12`. */
  readonly answered: ReadonlyMap<string, { readonly pr: PrObservation; readonly talk?: PullTalk }>;
}

/** A pull request somebody follows, as the watcher asks for it. */
export interface Followed {
  readonly repo: string;
  readonly number: number;
  readonly talk: boolean;
}

/** The look, as the watcher drives it. */
export interface PullWatch {
  followed(): Promise<readonly Followed[]>;
  /** Notes tasks whose merge is about to be written. */
  owe(tasks: readonly TaskId[]): Promise<void>;
  look(seen: Seen): Promise<void>;
}

export interface PullLooksPorts {
  readonly kept: { read(): Promise<PullsFile>; update(change: (kept: PullsFile) => PullsFile): Promise<PullsFile> };
  readonly notices: PullNotices;
  readonly tasks: (ids: readonly TaskId[]) => Promise<readonly Task[]>;
  /** Carries out what the task's lead said for its merge; `undefined`: nothing was to do. */
  readonly carryOut: (task: Task) => Promise<Task | undefined>;
  /** Whether there is no record of the ferret any more. Throws while nobody can tell. */
  readonly isGone: (ferret: string) => Promise<boolean>;
  /** Who gets a message for this ferret: its lead where it is a helper, else itself. */
  readonly spokenFor: (ferret: string) => Promise<string>;
  readonly watching: () => boolean;
  readonly times: () => PullTimes;
  readonly now: () => string;
  readonly diagnostics: BoardDiagnostics;
}

const keyOf = (url: string): string | undefined => {
  const parts = prUrlParts(url);
  return parts === null ? undefined : prKey(parts.repo, parts.number);
};
const sameHearer = (one: PullHearer, other: PullHearer): boolean =>
  'task' in one ? 'task' in other && one.task === other.task : 'follower' in other && one.follower === other.follower;
/** An end this short before the first look may still wait for somebody. */
const JUST_BEFORE_MS = 60 * 60_000;
/** How many merges and closes a task keeps as heard. */
const HEARD_KEPT = 4;
const talks = (on: readonly PullEvent[]): boolean => on.includes('review') || on.includes('comment');
/** A text that is the same for the same content, whatever the order of its keys was. */
const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

export class PullLooks implements PullWatch {
  constructor(private readonly ports: PullLooksPorts) {}

  async followed(): Promise<readonly Followed[]> {
    const { follows } = await this.ports.kept.read();
    return follows.flatMap(({ url, on }) => {
      const parts = prUrlParts(url);
      return parts === null ? [] : [{ ...parts, talk: talks(on) }];
    });
  }

  async owe(tasks: readonly TaskId[]): Promise<void> {
    if (tasks.length === 0) return;
    await this.ports.kept.update(kept => ({ ...kept, owed: [...new Set([...kept.owed, ...tasks])] }));
  }

  async look(seen: Seen): Promise<void> {
    const now = this.ports.now();
    const watched = new Map(seen.tasks.map(task => [task.id, task]));
    const kept = await this.ports.kept.update(before =>
      before.began === undefined ? begun(before, seen, now) : before,
    );
    const held = await this.ports.notices.held();
    const tasks = new Map(watched);
    const more = [...kept.owed, ...held.flatMap(({ of }) => ('task' in of.hearer ? [of.hearer.task] : []))];
    const missing = [...new Set(more)].filter(id => !tasks.has(id));
    for (const task of missing.length === 0 ? [] : await this.ports.tasks(missing)) tasks.set(task.id, task);
    await this.carry(tasks);

    const next = this.remembered(kept, seen, watched, held, now);
    const looks = [...this.ofTasks(tasks, seen, next, held, now), ...(await this.ofFollows(next, seen, held))].filter(
      ({ of, trueNow }) => trueNow.length > 0 || held.some(each => isAbout(each, of.pull, of.hearer)),
    );
    if (looks.length > 0) await this.ports.notices.reconcile(looks);
    // What was owed is said now, and a follow whose end was taken is over: both only after the notices are written.
    const { follows, owed } = next;
    await this.ports.kept.update(before => {
      const after: PullsFile = {
        ...before,
        ...{ seen: next.seen, waiting: next.waiting, past: next.past, heard: next.heard },
        owed: before.owed.filter(id => !owed.includes(id)),
        // One that was begun or ended while this look ran is kept as it is.
        follows: before.follows.flatMap(each => {
          const was = kept.follows.some(old => same(old, each));
          return was ? follows.filter(one => one.ferret === each.ferret && one.url === each.url) : [each];
        }),
      };
      return same(after, before) ? before : after;
    });
  }

  /** The words said before, each task by itself: one that can not be carried out now is tried again at the next look and holds up no other. */
  private async carry(tasks: Map<TaskId, Task>): Promise<void> {
    for (const task of [...tasks.values()]) {
      if (task.links.onMerge === undefined) continue;
      try {
        const moved = await this.ports.carryOut(task);
        if (moved !== undefined) tasks.set(moved.id, moved);
      } catch (error) {
        this.ports.diagnostics.warn(
          `what was said for the merge of ${task.id} was not carried out yet: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /** What is kept after this look: since when what is so, which news were taken, and nothing of what is over. */
  private remembered(
    kept: PullsFile,
    seen: Seen,
    watched: ReadonlyMap<TaskId, Task>,
    held: readonly HeldPull[],
    now: string,
  ): PullsFile {
    const waiting = new Set(kept.waiting);
    const past = new Set(kept.past);
    const open = new Map<string, PullsFile['seen'][string]>();
    for (const [pull, { pr }] of seen.answered) {
      if (pr.state !== 'open') {
        // Its end is no news either where GitHub was never asked before and says that it came more than an hour before the first look.
        const isPast = waiting.has(pull) && seen.before.get(pull)?.asked === false && pr.closedAt !== undefined;
        if (isPast && Date.parse(pr.closedAt) < Date.parse(kept.began ?? now) - JUST_BEFORE_MS) past.add(pull);
        continue;
      }
      past.delete(pull);
      open.set(pull, seenNow(pr, kept.seen[pull], now, waiting.has(pull) ? seen.before.get(pull) : undefined));
    }
    const wanted = new Set([
      ...[...watched.values()].flatMap(task =>
        livePrs(task).flatMap(pr => (pr.state === 'open' ? [prKey(pr.repo, pr.number)] : [])),
      ),
      ...kept.follows.flatMap(({ url }) => keyOf(url) ?? []),
    ]);
    const onBoard = new Map(
      [...watched.values()].flatMap(task => livePrs(task).map(pr => [prKey(pr.repo, pr.number), pr.state] as const)),
    );
    const heard = new Map(Object.entries(kept.heard).filter(([task]) => watched.has(task as TaskId)));
    for (const { of, states } of held)
      for (const each of states) {
        if (!('task' in of.hearer) || !each.taken || each.once !== true) continue;
        const known = heard.get(of.hearer.task) ?? [];
        if (!known.includes(each.of)) heard.set(of.hearer.task, [...known, each.of].slice(-HEARD_KEPT));
      }
    return {
      ...kept,
      waiting: kept.waiting.filter(pull => !seen.answered.has(pull) && onBoard.has(pull)),
      seen: Object.fromEntries(
        [...wanted].flatMap(pull => {
          const answer = seen.answered.get(pull);
          const found = open.get(pull) ?? (answer === undefined ? kept.seen[pull] : undefined);
          return found === undefined ? [] : [[pull, found]];
        }),
      ),
      past: [...past].filter(pull => onBoard.has(pull)),
      heard: Object.fromEntries(heard),
    };
  }

  private ofTasks(
    tasks: ReadonlyMap<TaskId, Task>,
    seen: Seen,
    kept: PullsFile,
    held: readonly HeldPull[],
    now: string,
  ): readonly PullLook[] {
    const looks: PullLook[] = [];
    const watched = new Set(seen.tasks.map(task => task.id));
    const world = { nowMs: Date.parse(now), times: this.ports.times() };
    const past = new Set(kept.past);
    const withChecks = new Set(
      [...seen.answered].flatMap(([pull, { pr }]) =>
        pr.checks === 'none' ? [] : [pull.slice(0, pull.lastIndexOf('#'))],
      ),
    );
    for (const task of tasks.values()) {
      const hearer = { task: task.id };
      const over = overTruth(task, { began: kept.began ?? now, heard: kept.heard[task.id] ?? [], past });
      const pulls = new Map(livePrs(task).map(pr => [prKey(pr.repo, pr.number), pr]));
      for (const [pull, pr] of pulls) {
        const of = { pull, url: pr.url, hearer };
        if (pr.state !== 'open') {
          looks.push({ of, trueNow: over?.pull.url === pr.url ? [over.now] : [] });
          continue;
        }
        // Nobody looks at the open ones of a task that has ended, was dropped or stands on an archived board: nothing about them waits for anybody.
        if (!watched.has(task.id) || ['done', 'superseded'].includes(task.work.stage)) {
          looks.push({ of, trueNow: [] });
          continue;
        }
        const answer = seen.answered.get(pull);
        const since = kept.seen[pull];
        if (answer === undefined || since === undefined) continue;
        const repo = pull.slice(0, pull.lastIndexOf('#'));
        const found = afterGreen(
          openTruth(pr.url, answer.pr, since, { ...world, othersHaveChecks: withChecks.has(repo) }, task),
          held.find(each => isAbout(each, pull, hearer)),
          waitsWords(pr.url, answer.pr, task),
          world,
        );
<<<<<<< HEAD
        // While the task itself waits (parked, no free place, failed) its lead is not woken for an open one: it hears of what is still so when the task goes on. A green one
        // it has taken already stays, for it is on its way to the owner, and so does what the owner was told.
=======
        // While the task itself waits (parked, no free place) its lead is not woken for an open one: it hears of what is still so when the task goes on. A green one
        // it has taken already stays, for it is on its way to the owner, and one whose wait has run out is told once more. So does what the owner was told.
>>>>>>> a98e034399d (mine over cb3f)
        const mine = held.find(each => isAbout(each, pull, hearer))?.states ?? [];
        const isOnItsWay = (each: TrueNow): boolean =>
          each.waitsFor === 'owner' ||
          (each.state === 'green' &&
            mine.some(
              one => one.state === 'green' && one.of === each.of && (one.taken || one.wasTaken === true),
            ));
        looks.push({ of, trueNow: isPhase(task.work.stage) ? found : found.filter(isOnItsWay) });
      }
      // A pull request that hangs on the task no more.
      for (const each of held)
        if (sameHearer(each.of.hearer, hearer) && !pulls.has(each.of.pull)) looks.push({ of: each.of, trueNow: [] });
    }
    // A task that is not there any more.
    for (const { of } of held) if ('task' in of.hearer && !tasks.has(of.hearer.task)) looks.push({ of, trueNow: [] });
    return looks;
  }

  /** What followers hear. It writes into `kept` which follows go on, and what each of them has taken. */
  private async ofFollows(
    kept: { follows: PullsFile['follows'] },
    seen: Seen,
    held: readonly HeldPull[],
  ): Promise<readonly PullLook[]> {
    const looks: PullLook[] = [];
    const going: Follow[] = [];
    // Who leads the task it hangs on hears of its checks and its end there, and not a second time.
    const leads = new Set(
      seen.tasks.flatMap(task => livePrs(task).map(pr => `${task.owner} ${prKey(pr.repo, pr.number)}`)),
    );
    for (const follow of kept.follows) {
      const pull = keyOf(follow.url);
      if (pull === undefined) continue;
      const of = { pull, url: follow.url, hearer: { follower: follow.ferret } };
      const mine = held.find(each => isAbout(each, pull, of.hearer))?.states ?? [];
      const isOver = mine.some(each => each.taken && (each.state === 'merged' || each.state === 'closed'));
      if (isOver || (await this.ports.isGone(follow.ferret).catch(() => false))) {
        looks.push({ of, trueNow: [] });
        continue;
      }
      const answer = seen.answered.get(pull);
      if (answer === undefined) {
        going.push(follow);
        continue;
      }
      const isLead = leads.has(`${follow.ferret} ${pull}`);
      if (isLead && answer.pr.state !== 'open') {
        looks.push({ of, trueNow: [] });
        continue;
      }
      const { trueNow, heard } = this.forFollower(follow, answer, mine);
      looks.push({
        of,
        trueNow: isLead ? trueNow.filter(each => ['review', 'comment'].includes(each.state)) : trueNow,
      });
      going.push({
        ferret: follow.ferret,
        url: follow.url,
        on: follow.on,
        at: follow.at,
        ...(Object.keys(heard).length === 0 ? {} : { heard }),
      });
    }
    // One that is followed no more.
    for (const { of } of held)
      if (
        'follower' in of.hearer &&
        !looks.some(look => look.of.pull === of.pull && sameHearer(look.of.hearer, of.hearer))
      )
        if (!going.some(each => keyOf(each.url) === of.pull && sameHearer(of.hearer, { follower: each.ferret })))
          looks.push({ of, trueNow: [] });
    kept.follows = going;
    return looks;
  }

  private forFollower(
    follow: Follow,
    answer: { readonly pr: PrObservation; readonly talk?: PullTalk },
    mine: HeldPull['states'],
  ): { readonly trueNow: readonly TrueNow[]; readonly heard: Record<string, string> } {
    const heard: Record<string, string> = { ...follow.heard };
    for (const event of ['review', 'comment'] as const) {
      const taken = mine.find(each => each.state === event && each.taken);
      if (taken === undefined) continue;
      const entries = event === 'review' ? answer.talk?.reviews : answer.talk?.comments;
      // What came after the one it was told of is new again: rather twice than never.
      heard[event] = entries?.find(each => each.id === taken.of)?.at ?? this.ports.now();
    }
    const all = followedTruth(follow.url, follow.on, answer.pr, answer.talk, {
      since: event => heard[event] ?? follow.at,
      told: event => mine.find(each => each.state === event && !each.taken)?.of,
    });
    for (const state of ['red', 'green'] as const) {
      const taken = mine.find(each => each.state === state && each.taken);
      if (taken !== undefined) heard[state] = taken.of;
      // Over and back is new, on the same head too.
      if (!all.some(each => each.state === state)) delete heard[state];
    }
    return {
      trueNow: all.filter(each => !['red', 'green'].includes(each.state) || heard[each.state] !== each.of),
      heard,
    };
  }

  // -------------------------------------------------------------------------------------------------
  // Following
  // -------------------------------------------------------------------------------------------------

  async follow(ferret: string, request: FollowRequest): Promise<readonly Follow[]> {
    const pull = keyOf(request.url);
    if (pull === undefined)
      throw new BoardError(
        'invalid',
        'name the pull request by its address: https://github.com/<owner>/<repo>/pull/<n>',
      );
    if (!this.ports.watching())
      throw new BoardError(
        'invalid',
        'this machine does not look at GitHub (github.watch in config/board.yaml is off), so nothing would ever be told',
      );
    if ((await this.ports.spokenFor(ferret)) !== ferret)
      throw new BoardError(
        'invalid',
        'what a helper follows would be told to its lead, never to you: tell your lead to follow it',
      );
    const on = [...new Set(request.on ?? FOLLOWED_BY_DEFAULT)];
    const after = await this.ports.kept.update(kept => {
      const others = kept.follows.filter(each => each.ferret !== ferret || keyOf(each.url) !== pull);
      const before = kept.follows.find(each => each.ferret === ferret && keyOf(each.url) === pull);
      if (before === undefined && others.filter(each => each.ferret === ferret).length >= MAX_FOLLOWS)
        throw new BoardError(
          'invalid',
          `you follow ${String(MAX_FOLLOWS)} pull requests already: leave one (fy notice unfollow <url>)`,
        );
      return {
        ...kept,
        follows: [
          ...others,
          before === undefined ? { ferret, url: request.url, on, at: this.ports.now() } : { ...before, on },
        ],
      };
    });
    return after.follows.filter(each => each.ferret === ferret);
  }

  async unfollow(ferret: string, url: string): Promise<readonly Follow[]> {
    const pull = keyOf(url);
    const after = await this.ports.kept.update(kept => {
      const follows = kept.follows.filter(each => each.ferret !== ferret || keyOf(each.url) !== pull);
      if (follows.length === kept.follows.length)
        throw new BoardError('not-found', 'you do not follow that pull request');
      return { ...kept, follows };
    });
    return after.follows.filter(each => each.ferret === ferret);
  }

  async following(ferret: string): Promise<readonly Follow[]> {
    return (await this.ports.kept.read()).follows.filter(each => each.ferret === ferret);
  }
}

const isAbout = (held: HeldPull, pull: string, hearer: PullHearer): boolean =>
  held.of.pull === pull && sameHearer(held.of.hearer, hearer);

/** The first look: what is on the board already was true before. */
const begun = (kept: PullsFile, seen: Seen, now: string): PullsFile => ({
  ...kept,
  began: now,
  waiting: [...seen.before].flatMap(([pull, { state }]) => (state === 'open' || state === 'unknown' ? [pull] : [])),
});
