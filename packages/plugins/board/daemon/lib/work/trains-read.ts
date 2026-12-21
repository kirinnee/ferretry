/**
 * The trains read (Work wiring W3): ONE snapshot of the open board, handed to the board's OWN rules, and the answer ordered and
 * batched into trains by `trains.ts`. A read: it writes nothing, so looking at the trains never changes them. It decides nothing
 * the board already decides, so every verdict below comes from the function the board itself uses, on the same snapshot:
 *
 * - WHICH TASKS COUNT: the Work eligibility rule (`isEligible`, over the effective stage). A task that is not shaped neither rides
 *   nor holds a train; the gate still sees it, so a wait it holds on a PR stays a wait.
 * - WHAT A PR WAITS FOR: the merge gate's own answer for it (`mergeGateOf`: its merge unit, the clash order, the repo order read live,
 *   a person's waits and the stack rows), keyed by the gate's own identity of a PR (repository and number, any spelling).
 * - THE STACK: the keeper's own reconcile (`StackKeeper.reconcile`, hydration, add / remove / replace and its refusals), run
 *   against the snapshot with a write port that applies the board's own action rule (`applyAction`) to the copy and writes nothing.
 * - WHAT A MERGE FREES: the board's own transitions, applied to the copy (`applyPrUpdate` for the merge, `githubMoved` for the build
 *   a green merge makes when the spec asks for it). A `built` wait is freed only when the rules build the task; a release or a proof never.
 * - READY: the board's head-bound checks evidence (`mergedGreen`): a green with no head to belong to is no evidence.
 * - UNREADABLE tasks: the gate cannot be answered while the board holds one, so the read refuses and offers no train.
 * - W2's work units stay the PLANNING grouping (one agent, one branch): here they only say when a unit is too big for one train.
 */
import type { BoardMergeGateResponse, BoardProjectId, PrLink, Task, TaskId } from '../../../contract/index.ts';
import {
  DEFAULT_TRAIN_CAP,
  type WorkPrKey,
  type WorkTrainsReport,
  workPrKeyOf,
} from '../../../contract/work-trains.ts';
import { livePrs, prHistory } from '../../../contract/pr-selection.ts';
import { claimsOf } from '../board/claim-order.ts';
import { BoardError } from '../board/errors.ts';
import { BoardIndex, blockedBy, type LaneSets } from '../board/graph.ts';
import { mergeGateOf, repoOrdersOf } from '../board/merge-gate.ts';
import type { BoardStore, LaneSetSource } from '../board/ports.ts';
import { applyPrUpdate, type PrUpdate } from '../board/pr-cache.ts';
import { applyAction, cachedElsewhere, type TaskContext } from '../board/task-actions.ts';
import { openWorking } from '../board/working-index.ts';
import { githubMoved, mergedGreen } from './github-moves.ts';
import { StackKeeper } from './stack-keeper.ts';
import { composeTrains, type GateVerdict, type TrainBoard, type TrainPr } from './trains.ts';
import { deriveUnits, isEligible, UNIT_READ_STAGES, unitTasksOf } from './units.ts';

/** What a planned merge stamps on the copy's link: the merge commit is not known, and nothing here reads it. */
const PLANNED_MERGE_SHA = 'planned-merge';

/** The gate's identity of a link. */
const keyOf = (link: Pick<PrLink, 'repo' | 'number'>): WorkPrKey => workPrKeyOf(link);

