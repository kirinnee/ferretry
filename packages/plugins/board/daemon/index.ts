import type { ConfigFileDef, StateFileDef } from '@ferretry/kernel/contract';
import { implementDaemon, type ToolHandler } from '@ferretry/kernel/manifest';
import { milliseconds, type Result } from '@ferretry/std';
import {
  type BoardApi,
  type BoardRefusal,
  type Task,
  type TaskActionRequest,
  BoardProjectIdSchema,
  CardMoved,
  CardMoving,
  TaskProgressToolInputSchema,
  type TaskView,
} from '../contract/index.ts';
import type { BoardConfig } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { BOARD_DB_WORKER_URL } from './adapters/store/lazy-db.ts';
import { assemble, type BoardDefs } from './wiring.ts';
import { type BoardCaller, BoardError, BOARD_SWEEP_INTERVAL_MS, cardWaits } from './lib/board/index.ts';
import { boardRoutes } from './routes/board.ts';
import { topicRoutes } from './routes/topics.ts';
import { workRoutes, workSubsystem } from './routes/work.ts';
import { findRoutes } from './routes/find.ts';
import { workPlanRoutes } from './routes/work-plan.ts';
import { workUnitsRoutes } from './routes/work-units.ts';
import { workTrainsRoutes } from './routes/work-trains.ts';
import { workJoinRoutes } from './routes/work-join.ts';
import { projectHistoryRoutes } from './routes/project-history.ts';
import { boardProjectRoutes } from './routes/projects.ts';
import { boardHooks, boardSubscribers } from './hooks-wiring.ts';
import { projectNeeds } from './project-needs-wiring.ts';
import { buildWorkReadings } from './work-routes-wiring.ts';
import { reraiseBoardError } from './routes/http.ts';

const stateOf = (name: string): StateFileDef =>
  manifest.data.state.find(file => file.name === name) as unknown as StateFileDef;

const refusalOf = (error: unknown): BoardRefusal => {
  if (error instanceof BoardError) {
    const code: BoardRefusal['code'] =
      error.code === 'not-found'
        ? 'not-found'
        : error.code === 'forbidden'
          ? 'forbidden'
          : error.code === 'invalid'
            ? 'invalid'
            : 'refused';
    return { code, message: error.message };
  }
  throw error;
};

/** The parts of a progress write, without the id it names (`task` or, from an old instruction, `task`). */
const progressParts = ({ now, doneSoFar, next }: { now?: string; doneSoFar?: string; next?: string }) => ({
  ...(now === undefined ? {} : { now }),
  ...(doneSoFar === undefined ? {} : { doneSoFar }),
  ...(next === undefined ? {} : { next }),
});

/**
 * Board's daemon half (§2.3): tasks for the work you ask for, with each task's progress and its PRs. A task is read-only
 * status; the owner's yes to a spec reaches it through Asks before the ask is closed.
 */
