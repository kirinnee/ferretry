import { agentStateOf } from '../lib/moves/agent-state.ts';
import { harnessFrom } from '../lib/harnesses.ts';
import { type CallContext, jsonResponse } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  type FerretId,
  type RunnerHandle,
  JobKeeper,
  type RuntimeStartResolution,
  harnessKeyOfRecorded,
  RUNTIME_START_DEADLINE_MS,
  RUNTIME_START_KEY,
  RuntimeStart,
} from '../../contract/index.ts';
import { FerretMonitorSend } from '../adapters/session/monitor/index.ts';
import { bindBackstopAsk } from '../lib/moves/job-backstop-send.ts';
import { runJobBackstop } from '../lib/moves/jobs-handover.ts';
import type { SessionId } from '../lib/session-id.ts';
import { boundConversation } from '../lib/ferrets/bound-conversation.ts';
import { ferretsRestartResume } from '../lib/ferrets/move-resume.ts';
import { paneIdentityKey } from '../lib/moves/pane-identity.ts';
import type { MovePane } from '../lib/moves/process-inventory-port.ts';
import { createSessionDirectory } from '../lib/session/directory/index.ts';
import { TURN_TAIL_EVENTS } from '../lib/session/observer/turn.ts';
import { relaunchSettings } from '../modules/relaunch-settings.ts';
import { buildMoves, MOVE_ROUTE_KEYS } from '../moves.ts';
import { movesDeps } from '../moves-deps.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** How often kept jobs that ended unattended are looked for. */
const JOB_BACKSTOP_EVERY_MS = 15_000;

