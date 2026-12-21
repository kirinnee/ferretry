import { ALLOW, type StateFileDef } from '@ferretry/kernel/contract';
import { implementDaemon, type ToolHandler } from '@ferretry/kernel/manifest';
import { milliseconds, type Result } from '@ferretry/std';
import type { ConfigFileDef } from '@ferretry/kernel/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import {
  type BoardApi,
  type BoardRefusal,
  type Task,
  type TaskActionRequest,
  BoardProjectIdSchema,
  CardMoved,
  CardMoving,
  RoundRoles,
  WorkDispatch,
  type TaskRef,
  CardProgressToolInputSchema,
  TaskProgressToolInputSchema,
  type TaskView,
} from '../contract/index.ts';
import type { BoardConfig, TaskId } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { boardArchiveKeeps } from './adapters/archive-keeps.ts';
import { BOARD_DB_WORKER_URL } from './adapters/store/lazy-db.ts';
import { boardLaunchParts } from './launch-wiring.ts';
import { BoardReferenceCatalog } from './adapters/reference-catalog.ts';
import { boardAgendaContext } from './adapters/agenda-context.ts';
import { assemble, type BoardDefs, machineIdOf } from './wiring.ts';
import { cardWaits } from './lib/board/card-waits.ts';
import { type BoardCaller, BoardError, BOARD_SWEEP_INTERVAL_MS } from './lib/board/index.ts';
import { boardRoutes } from './routes/board.ts';
import { topicRoutes } from './routes/topics.ts';
import { workRoutes, workSubsystem } from './routes/work.ts';
import { findRoutes } from './routes/find.ts';
import { workPlanRoutes } from './routes/work-plan.ts';
import { workUnitsRoutes } from './routes/work-units.ts';
import { WorkUnitsRead } from './lib/work/units-read.ts';
import { workTrainsRoutes } from './routes/work-trains.ts';
import { WorkTrainsRead } from './lib/work/trains-read.ts';
import { workJoinRead } from './work-join-wiring.ts';
import { workJoinRoutes } from './routes/work-join.ts';
import { WORK_PLAN_INTERVAL_MS, WORK_PLAN_JOB } from './lib/work/plan-job.ts';
import { HandOverSender } from './adapters/hand-over-send.ts';
import { ConversationMessages } from './adapters/messages.ts';
import { boardTell, workPlanner } from './work-wiring.ts';
import { dispatchLine } from './lib/work/dispatch.ts';
import { KickGate } from './lib/work/kick-gate.ts';
import { projectHistoryRoutes } from './routes/project-history.ts';
import { boardProjectRoutes } from './routes/lanes.ts';
import { projectNeeds } from './project-needs-wiring.ts';
import { reraiseBoardError } from './routes/http.ts';

const stateOf = (name: string): StateFileDef =>
  manifest.data.state.find(file => file.name === name) as unknown as StateFileDef;