export default implementDaemon(manifest, {
  // The cards' database thread: `fyd --check` starts and stops it, so a binary that did not carry it is seen at once.
  workers: { 'board-db': BOARD_DB_WORKER_URL },
  build: ctx => {
    const { kernel } = ctx;
    const defs: BoardDefs = {
      boards: stateOf('boards') as BoardDefs['boards'],
      sweep: stateOf('sweep') as BoardDefs['sweep'],
      answers: stateOf('answers') as BoardDefs['answers'],
      roundsSwitch: stateOf('rounds-switch') as BoardDefs['roundsSwitch'],
      heldLines: stateOf('held-lines') as BoardDefs['heldLines'],
      config: manifest.data.config[0] as unknown as ConfigFileDef<BoardConfig>,
    };
    // The planner is built after the world (it reads its store); a write before then has nothing to wake.
    let kickPlanner = (): void => undefined;
    const world = assemble({
      kernel,
      asks: ctx.needs.asks,
      ferrets: ctx.needs.ferrets,
      projects: () => ctx.uses.projects.current(),
      conversation: () => ctx.uses.conversation.current(),
      // `card.moving`: takers say yes or no to a task changing lanes, asked by the service at its one write, whatever
      // moved the task; the first no wins, with its reason.
      moving: async ({ card: task, ...rest }) => await ctx.hooks.decide(CardMoving, { task: task, ...rest }),
      moved: ({ card: task, ...rest }) => kernel.events.publish(CardMoved, { task: task, ...rest }),
      product: 'ferretry',
      defs,
      // Any board write wakes the planner: a freed block or a new task may let something start.
      onChanged: () => kickPlanner(),
    });
    const { service } = world;
    // An owner's answer to an ask the board raised (a spec's yes, a topic's word) reaches the board BEFORE Asks marks it answered;
    // a refusal leaves the ask open.
    ctx.needs.asks.registerSource({ apply: world.applyAnswer });

    // Retention (CORE-20) takes the task kind from here; the host withdraws it on stop, and the cancel does the same.
    kernel.lifecycle.onStop(kernel.retention.offer(world.archivable));

    const acting = {
      board: (query: Parameters<typeof service.board>[0]) => service.board(query),
      ids: () => service.ids(),
      mergeGate: (pr: string) => service.mergeGate(pr),
      card: (id: Task['id']) => service.card(id),
      create: (request: Parameters<typeof service.create>[0], caller: BoardCaller, requestId?: string) =>
        service.create(request, caller, requestId),
      act: async (id: Task['id'], request: TaskActionRequest, caller: BoardCaller, requestId?: string) =>
        await service.act(id, request, caller, requestId),
      skip: (request: Parameters<typeof service.skip>[0], caller: BoardCaller) => service.skip(request, caller),
      start: world.start,
    };

    const api: BoardApi = {
      card: async id => {
        try {
          return (await service.card(id)).card;
        } catch (error) {
          if (error instanceof BoardError && error.code === 'not-found') return undefined;
          throw error;
        }
      },
      cards: async query => (await service.board(query)).cards,
      cardsPage: async query => {
        const page = await service.board(query);
        return { cards: page.cards, nextCursor: page.nextCursor };
      },
      orphanedCards: world.orphanedCards,
      cardWaits: async () => await cardWaits(await service.sweepBoard(), id => world.store.get(id)),
      focusOf: world.focusCard,
      create: async (by, request) => await settle(async () => (await service.create(request, callerOf(by))).card),
      act: async (by, id, request) => await settle(async () => (await acting.act(id, request, callerOf(by))).card),
      progress: async (by, id, parts) =>
        await settle(async () => (await acting.act(id, { action: 'edit', progress: parts }, callerOf(by))).card),
      heldBy: world.heldBy,
      switchOf: async project => await world.switches.read(BoardProjectIdSchema.parse(project)),
      projectOf: async ferret => await world.projectBoards.projectOf(ferret),
      mergeGate: async pr => await service.mergeGate(pr),
      work: world.outcomes.port(settle),
    };

    // ── the planner, the work units, the merge trains and the join read (E5: the planner starts nothing) ─────────
    const work = buildWorkReadings({ ctx, world, config: defs.config, roundsSwitch: defs.roundsSwitch });
    kickPlanner = work.kick;

    // ── jobs: the sweep, the answers' drain, the GitHub watch ─────────────────────────────────────────────────
    kernel.jobs.add({
      id: 'board-sweep',
      schedule: { every: milliseconds(BOARD_SWEEP_INTERVAL_MS) },
      run: async signal => {
        await world.sweepTick(signal);
      },
    });
    // The marks left from before a restart (a crash, the last writes before a stop) are taken with no write and no search.
    kernel.lifecycle.onStop(async () => await world.closeSearchIndex());
    kernel.jobs.add({
      id: 'board-search-index',
      schedule: { onceAfterStart: true },
      run: async () => {
        world.kickSearchIndex();
      },
    });
    kernel.jobs.add(work.planJob);
    kernel.jobs.add({
      id: 'board-answers',
      schedule: { onceAfterStart: true },
      run: async signal => {
        await world.drainAnswers(signal);
      },
    });
    // The GitHub watch: a first tick 20 s after start, then one 30 s (±10%) after each tick finishes. The Unfiled
    // refile also runs once a second after start, whether or not the watch is on.
    const github = world.watch.jobs(async (ms, signal) => {
      await kernel.clock.sleep(milliseconds(ms), signal);
    });
    if (world.watchEnabled()) kernel.jobs.add(github.watch);
    kernel.jobs.add(github.refile);

    const needsRead = projectNeeds({
      waiting: world.waiting,
      asks: ctx.needs.asks,
      projectFacts: world.projectFacts,
      links: world.askLinks,
      nowMs: () => kernel.clock.nowMs(),
    });
    const projects = boardProjectRoutes(world.projectBoards, world.switches, needsRead.reader);

    const writeProgress: ToolHandler = async (call, input) => {
      const asked = TaskProgressToolInputSchema.safeParse(input);
      if (!asked.success) return { text: 'task_progress takes a task and any of now, doneSoFar, next', isError: true };
      if (call.credential?.tokenClass !== 'ferret')
        return { text: 'only a ferret writes a task’s progress', isError: true };
      const id = asked.data.task;
      const parts = progressParts(asked.data);
      const result = await api.progress(call.credential.ferret, id, parts);
      return result.ok ? { text: `${id} progress written` } : { text: result.error.message, isError: true };
    };

    return {
      routes: {
        ...boardRoutes(acting),
        ...workRoutes(workSubsystem(world.work, world.spec)),
        ...findRoutes({
          page: query => world.find.page(query),
          delta: query => world.find.delta(query),
          counts: query => world.counts.counts(query),
          history: (id, query) => world.find.history(id, query),
        }),
        ...topicRoutes(world.topics),
        ...projectHistoryRoutes({ page: query => world.projectHistory.page(query) }),
        ...projects,
        ...workPlanRoutes(work.planner),
        ...workUnitsRoutes(work.units),
        ...workTrainsRoutes(work.trains),
        ...workJoinRoutes(work.join),
      },
      tools: {
        task_progress: writeProgress,
      },
      provides: { board: api },
      hooks: boardHooks({
        kernel,
        world,
        kickPlanner: () => kickPlanner(),
        planningSkill: stateOf('planning-skill'),
      }),
      subscribers: boardSubscribers({
        world,
        manifestId: manifest.id,
        asksChanged: () => needsRead.asksChanged(),
      }),
    };
  },
});

const callerOf = (by: string): BoardCaller => (by === 'owner' ? { kind: 'owner' } : { kind: 'ferret', ferret: by });

const settle = async <T>(work: () => Promise<T>): Promise<Result<T, BoardRefusal>> => {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error: refusalOf(error) };
  }
};

void reraiseBoardError;
export type { TaskView };

/** The pure work scheduler (C65): blocks, graph, priority, assign, owner-decision ranking. Not wired to storage yet. */
export * as workScheduler from './lib/work/index.ts';