function register(f: FerretsContext): FeatureContribution | undefined {
  const {
    daemon: ctx,
    kernel,
    hooks,
    registry,
    service,
    sessionStore,
    storeLoaded,
    pathFerret,
    mayAct,
    late,
    runnerOf,
  } = f;
  // THE FERRET'S PANE, through its own runner by the registry's handle (c58-37): never a tmux session name. Both answers are
  // three-valued: a ferret with no handle has no pane (proved gone), a runner that cannot identify or read one is a blind
  // spot the gate refuses on.
  const identify = async (id: SessionId) => {
    const record = registry.get(id as unknown as FerretId);
    if (record?.handle === undefined) return 'gone' as const;
    const runner = runnerOf(id as unknown as FerretId);
    // With the ferret named: a stale handle that now names another ferret's pane must not take stock of ITS processes.
    return runner?.identify === undefined
      ? undefined
      : await runner.identify(record.handle as RunnerHandle, id as unknown as FerretId);
  };
  /** Ending single processes, where the ferret's own runner can: always named with the ferret, so a stale handle reaches nobody else. */
  const ending = (id: SessionId): Pick<MovePane, 'end'> => {
    const ferret = id as unknown as FerretId;
    const handle = registry.get(ferret)?.handle;
    const runner = runnerOf(ferret);
    if (handle === undefined || runner?.endDescendants === undefined) return {};
    return { end: async targets => (await runner.endDescendants?.(handle as RunnerHandle, targets, ferret)) ?? [] };
  };
  const pane = (id: SessionId): MovePane => ({
    identify: async () => await identify(id),
    screen: async () => {
      const record = registry.get(id as unknown as FerretId);
      if (record?.handle === undefined) return undefined;
      const runner = runnerOf(id as unknown as FerretId);
      if (runner?.lastScreen === undefined) throw new Error('the runner cannot read the pane');
      return await runner.lastScreen(record.handle as RunnerHandle, id as unknown as FerretId);
    },
    ...ending(id),
  });
  // What Runtimes answers a move, bounded on the kernel clock as a start's own resolution is: an answer that never settles
  // must not hold the ferret's move lock. A late answer is dropped; the move then says it could not check.
  const runtimes = () => {
    const found = hooks.provider(RuntimeStart, RUNTIME_START_KEY);
    return found === 'unavailable' ? undefined : found;
  };
  const withinDeadline = async <T>(answer: Promise<T>, late: T): Promise<T> => {
    let cancel: () => void = () => {};
    const expired = new Promise<T>(resolve => {
      cancel = kernel.clock.after(milliseconds(RUNTIME_START_DEADLINE_MS), () => {
        resolve(late);
      });
    });
    try {
      return await Promise.race([answer, expired]);
    } finally {
      cancel();
    }
  };
  // ONE reader of a ferret's documents as every other surface reads them (as the runtime control builds it).
  const directory = createSessionDirectory({
    sessions: () => sessionStore.listSessions(),
    find: id => sessionStore.findSession(id),
    readConfig: async id => await sessionStore.readConfig(id).catch(() => undefined),
    readState: async id => await sessionStore.readState(id).catch(() => undefined),
    // A view names its session's folder, and 5.0 names no state folder to any caller: the ferret's own id stands for it.
    directory: id => `sessions/${id}`,
    ended: () => true,
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
  });
  // The move module is built once, after the session store is available.
  /** Terminals' job keeper, if it is installed: asked when a move happens, never held. */
  const keeper = () => hooks.contributions(JobKeeper)[0]?.item;
  const moves = buildMoves(
    ctx,
    movesDeps(ctx, {
      jobs: keeper,
      storage: sessionStore,
      clientName: 'fy',
      // The facts of the harness a session records: a family word (`claude`) names its plugin key first.
      harnessFacts: harness => {
        return harnessFrom(hooks, harnessKeyOfRecorded(harness))?.facts;
      },
      move: {
        sessions: directory,
        pane,
        modelPickedAt: id => f.late.modelPickedAt?.(id),
        // What identifies the pane a rollback must find unchanged: handle, pid and start; unknown proves nothing.
        paneIdentity: async id => paneIdentityKey(await identify(id)),
        // An agent with no log (an ACP agent) is asked of its own runner: a turn, a tool, a question, a held message or an extension call under way.
        agentState: async id => {
          const ferret = id as unknown as FerretId;
          const record = registry.get(ferret);
          if (record?.handle === undefined) return 'gone';
          return await agentStateOf(runnerOf(ferret), record.handle as RunnerHandle, ferret);
        },
        // No tool names are read from the transcript yet, so an open tool is classified unknown and the gate refuses on it
        // (the fail-closed answer a session with no transcript always gave).
        transcripts: { tail: async () => [] },
        // The newest turn's records, through the harness that wrote them: whether a limit is what cut the turn.
        turnRecords: async id => {
          const read = await f.transcripts.tail.tail(id, TURN_TAIL_EVENTS);
          return read.kind === 'read' ? read.events : undefined;
        },
        restart: {
          // The facts only the registry owns: the runtime it is on (a ferret with none can be moved but not restarted), the
          // harness a move must stay on, and the pane the gate judges.
          record: id => {
            const record = registry.get(id as unknown as FerretId);
            return record === undefined
              ? undefined
              : {
                  runtime: record.runtime,
                  harness: record.harness,
                  handle: record.handle,
                  stopped: record.cause?.kind === 'stopped',
                };
          },
          relaunch: ferretsRestartResume(service, ferret => registry.get(ferret)),
        },
        // A move onto another login: Runtimes resolves and describes the target; the ferret's own harness says whether the
        // conversation it is bound to is still in its home.
        login: {
          resolve: async (runtime): Promise<RuntimeStartResolution> => {
            const source = runtimes();
            return source === undefined
              ? {
                  ok: false,
                  sentence: `runtime ${runtime} cannot be started: the Runtimes plugin is not running, so its login cannot be found`,
                }
              : await withinDeadline(source.resolve(runtime), {
                  ok: false,
                  sentence: `could not check runtime ${runtime} in time; try again`,
                });
          },
          catalog: async runtime => {
            const source = runtimes();
            return source?.catalog === undefined ? undefined : await withinDeadline(source.catalog(runtime), undefined);
          },
          conversation: async id => {
            const record = registry.get(id as unknown as FerretId);
            if (record === undefined) return { id: undefined, present: undefined };
            return await boundConversation(record, harnessFrom(hooks, record.harness));
          },
          // The harness's own judgment of the resume, asked before anything is stopped (the launch keeps its own check).
          resumeRefusal: async (id, onto) => {
            const record = registry.get(id as unknown as FerretId);
            if (record === undefined) return undefined;
            return await service.resumeRefusal(id as unknown as FerretId, {
              runtime: onto.runtime,
              harness: record.harness,
              conversation: onto.conversation,
            });
          },
        },
      },
      // The relaunch-settings read (W2-c, RULING #27 Q9): the ferret's own harness compares what it launched under with
      // its settings now; Ferrets reads no harness file. The caller check is `mayAct` below, as for every move route.
      launch: relaunchSettings({
        harnessOf: ferret => registry.get(ferret)?.harness,
        harness: key => {
          return harnessFrom(hooks, key);
        },
        after: (delayMs, fire) => kernel.clock.after(milliseconds(delayMs), fire),
      }),
    }),
  );
  late.moves = moves;
  // These routes move or read the conversation of the ferret they name, so — like resume and stop — a
  // ferret may reach only itself and its helpers.
  const MOVE_ACTING_ROUTES: readonly string[] = [
    'POST /v1/ferrets/:ferretId/move',
    'POST /v1/ferrets/:ferretId/move/ask-to-stop-jobs',
    'GET /v1/ferrets/:ferretId/relaunch-settings',
    'POST /v1/ferrets/:ferretId/conversion-preview',
  ];
  const moveRoutes = Object.fromEntries(
    MOVE_ROUTE_KEYS.map(key => [
      key,
      async (call: CallContext) => {
        if (MOVE_ACTING_ROUTES.includes(key)) mayAct(call, await pathFerret(call));
        await storeLoaded;
        const answer = await moves.routes[key](call);
        if (key !== 'POST /v1/ferrets/:ferretId/move' || answer.status !== 200) return answer;
        // A Restart or move that went on without Fast says why in its own answer, as a start's and a resume's do.
        const notice = registry.detailsOf(await pathFerret(call))?.notice;
        return notice === undefined ? answer : jsonResponse({ ...JSON.parse(answer.body), notice });
      },
    ]),
  ) as typeof moves.routes;

  // THE COMPLETION BACKSTOP: a kept job that ended while no attachment was live tells its ferret once (a live attachment
  // already reports the exit itself, so the keeper leaves those out). It rides the send the monitor's wakes already use (typed
  // when the pane is idle, queued under the job's id when busy) — deliberately NOT `movesDeps`' `askAgent`, which would also
  // switch on the ask-to-stop-jobs route. With no keeper installed it does nothing.
  const backstopAsk = bindBackstopAsk(
    async ferret => await service.harness(ferret as FerretId),
    new FerretMonitorSend(async ferret => await service.harness(ferret)),
  );
  // THE FLOOD GUARD'S CUT-OVER is the keeper's own, written once on the very first run and never moved (not this daemon's boot:
  // a restart or update must not turn a job that ended during the downtime into history).
  kernel.jobs.add({
    id: 'ferrets.job-completion-backstop',
    schedule: { every: milliseconds(JOB_BACKSTOP_EVERY_MS) },
    run: async () => {
      await storeLoaded;
      const source = keeper();
      if (source === undefined) return;
      await runJobBackstop({
        keeper: source,
        askAgent: backstopAsk,
        log: kernel.log.child('ferrets'),
      });
    },
  });

  // THE FORK ROUTE is Conversation's (it owns the message selection, the attachments and the form). The cut and the start it
  // calls are `forks.feature.ts`.
  return { routes: moveRoutes };
}

export default { id: 'moves', register } satisfies FerretsFeature;