const refusalOf = (error: unknown): BoardRefusal => {
  if (error instanceof BoardError) {
    const code: BoardRefusal['code'] =
      error.code === 'not-found'
        ? 'not-found'
        : error.code === 'forbidden' || error.code === 'owner-gate'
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
 * Board's daemon half (§2.3): tasks and lanes for the work you ask for, with each task's progress and its PRs.
 *
 * #1552: a task is read-only status. It never asks; its gate entry is an obligation Asks shows,
 * and an answer to it moves the task first, as the owner, before the ask is closed.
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
      version: manifest.version,
      defs,
      // Any board write wakes the planner: a freed block or a new task may let something start.
      onChanged: () => kickPlanner(),
    });
    const { service } = world;
    // An owner's answer to an ask the board raised (a gate, a lane proposal) reaches the board BEFORE Asks marks it answered
    // (#1552: the task moves first); a refusal leaves the ask open.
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
        await service.act(id, request, caller, undefined, requestId),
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
      laneSets: world.laneSets,
      orphanedCards: world.orphanedCards,
      cardWaits: async () => cardWaits(await service.sweepBoard()),
      focusOf: world.focusCard,
      create: async (by, request) => await settle(async () => (await service.create(request, callerOf(by))).card),
      act: async (by, id, request) => await settle(async () => (await acting.act(id, request, callerOf(by))).card),
      progress: async (by, id, parts) =>
        await settle(async () => (await acting.act(id, { action: 'edit', progress: parts }, callerOf(by))).card),
      heldBy: world.heldBy,
      switchOf: async project => await world.switches.read(BoardProjectIdSchema.parse(project)),
      projectOf: async ferret => await world.lanes.projectOf(ferret),
      mergeGate: async pr => await service.mergeGate(pr),
      work: { windowEnded: async (watch, end) => await settle(async () => await world.prove.windowEnded(watch, end)) },
    };

    // ── the planner: who would run, and who waits or failed (E5: it starts nothing) ─────────────────────────────
    const planner = workPlanner(
      {
        kernel,
        store: world.store,
        service,
        obligations: world.obligations,
        ferrets: ctx.needs.ferrets,
        machineId: () => machineIdOf(kernel),
        config: () => kernel.config.file(defs.config),
        usage: () => ctx.uses.usage.current(),
        projects: () => ctx.uses.projects.current(),
        // Loops (the round runner) contributes the live round ferrets through Board's own hook `board.round-roles`; Board never imports it.
        roundRoles: () => ctx.hooks.contributions(RoundRoles).map(contribution => contribution.item),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      {
        ferrets: ctx.needs.ferrets,
        focus: async (ferret, task) => {
          await world.focus.setFocus(ferret, { id: task.id } as TaskRef, task.title, { anchor: true });
        },
        tell: boardTell(
          new ConversationMessages(() => ctx.uses.conversation.current(), ctx.needs.ferrets, world.helpers, {
            warn: message => kernel.log.warn(message),
          }),
        ),
        // A unit's next step goes straight to its agent as one durable send, followed to Ferrets' own fate (E6h item 7).
        handOver: new HandOverSender(
          () => ctx.uses.conversation.current(),
          () => Date.parse(kernel.clock.now()),
          { warn: message => kernel.log.warn(message) },
        ),
        // Loops (the round runner, the watch timer) contributes the takers of the orders for work no single ferret holds.
        takers: () => ctx.hooks.contributions(WorkDispatch).map(contribution => contribution.item),
        bin: 'fy',
      },
    );
    // A burst of board writes and ferret changes is ONE run of the job, a moment later: never one run each, back to back.
    const gate = new KickGate({
      kick: () => kernel.jobs.kick(WORK_PLAN_JOB),
      sleep: async (ms, signal) => await kernel.clock.sleep(milliseconds(ms), signal),
      onError: error => kernel.log.warn(`the planner kick failed: ${String(error)}`),
    });
    kernel.lifecycle.onStop(() => gate.stop());
    kickPlanner = () => gate.request();
    // ── the work units: which tasks one agent builds on one branch (W2: a reading) ─────────────────────────────
    const units = new WorkUnitsRead({
      store: world.store,
      now: () => kernel.clock.now() as string,
    });
    // ── the merge trains: which ready units merge together (W3: a reading) ───────────────────────────────────
    const trains = new WorkTrainsRead({
      store: world.store,
      lanes: world.lanes,
      machineId: () => machineIdOf(kernel),
      now: () => kernel.clock.now() as string,
    });
    const join = workJoinRead({
      roundRoles: () => ctx.hooks.contributions(RoundRoles).map(contribution => contribution.item),
      standing: (caller, task) => world.service.standing(caller, task),
      store: world.store,
      lanes: world.lanes,
      machineId: () => machineIdOf(kernel),
      running: async () => new Set((await ctx.needs.ferrets.list({ live: true })).map(ferret => ferret.id as string)),
      now: () => kernel.clock.now() as string,
    });

    // ── jobs: the sweep, the gates' reconcile, the GitHub watch ─────────────────────────────────────────────────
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
    kernel.jobs.add({
      id: WORK_PLAN_JOB,
      schedule: { every: milliseconds(WORK_PLAN_INTERVAL_MS) },
      run: async () => {
        const line = dispatchLine((await planner.tick()).dispatch);
        if (line !== undefined) kernel.log.info(line);
      },
    });
    kernel.jobs.add({
      id: 'board-gates',
      schedule: { onceAfterStart: true },
      run: async signal => {
        await world.gateReconcile(signal);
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
      service,
      waiting: world.waiting,
      asks: ctx.needs.asks,
      laneFacts: world.laneFacts,
      links: world.askLinks,
      nowMs: () => kernel.clock.nowMs(),
    });
    const lanes = boardProjectRoutes(
      world.lanes,
      world.switches,
      {
        nameOf: async ferret => (await ctx.needs.ferrets.get(ferret as FerretId))?.name ?? ferret,
        helperRefusal: async ferret => {
          const lead = await world.helpers.leadOf(ferret);
          return lead === undefined ? null : "You are a helper, so you can't edit the board lanes. Ask your lead.";
        },
      },
      needsRead.reader,
    );

    const writeProgress: ToolHandler = async (call, input) => {
      const asked = TaskProgressToolInputSchema.safeParse(input);
      const asOld = asked.success ? undefined : CardProgressToolInputSchema.safeParse(input);
      const wanted = asked.success
        ? { id: asked.data.task, ...progressParts(asked.data) }
        : asOld?.success === true
          ? { id: asOld.data.card, ...progressParts(asOld.data) }
          : undefined;
      if (wanted === undefined)
        return { text: 'task_progress takes a task and any of now, doneSoFar, next', isError: true };
      if (call.credential?.tokenClass !== 'ferret')
        return { text: 'only a ferret writes a task’s progress', isError: true };
      const { id, ...parts } = wanted;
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
        ...lanes,
        ...workPlanRoutes(planner),
        ...workUnitsRoutes(units),
        ...workTrainsRoutes(trains),
        ...workJoinRoutes(join),
      },
      tools: {
        task_progress: writeProgress,
        // The old name of `task_progress`, on the same handler: it takes the input an old instruction hands it.
        card_progress: writeProgress,
      },
      provides: { board: api },
      hooks: {
        'start.decide': () => ALLOW,
        'agenda.context:board': boardAgendaContext({
          focusOf: async ferret => await world.focus.focusOf(ferret),
          card: async id => await service.card(id).catch(() => undefined),
          asking: async id => await world.gates.asking(id),
          machineId: () => machineIdOf(kernel),
        }),
        // What still runs on a topic, asked of Board when Asks decides whether to archive it (`topic.activity`).
        'topic.activity:board': world.topicHooks.activity,
        'sitrep.lines': () => [{ id: 'board', order: 50, item: { lines: async ferret => await world.lines(ferret) } }],
        // Board's tasks are work Conversation's search finds (`fy search`, `search_work`).
        // read-scoped: none — Board hands over its tasks raw; Conversation scrubs every text through the read-scoped redaction before it indexes or shows it
        'search.sources': () => [{ id: 'board', item: world.workSource }],
        // The `&` menu of a ferret's composer (reference.catalog): the ferret's tasks. Read-scoped: none — Conversation masks the answer.
        'reference.catalog:&': new BoardReferenceCatalog(service),
        // The session archive (Ferrets): every task's owner, assignee, drop and lane category, read afresh each pass.
        // Off until the owner names an age; a read that fails keeps every ferret live.
        'session.archive-keeps': () => [{ id: 'board', item: boardArchiveKeeps(service) }],
        // What a launch's compaction texts say of the ferret's task (core's frame, Board's words), only while Board is on.
        'launch.parts': () => boardLaunchParts(kernel, stateOf('planning-skill')),
        // A turn ended (Conversation): the turn-end and gate checks of today (fyd.ts:10727-10783).
        'turn.ended': async payload => {
          await world.turnEnded(payload.ferret);
        },
        // A ferret started (Ferrets): its task, as today's SessionCards made it.
        // A ferret was archived (Ferrets, once CORE-21 emits it): its steps are archived with it.
        'ferret.changed': async payload => {
          await world.ferretArchived(payload);
          kickPlanner();
        },
        'ferret.started': async payload => {
          await world.ferretStarted(payload);
          kickPlanner();
        },
      },
      subscribers: {
        // Anything about the machine's asks changed: the tasks' asks are read once more, then kept until the next change.
        'asks.v2.changed': () => {
          world.asksChanged();
          needsRead.asksChanged();
        },
        // A watch started on a task (Loops): the topic the task hangs on is brought back if it was archived.
        'loops.v1.watch-started': async started => {
          // Loops names the task by its id as Board wrote it; an id Board does not hold wakes nothing.
          await world.topicHooks.watchStarted(started.task as TaskId);
        },
        'asks.v2.answered': async wake => {
          if (wake.raiser !== manifest.id) return;
          // A wake-up is never the truth: the answers feed is read from the board's durable cursor, and every answer past
          // it (this one, and any recorded while the board was off) goes through the SAME apply as the hook, once by its
          // answer id; the tasks' asks then follow.
          await world.drainAnswers();
        },
      },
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