/** `F12` before `F100`: by number, then by kind letter. */
const compareIds = (a: TaskId, b: TaskId): number => {
  const byNumber = Number(a.slice(1)) - Number(b.slice(1));
  if (byNumber !== 0) return byNumber;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** The ONE state of a PR the board holds: the freshest head-bound observation across every readable task and spelling, or a contradiction. */
interface Evidence {
  readonly link: PrLink;
  /** Two observations of the same moment disagree: nothing is known, so nothing rides. */
  readonly contested: boolean;
}

/**
 * What one observation says of WHICH PR state it is: the state, the draft flag, the checks and the head they belong to, the merge
 * (when and which commit), the release and the branches. Two observations of one moment that differ in any of it contradict each
 * other: the evidence is contested, and a contested PR never satisfies a wait.
 */
const IDENTITY = [
  'state',
  'draft',
  'checks',
  'checksRevision',
  'mergedAt',
  'mergeSha',
  'releasedIn',
  'headRefName',
  'baseRefName',
] as const satisfies readonly (keyof PrLink)[];
const identityOf = (link: PrLink): string => JSON.stringify(IDENTITY.map(field => link[field] ?? null));

/** What one task's row of a PR keeps of its own, whatever GitHub last said of the PR. */
const OBSERVED = [
  'state',
  'draft',
  'checks',
  'checksRevision',
  'mergedAt',
  'mergeSha',
  'releasedIn',
  'polledAt',
  'changes',
  'changesRevision',
  'headRefName',
  'baseRefName',
  'createdAt',
] as const satisfies readonly (keyof PrLink)[];

/** A row of a PR with the board's ONE observation of that PR written over what the row saw: its URL spelling, its spec version and its task stay. */
const observedAs = (row: PrLink, seen: PrLink): PrLink => {
  const next: Record<string, unknown> = { ...row };
  for (const field of OBSERVED) {
    if (seen[field] === undefined) delete next[field];
    else next[field] = seen[field];
  }
  return next as unknown as PrLink;
};

/** The facts that are `null` (not absent) when a row does not know them. */
const NULLABLE_FACTS: ReadonlySet<string> = new Set(['mergedAt', 'mergeSha', 'releasedIn']);

/**
 * The ONE state of a PR from every observation of the SAME moment, decided by those observations alone (never by which task
 * lists first, never by what one of them carries): a fact is kept only when every observation says the same of it, else it is
 * unknown. Observations that disagree on ANY identity fact (state, draft, checks, head, merge commit, merge time, release,
 * branches) leave the PR OPEN, not finished, with no checks and no head to belong to, no merge and no release: it is never kept
 * as "merged" with a cleared field (a merged row needs its merge commit), so it neither satisfies a wait nor rides. CLOSED stays
 * closed only when every observation says closed.
 */
const consensus = (same: readonly PrLink[]): PrLink => {
  const [first] = same as readonly [PrLink, ...PrLink[]];
  const next: Record<string, unknown> = { ...first };
  for (const field of OBSERVED) {
    if (field === 'polledAt') continue;
    const agreed = same.every(other => JSON.stringify(other[field]) === JSON.stringify(first[field]));
    if (agreed) continue;
    if (NULLABLE_FACTS.has(field)) next[field] = null;
    else delete next[field];
  }
  if (same.some(other => identityOf(other) !== identityOf(first))) {
    const closed = same.every(other => other.state === 'closed');
    for (const fact of NULLABLE_FACTS) next[fact] = null;
    delete next.checksRevision;
    Object.assign(next, { state: closed ? 'closed' : 'open', draft: true, checks: 'none' });
  }
  return next as unknown as PrLink;
};

/**
 * The freshest observation of every PR any task links, by the board's own link rule (`cachedElsewhere`: the freshest `polledAt` of a
 * task with the same repository (any case) and number). Computed over EVERY readable task, shaped or not, before anything is filtered
 * by open or ready: an unshaped task's observation is still GitHub's word on the same PR.
 */
const evidenceOf = (index: BoardIndex): ReadonlyMap<WorkPrKey, Evidence> => {
  const found = new Map<WorkPrKey, Evidence>();
  for (const task of index.cards) {
    for (const link of prHistory(task)) {
      const key = keyOf(link);
      if (found.has(key)) continue;
      const freshest = cachedElsewhere(link.url, index);
      if (freshest === null) continue;
      const same = index.cards
        .flatMap(card => prHistory(card))
        .filter(other => other.state !== 'unknown' && keyOf(other) === key && other.polledAt === freshest.polledAt);
      const contested = same.some(other => identityOf(other) !== identityOf(freshest));
      found.set(key, { link: { ...consensus(same), url: freshest.url, repo: freshest.repo }, contested });
    }
  }
  return found;
};

/** What the sim needs of the board: every task (read in full where a spec matters), each project's lanes and repo order. */
interface Snapshot {
  readonly cards: readonly Task[];
  readonly machineId: string;
  readonly laneSets: LaneSets;
  readonly repoOrders: ReadonlyMap<string, readonly string[]>;
  readonly now: string;
}

/**
 * A COPY of the board on which the board's own rules run: the gate answers on it, the keeper reconciles it and a planned merge moves it.
 * Nothing here is written anywhere.
 */
class BoardCopy implements TrainBoard {
  private readonly tasks: Map<TaskId, Task>;
  private index: BoardIndex | undefined;
  /** How many times the copy changed: a pass that leaves it as it was has settled. */
  version = 0;
  /** What the board holds of each PR now (set once the stacks have settled). */
  evidence: ReadonlyMap<WorkPrKey, Evidence> = new Map();
  /** The URL each PR was first linked by: what the gate is asked. */
  readonly urls = new Map<WorkPrKey, string>();

  constructor(private readonly board: Snapshot) {
    this.tasks = new Map(board.cards.map(task => [task.id, task] as const));
  }

  /** The copy as an index, rebuilt only after a change. */
  view(): BoardIndex {
    this.index ??= new BoardIndex([...this.tasks.values()], this.board.machineId);
    return this.index;
  }

  get(id: TaskId): Task | undefined {
    return this.tasks.get(id);
  }

  replace(task: Task): void {
    this.tasks.set(task.id, task);
    this.index = undefined;
    this.version += 1;
  }

  /** The gate's answer for a PR on the copy as it stands. */
  gate(url: string): BoardMergeGateResponse {
    const answer = mergeGateOf(url, {
      index: this.view(),
      laneSets: this.board.laneSets,
      unreadable: [],
      repoOrders: this.board.repoOrders,
    });
    if (answer === null) throw new BoardError('invalid', `not a GitHub pull request URL: ${url}`);
    return answer;
  }

  verdict(pr: WorkPrKey): GateVerdict {
    const answer = this.gate(this.urls.get(pr) as string);
    return {
      waits: answer.waits.map(wait => ({ task: wait.card.id, on: wait.on.id, until: wait.until })),
      repoWaits: answer.repoWaits.map(wait => ({ task: wait.card.id, first: wait.first })),
    };
  }

  /** What the board decides when a task of a project with lanes is acted on: the daemon, with the board's own lanes. */
  context(task: Task): TaskContext | undefined {
    const laneSet = this.board.laneSets.get(task.projectId);
    return laneSet === undefined
      ? undefined
      : {
          now: this.board.now,
          actor: { kind: 'daemon' },
          standing: 'daemon',
          laneSet,
          index: this.view(),
          laneSets: this.board.laneSets,
        };
  }

  /** The keeper's write port: the board's own action rule on the copy; a refusal is thrown as the board throws it. */
  async act(id: TaskId, request: Parameters<typeof applyAction>[1]): Promise<unknown> {
    const task = this.tasks.get(id);
    const context = task === undefined ? undefined : this.context(task);
    if (task === undefined || context === undefined) throw new BoardError('invalid', `no lanes to act on ${id}`);
    const outcome = applyAction(task, request, context);
    if (outcome.task !== null) this.replace(outcome.task);
    return outcome;
  }

  /**
   * Writes the board's ONE state of each PR over every live row of it, the original spellings and task membership kept: stack
   * reconciliation, the gate's reads (repo order, built, merged) and the planned merges then all read the same PR state, never a
   * stale row of a task the PR was seen by earlier.
   */
  project(evidence: ReadonlyMap<WorkPrKey, Evidence>): void {
    for (const task of [...this.tasks.values()]) {
      const live = new Set<PrLink>(livePrs(task));
      let changed = false;
      const prs = prHistory(task).map(row => {
        const seen = live.has(row) ? evidence.get(keyOf(row)) : undefined;
        if (seen === undefined) return row;
        const next = observedAs(row, seen.link);
        if (JSON.stringify(next) === JSON.stringify(row)) return row;
        changed = true;
        return next;
      });
      if (changed) this.replace({ ...task, links: { ...task.links, prs } });
    }
  }

  /** One link as the board's merge handling leaves it: merged (a project without lanes has no lane moves to make, only the link). */
  private merged(task: Task, link: PrLink, seen: PrLink): Task {
    const update: PrUpdate = {
      link: [],
      observed: [
        {
          url: link.url,
          state: 'merged',
          draft: false,
          checks: seen.checks,
          checksSha: seen.checksRevision,
          mergedAt: this.board.now,
          mergeSha: PLANNED_MERGE_SHA,
        },
      ],
      releases: [],
      runningVersion: null,
    };
    const context = this.context(task);
    if (context !== undefined) return applyPrUpdate(task, update, context).task ?? task;
    const prs = prHistory(task).map(each =>
      each.url === link.url
        ? { ...each, state: 'merged' as const, mergedAt: this.board.now, mergeSha: PLANNED_MERGE_SHA }
        : each,
    );
    return { ...task, links: { ...task.links, prs } };
  }

  async planMerge(pr: WorkPrKey): Promise<void> {
    const seen = (this.evidence.get(pr) as Evidence).link;
    const unmerged = (task: Task): PrLink | undefined =>
      livePrs(task).find(link => link.state !== 'merged' && keyOf(link) === pr);
    const touched: TaskId[] = [];
    for (const task of this.view().cards) {
      const link = unmerged(task);
      if (link === undefined) continue;
      this.replace(this.merged(task, link, seen));
      touched.push(task.id);
    }
    // The build a green merge makes, asked of each task as the board holds it once every task of the PR has merged.
    for (const id of touched) {
      const task = this.tasks.get(id) as Task;
      const moved = await githubMoved(
        task,
        { task: null, nudges: [] },
        { now: this.board.now, actor: { kind: 'daemon' } },
        async held => blockedBy(held, this.view(), this.board.laneSets).map(ref => ({ ref })),
      );
      if (moved.task !== null) this.replace(moved.task);
    }
  }
}

/** Whether the board's one state of a PR is a PR ready to merge: open, finished, and green on a head it names (the board's own evidence rule). */
const readyEvidence = (evidence: Evidence): boolean =>
  !evidence.contested &&
  evidence.link.state === 'open' &&
  !evidence.link.draft &&
  mergedGreen({ links: { prs: [{ ...evidence.link, state: 'merged' }], branch: null, commits: [], docs: [] } });

export interface WorkTrainsPorts {
  /** The open board's tasks and the ones they name (the merge gate's own read), and one task in full (a spec's text). */
  readonly store: Pick<BoardStore, 'read' | 'many' | 'childrenOf' | 'get' | 'workAt'>;
  /** Each project's REAL lane set and repo order: the gate reads a legacy blocker through the first and the order of a card's PRs through the second. */
  readonly lanes: Pick<LaneSetSource, 'laneSet' | 'repoOrder'>;
  /** This machine's id (a wait on a task of another machine is no wait of a train). */
  readonly machineId: () => string | undefined;
  /** The injected clock's instant. */
  readonly now: () => string;
}

/** One PR of the board as the trains see it. */
interface Offered {
  readonly url: string;
  /** The shaped tasks that link it (readiness is asked of these), in task order. */
  readonly linking: Task[];
}

/** The PRs a shaped task links that the board's one state of the PR says are open, each once by the gate's identity. */
const offeredOf = (
  copy: BoardCopy,
  shaped: ReadonlySet<TaskId>,
  evidence: ReadonlyMap<WorkPrKey, Evidence>,
): ReadonlyMap<WorkPrKey, Offered> => {
  const offered = new Map<WorkPrKey, Offered>();
  const tasks = copy
    .view()
    .cards.filter(task => task.dropped === null && shaped.has(task.id))
    .sort((a, b) => compareIds(a.id, b.id));
  for (const task of tasks) {
    for (const link of livePrs(task)) {
      const key = keyOf(link);
      if (evidence.get(key)?.link.state !== 'open') continue;
      const there = offered.get(key);
      if (there === undefined) offered.set(key, { url: link.url, linking: [task] });
      else if (!there.linking.includes(task)) there.linking.push(task);
    }
  }
  return offered;
};

export class WorkTrainsRead {
  constructor(
    private readonly ports: WorkTrainsPorts,
    private readonly cap: number = DEFAULT_TRAIN_CAP,
  ) {}

  /** The board as the gate reads it, with every live task that has a spec read in full (the keeper reads a spec's text). */
  private async snapshot(): Promise<{ readonly snapshot: Snapshot; readonly unreadable: readonly TaskId[] }> {
    const open = await openWorking(this.ports.store);
    const hydrated = await Promise.all(
      open.cards.map(async task =>
        task.work?.kind === 'make' && task.dropped === null && task.work.stage !== 'done'
          ? ((await this.ports.store.get(task.id)) ?? task)
          : task,
      ),
    );
    const projects = [...new Set(hydrated.map(task => task.projectId))];
    const found = await Promise.all(
      projects.map(async (project: BoardProjectId) => [project, await this.ports.lanes.laneSet(project)] as const),
    );
    const laneSets: LaneSets = new Map(found.flatMap(([project, lanes]) => (lanes === null ? [] : [[project, lanes]])));
    return {
      snapshot: {
        cards: hydrated,
        machineId: this.ports.machineId() ?? hydrated[0]?.machineId ?? '',
        laneSets,
        repoOrders: await repoOrdersOf(hydrated, async project => await this.ports.lanes.repoOrder(project)),
        now: this.ports.now(),
      },
      unreadable: open.quarantined.map(task => task.id),
    };
  }

  async read(): Promise<WorkTrainsReport> {
    const { snapshot, unreadable } = await this.snapshot();
    const at = this.ports.now();
    if (unreadable.length > 0) return { at, cap: this.cap, unreadable: [...unreadable], trains: [], held: [] };
    const copy = new BoardCopy(snapshot);
    // ONE state per canonical PR, before anything reads the copy: the stack keeper, the gate and the Work transitions.
    const seenEarly = evidenceOf(copy.view());
    copy.project(seenEarly);
    const keeper = new StackKeeper({
      store: { ...this.ports.store, get: async id => copy.get(id) },
      machineId: () => snapshot.machineId,
      act: async (id, request) => await copy.act(id, request),
      diagnostics: { warn: () => undefined },
    });
    // The keeper reconciles every live make task with a spec, as its sweep does, and again until nothing changes: a row one task
    // removes can let another task's refused row be written, in whatever order the tasks come. A pass that changes nothing has settled;
    // the bound is the number of rows and tasks, since each pass that changes something removes or adds at least one.
    const bound = copy.view().cards.reduce((sum, task) => sum + task.dependsOn.length + 1, 2);
    for (let pass = 0; pass < bound; pass += 1) {
      const before = copy.version;
      for (const task of copy.view().cards.filter(each => each.work?.spec !== undefined)) {
        await keeper.reconcile(task.id, copy.view()).catch(() => undefined);
      }
      if (copy.version === before) break;
    }
    const units = unitTasksOf(copy.view().cards);
    const shaped = new Set(units.filter(unit => isEligible(unit.stage)).map(unit => unit.id));
    copy.evidence = new Map([...evidenceOf(copy.view()), ...seenEarly]);
    const offered = offeredOf(copy, shaped, copy.evidence);
    // The tasks that ship in each PR: the gate's own merge unit, the shaped ones (helpers and umbrella leads included).
    const membersOf = new Map<WorkPrKey, Task[]>();
    /** The WHOLE merge unit of each PR, unshaped tasks too: their claims still count against a train. */
    const wholeUnit = new Map<WorkPrKey, ReadonlySet<TaskId>>();
    for (const [key, pr] of offered) {
      copy.urls.set(key, pr.url);
      const unit = new Set(copy.gate(pr.url).unit.map(task => task.id));
      wholeUnit.set(key, unit);
      membersOf.set(
        key,
        copy
          .view()
          .cards.filter(task => unit.has(task.id) && shaped.has(task.id))
          .sort((x, y) => compareIds(x.id, y.id)),
      );
    }
    // W2's grouping: the same stage set its read asks for (closed proven bridge cards included), never the gate's open snapshot.
    const prsOfUnit = (ids: readonly TaskId[]): ReadonlySet<WorkPrKey> =>
      new Set([...membersOf].filter(([, members]) => members.some(task => ids.includes(task.id))).map(([key]) => key));
    const oversize = new Map<WorkPrKey, number>();
    const quarantined: TaskId[] = [];
    const eligible = await this.ports.store.workAt(UNIT_READ_STAGES, {
      onQuarantined: ids => quarantined.push(...ids),
    });
    if (quarantined.length > 0)
      return { at, cap: this.cap, unreadable: [...new Set(quarantined)], trains: [], held: [] };
    for (const unit of deriveUnits(unitTasksOf(eligible))) {
      const keys = prsOfUnit(unit.tasks);
      if (keys.size > this.cap) for (const key of keys) oversize.set(key, keys.size);
    }
    const prs: TrainPr[] = [...offered].map(([key, pr]) => {
      const members = membersOf.get(key) as Task[];
      // Readiness is the PR's: the board's one state of it, and the stage of each task that links it.
      const ready = readyEvidence(copy.evidence.get(key) as Evidence);
      const notReady = pr.linking.filter(task => !ready || units.find(unit => unit.id === task.id)?.stage !== 'work');
      const size = oversize.get(key);
      return {
        key,
        url: pr.url,
        project: (members[0] as Task).projectId,
        tasks: members.map(task => task.id),
        claims: copy
          .view()
          .cards.filter(task => wholeUnit.get(key)?.has(task.id) === true)
          .flatMap(claimsOf)
          .map(claim => ({ project: claim.card.projectId, path: claim.path })),
        ...(size !== undefined
          ? { held: { kind: 'oversize' as const, size, cap: this.cap } }
          : notReady.length > 0
            ? { held: { kind: 'building' as const, tasks: notReady.map(task => task.id) } }
            : {}),
      };
    });
    const plan = await composeTrains(prs, copy, this.cap);
    return { at, cap: this.cap, unreadable: [], trains: [...plan.trains], held: [...plan.held] };
  }
}
