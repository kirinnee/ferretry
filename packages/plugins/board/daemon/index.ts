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
  Course,
  LoopNowSources,
  RoundRoles,
  WorkDispatch,
  type TaskRef,
  type TaskResponse,
  TaskProgressToolInputSchema,
  type TaskView,
} from '../contract/index.ts';
import type { BoardConfig, TaskId } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { boardArchiveKeeps } from './adapters/archive-keeps.ts';
import { projectRepository } from './adapters/project-repository.ts';
import { ScheduledFerrets } from './adapters/scheduled-ferrets.ts';
import { startRefusal } from './adapters/may-start.ts';
import { BOARD_DB_WORKER_URL } from './adapters/store/lazy-db.ts';
import { boardLaunchParts } from './launch-wiring.ts';
import { BoardReferenceCatalog } from './adapters/reference-catalog.ts';
import { boardAgendaContext } from './adapters/agenda-context.ts';
import { familyReads } from './find/index.ts';
import { assemble, type BoardDefs, machineIdOf } from './wiring.ts';
import { StateModeStore, type ModesStateFile } from '@ferretry/plugin-conversation/contract';
import { workModeRoutes, workModeService, workOnFor } from './work-mode.ts';
import { type BoardCaller, BoardError, BOARD_SWEEP_INTERVAL_MS, cardWaits } from './lib/board/index.ts';
import { boardRoutes } from './routes/board.ts';
import { followRoutes } from './routes/follows.ts';
import { topicRoutes } from './routes/topics.ts';
import { triageNewRoutes } from './routes/triage-new.ts';
import { noticeRoutes } from './routes/notices.ts';
import { TaskTakes } from './lib/notices/task-takes.ts';
import { beganLine, waitsLine } from './lib/lead-news/words.ts';
import { NOTICE_BEAT_MS } from './lib/notices/service.ts';
import { StartingTasks } from './lib/work/borders.ts';
import { boardPlaces } from './places.ts';
import { withPlaces, workRoutes, workSubsystem } from './routes/work.ts';
import { designCommentRoutes } from './routes/design-comments.ts';
import { designRoutes } from './routes/designs.ts';
import { DESIGNS_DB_WORKER_URL } from './design-wiring.ts';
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
import { dispatchLine } from './lib/work/reconciler.ts';
import { KickGate } from './lib/work/kick-gate.ts';
import { LOOP_NOW_INTERVAL_MS, LoopNowFeed } from './lib/work/loop-now-feed.ts';
import { FerretsNames } from './adapters/ferrets.ts';
import { spokenName } from './ferret-words.ts';
import { projectHistoryRoutes } from './routes/project-history.ts';
import { onItself, taskMergeRoutes } from './routes/task-merge.ts';
import { boardProjectRoutes } from './routes/projects.ts';
import { projectNeeds } from './project-needs-wiring.ts';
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
  workers: { 'board-db': BOARD_DB_WORKER_URL, 'designs-db': DESIGNS_DB_WORKER_URL },
  build: ctx => {
    const { kernel } = ctx;
    const defs: BoardDefs = {
      boards: stateOf('boards') as BoardDefs['boards'],
      defaultOn: stateOf('default-on') as BoardDefs['defaultOn'],
      sweep: stateOf('sweep') as BoardDefs['sweep'],
      answers: stateOf('answers') as BoardDefs['answers'],
      heldLines: stateOf('held-lines') as BoardDefs['heldLines'],
      leadNews: stateOf('lead-news') as BoardDefs['leadNews'],
      pulls: stateOf('pulls') as BoardDefs['pulls'],
      pullNotices: stateOf('pull-notices') as BoardDefs['pullNotices'],
      reviews: stateOf('reviews') as BoardDefs['reviews'],
      loops: stateOf('loops') as BoardDefs['loops'],
      config: manifest.data.config[0] as unknown as ConfigFileDef<BoardConfig>,
    };
    // Work mode (per ferret): its own small file; a helper follows its lead; a switch that cannot be read counts as on.
    const workModes = new StateModeStore(kernel.state, stateOf('modes') as ModesStateFile);
    const workOn = workOnFor(workModes, ctx.needs.ferrets);
    // The planner is built after the world (it reads its store); a write before then has nothing to wake.
    let kickPlanner = (): void => undefined;
    /** The zone the owner's day is read in: what was spent today, and what the owner said for today. */
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const starting = new StartingTasks();
    const places = boardPlaces(() => ctx.uses.places.current());
    const world = assemble({
      kernel,
      asks: ctx.needs.asks,
      places,
      ferrets: ctx.needs.ferrets,
      projects: () => ctx.uses.projects.current(),
      runtimes: () => ctx.uses.runtimes.current(),
      conversation: () => ctx.uses.conversation.current(),
      // `card.moving`: takers say yes or no to a task changing lanes, asked by the service at its one write, whatever
      // moved the task; the first no wins, with its reason.
      moving: async ({ card: task, ...rest }) => await ctx.hooks.decide(CardMoving, { task: task, ...rest }),
      moved: ({ card: task, ...rest }) => kernel.events.publish(CardMoved, { task: task, ...rest }),
      product: 'ferretry',
      roundRoles: () => ctx.hooks.contributions(RoundRoles).map(contribution => contribution.item),
      course: () => ctx.hooks.contributions(Course).map(contribution => contribution.item),
      defs,
      workOn,
      // Any board write wakes the planner: a freed block or a new task may let something start.
      onChanged: () => kickPlanner(),
      zone,
      // A plan is written for its task, not for a loop, and is never refused for one. While Loops is on it is put in order, so a loop started later reads the plan the owner said yes to.
      rounds: {
        inUse: () => false,
        readable: () => ctx.hooks.contributions(RoundRoles).length > 0,
        repositoryOf: projectRepository(() => ctx.uses.projects.current(), kernel),
      },
    });
    const { service } = world;
    // An owner's answer to an ask the board raised (a spec's yes, a topic's word) reaches the board BEFORE Asks marks it answered;
    // a refusal leaves the ask open.
    ctx.needs.asks.registerSource({ apply: world.applyAnswer, wordsWith: world.wordsWith, late: world.lateAnswer });

    // Retention (CORE-20) takes the task kind from here; the host withdraws it on stop, and the cancel does the same.
    kernel.lifecycle.onStop(kernel.retention.offer(world.archivable));

    const acting = {
      board: (query: Parameters<typeof service.board>[0]) => service.board(query),
      ids: () => service.ids(),
      mergeGate: (pr: string) => service.mergeGate(pr),
      // One task's own read says where it went, or what came to it.
      card: async (id: Task['id']) => await world.merges.told(await service.card(id)),
      create: async (request: Parameters<typeof service.create>[0], caller: BoardCaller, requestId?: string) => {
        await world.merges.requireNamed([request.parent?.id, ...request.dependsOn.map(wait => wait.task.id)]);
        return await service.create(request, caller, requestId);
      },
      act: async (
        id: Task['id'],
        request: TaskActionRequest,
        caller: BoardCaller,
        requestId?: string,
      ): Promise<TaskResponse> => {
        const act = async (on: Task['id']) =>
          await world.merges.told(await service.act(on, request, caller, requestId));
        await world.merges.requireNamed([
          request.action === 'depend'
            ? request.task.id
            : request.action === 'reparent'
              ? request.parent?.id
              : undefined,
        ]);
        // A number that was joined into another task leads there.
        const elsewhere = await world.merges.acts(id, request, caller, requestId, { act, card: acting.card });
        return elsewhere ?? (await act(id));
      },
      skip: (request: Parameters<typeof service.skip>[0], caller: BoardCaller) => service.skip(request, caller),
      start: world.start,
      startState: world.startState,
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
      leadsTold: (teller, all, looks) => world.leadsTold.tell(teller, all, looks),
      // The board reminds nobody: there is no reminder to name.
      remindedAt: async () => ({}),
      cardWaits: async () => await cardWaits(await service.sweepBoard(), id => world.store.get(id)),
      focusOf: world.focusCard,
      create: async (by, request) => await settle(async () => (await service.create(request, callerOf(by))).card),
      act: async (by, id, request) => await settle(async () => (await acting.act(id, request, callerOf(by))).card),
      progress: async (by, id, parts) =>
        await settle(async () => (await acting.act(id, { action: 'edit', progress: parts }, callerOf(by))).card),
      heldBy: world.heldBy,
      ...familyReads(world.store),
      switchOf: async project => await world.switches.read(BoardProjectIdSchema.parse(project)),
      projectOf: async ferret => await world.projectBoards.projectOf(ferret),
      mergeGate: async pr => await service.mergeGate(pr),
      work: world.outcomes.port(settle),
      pullNotices: world.notices.way,
      say: world.othersWords,
    };

    // ── the planner: who would run, and who waits or failed (E5: it starts nothing) ─────────────────────────────
    const planner = workPlanner(
      {
        kernel,
        store: world.store,
        ferrets: ctx.needs.ferrets,
        machineId: () => machineIdOf(kernel),
        config: () => kernel.config.file(defs.config),
        usage: () => ctx.uses.usage.current(),
        projects: () => ctx.uses.projects.current(),
        course: () => ctx.hooks.contributions(Course).map(contribution => contribution.item),
        zone,
        dayLimit: world.dayLimit,
      },
      {
        ferrets: ctx.needs.ferrets,
        focus: async (ferret, task) => {
          await world.focus.setFocus(ferret, { id: task.id } as TaskRef, task.title, { anchor: true });
        },
        tell: boardTell(
          new ConversationMessages(
            () => ctx.uses.conversation.current(),
            ctx.needs.ferrets,
            world.helpers,
            { warn: message => kernel.log.warn(message) },
            {
              refusal: async ferret => await startRefusal(ctx.needs.ferrets, ferret),
              resume: async ferret => await new ScheduledFerrets(ctx.needs.ferrets).resume(ferret),
              note: async (task, text, requestId) => {
                await service.act(task as TaskId, { action: 'note', text }, { kind: 'daemon' }, requestId);
              },
            },
          ),
        ),
        waits: async (task, why) =>
          await world.leadNews.tell(task, 'waits', waitsLine(task, why), task.assignee === null),
        // In the place of the line that says it waits, when the lead has not read that one yet.
        began: async (task, ferret) =>
          await world.leadNews.tell(
            task,
            'waits',
            beganLine(task, (await spokenName(new FerretsNames(ctx.needs.ferrets), ferret)) ?? 'A ferret'),
          ),
        // A unit's next step goes straight to its agent as one durable send, read back from the Mailbox's own ledger (E6h item 7).
        handOver: new HandOverSender(() => ctx.uses.conversation.current(), {
          warn: message => kernel.log.warn(message),
        }),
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
      projects: world.projectBoards,
      machineId: () => machineIdOf(kernel),
      now: () => kernel.clock.now() as string,
    });
    const join = workJoinRead({
      course: () => ctx.hooks.contributions(Course).map(contribution => contribution.item),
      standing: (caller, task) => world.service.standing(caller, task),
      store: world.store,
      projects: world.projectBoards,
      machineId: () => machineIdOf(kernel),
      running: async () => new Set((await ctx.needs.ferrets.list({ live: true })).map(ferret => ferret.id as string)),
      now: () => kernel.clock.now() as string,
    });

    // ── where each task's loop is (Loops contributes `board.loop-now`): a card's line "now" ──
    const loopNowFeed = new LoopNowFeed({
      sources: () => ctx.hooks.contributions(LoopNowSources).map(contribution => contribution.item),
      board: world.loopNow,
      nameOf: async ferret => await new FerretsNames(ctx.needs.ferrets).nameOf(ferret),
      announce: world.relane,
      nowMs: () => Date.parse(kernel.clock.now() as string),
      warn: message => kernel.log.warn(message),
    });
    kernel.lifecycle.onStop(() => loopNowFeed.stop());

    // ── jobs: the sweep, the answers' drain, the GitHub watch ─────────────────────────────────────────────────
    // The boot ask, and the tick that heals a lost push: Loops's whole answer; a task it does not name loses its line.
    kernel.jobs.add({
      id: 'board-loop-now',
      schedule: { every: milliseconds(LOOP_NOW_INTERVAL_MS) },
      run: async () => {
        await loopNowFeed.refresh();
      },
    });
    kernel.jobs.add({
      id: 'board-loop-now-boot',
      schedule: { onceAfterStart: true },
      run: async () => {
        await loopNowFeed.refresh();
      },
    });
    kernel.jobs.add({
      id: 'board-loops-stand',
      schedule: { onceAfterStart: true },
      run: async () => {
        await world.loopsStand();
      },
    });
    kernel.jobs.add({
      id: 'board-dropped-asks',
      schedule: { onceAfterStart: true },
      run: async () => {
        await world.droppedAsks();
      },
    });
    kernel.jobs.add({
      id: 'board-missed-done',
      schedule: { onceAfterStart: true },
      run: async () => {
        await world.missed.look();
      },
    });
    kernel.jobs.add({
      id: 'board-sweep',
      schedule: { every: milliseconds(BOARD_SWEEP_INTERVAL_MS) },
      run: async signal => {
        await world.missed.through();
        await world.sweepTick(signal);
      },
    });
    // Whoever a pull request waits for is told, and told again: also what a stop of the daemon left between the writing and the sending.
    kernel.jobs.add({
      id: 'board-pull-notices',
      schedule: { every: milliseconds(NOTICE_BEAT_MS) },
      run: async () => {
        await world.notices.beat();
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
        // A task whose done was missed is not given to another ferret.
        await world.missed.through();
        // A ferret that runs again gets what the owner decided meanwhile.
        await world.leadLines.look();
        const line = dispatchLine((await planner.tick()).dispatch);
        if (line !== undefined) kernel.log.info(line);
      },
    });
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

    const workMode = workModeService(
      workModes,
      ctx.needs.ferrets,
      () => String(kernel.clock.now()),
      () => ctx.uses.conversation.current(),
      message => kernel.log.warn(message),
    );

    const works = withPlaces(workSubsystem(world.work, world.spec, world.answers, world.pulls.onMerge), places);
    const newTask = world.askFirst.newTask(works.triage);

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
        ...taskMergeRoutes(world.merges),
        ...workModeRoutes(workMode, ctx.needs.ferrets, () => undefined),
        ...onItself(workRoutes(works), world.merges),
        ...followRoutes(world.pulls.looks),
        ...triageNewRoutes(newTask),
        ...noticeRoutes(
          world.notices,
          new TaskTakes({
            get: async id => await world.store.get(id),
            note: async (id, text, caller) => await acting.act(id, { action: 'note', text }, caller),
            nowMs: () => kernel.clock.nowMs(),
          }),
        ),
        ...onItself(designRoutes(world.designs), world.merges),
        ...onItself(designCommentRoutes(world.designComments), world.merges),
        ...findRoutes({
          page: query => world.find.page(query),
          delta: query => world.find.delta(query),
          counts: query => world.counts.counts(query),
          history: (id, query) => world.find.history(id, query),
        }),
        ...topicRoutes(world.topics),
        ...projectHistoryRoutes({ page: query => world.projectHistory.page(query) }),
        ...projects,
        ...workPlanRoutes(planner),
        ...workUnitsRoutes(units),
        ...workTrainsRoutes(trains),
        ...workJoinRoutes(join),
      },
      tools: {
        task_progress: writeProgress,
      },
      provides: { board: api },
      hooks: {
        'start.decide': async input => {
          starting.note(input);
          return await world.startDecide(input);
        },
        'agenda.context:board': boardAgendaContext({
          focusOf: async ferret => await world.focus.focusOf(ferret),
          task: async id => await world.store.get(id as TaskId),
          tasksOf: world.ferretTaskIds,
          projectOf: world.ferretProject,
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
        // Beside a message that goes in, and before a commit, a push or a pull request: the wish gets its task first. What happened to its tasks
        // since its last turn is a word of its own, so one that is late takes the other one not along.
        'ferret.work-rule': () => [
          { id: 'board', item: world.askFirst.rule },
          {
            id: 'board-news',
            item: { note: async ferret => await world.leadNews.take(ferret), handOver: async () => undefined },
          },
        ],
        // What a launch's compaction texts say of the ferret's task (core's frame, Board's words), only while Board is on.
        'launch.parts': () =>
          boardLaunchParts(kernel, stateOf('planning-skill'), {
            focusOf: async ferret => await world.focus.focusOf(ferret),
            startingOn: ferret => starting.of(ferret),
            get: async id => await world.store.get(id),
            places,
          }),
        // A turn ended (Conversation): the turn-end check.
        'turn.ended': async payload => {
          await world.turnEnded(payload.ferret);
        },
        // Ferrets: a ferret was archived (its steps go with it), started (its task) or said done (noted on that task).
        'ferret.changed': async payload => {
          // An archived or removed ferret keeps no work switch; a revived one is on again.
          const { ferret, change, previous } = payload as {
            readonly ferret: string;
            readonly change?: string;
            readonly previous?: string;
          };
          if (change === 'archived' || change === 'removed')
            await workModes
              .forget(ferret)
              .catch(error => kernel.log.warn(`board could not forget the work switch of ${ferret}: ${String(error)}`));
          if (change === 'stopped') await world.ferretStopped(ferret);
          if (change === 'state' && previous === 'stopped')
            await world.merges
              .runsAgain(ferret)
              .catch(error => kernel.log.warn(`board could not look for joined tasks of ${ferret}: ${String(error)}`));
          await world.ferretArchived(payload);
          kickPlanner();
        },
        'ferret.started': async payload => {
          await world.ferretStarted(payload);
          kickPlanner();
        },
        'ferret.done': async payload => await world.ferretDone(payload),
      },
      subscribers: {
        // Anything about the machine's asks changed: the tasks' asks are read once more, then kept until the next change.
        'asks.v2.changed': async ({ ask }) => {
          needsRead.asksChanged();
          await world.asksChanged(ask);
        },
        // Something of another plugin began to work on a task: the topic the task hangs on is brought back if it was archived.
        'board.task-work-started': async started => {
          // The task is named by its id as Board wrote it; an id Board does not hold wakes nothing.
          await world.topicHooks.workStarted(started.task as TaskId);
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
