import type { ApiResponse, CallContext } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  FERRET_WAKE_KEY,
  FerretWaitFiles,
  type FerretId,
  FerretDone,
  FerretSummaryFiles,
  FerretWake,
  MonitorTickFile,
} from '../../contract/index.ts';
import {
  FerretSignalArtifacts,
  type FerretSignalHost,
  FerretSignalRepository,
  FerretSignalTerminal,
} from '../adapters/session/signal/ferret-signal.ts';
import {
  FerretMonitorSend,
  MailboxMonitorSend,
  MonitorFiles,
  StorageMonitorWaits,
} from '../adapters/session/monitor/index.ts';
import { KeyedSerialExecutor } from '../adapters/storage/keyed-serial-executor.ts';
import { FerretSignals } from '../lib/ferrets/signals.ts';
import { sessionSignalRoutes } from '../lib/runtime/mounts/session-signal.ts';
import { defaultSessionMonitorSettings } from '../lib/session/monitor/index.ts';
import { SessionSignalService } from '../lib/session/signal/service.ts';
import { buildMonitor, MONITOR_RECORD_NAME, MONITOR_TICK_JOB } from '../modules/monitor.ts';
import { tryParseSessionId } from '../lib/session-id.ts';
import { callerFerret } from './caller.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** What a ferret's row says while its done waits for its turn to end; the time is the last limit of `lib/done-said/service.ts`. */
const DONE_STANDS_FOR = '10m';
const DONE_STANDS_WHY = 'it said done and ends when this turn is over';

function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, registry, service, sessionStore, sessionFiles, ready, storeLoaded, appendHistory } = f;
  const { resolveFerret, pathFerret, mayAct } = f;
  const parkedFile = f.parkedFile;
  const signalHost: FerretSignalHost = {
    ready,
    record: ferret => registry.get(ferret),
    finishedAt: ferret => registry.summary(ferret)?.finishedAt,
    resolve: resolveFerret,
    waitingOf: ferret => registry.waitingOf(ferret),
    workingOf: ferret => registry.workingOf(ferret),
    creditOf: async ferret => (await parkedFile(ferret)).creditSeconds,
    saveWaiting: async (ferret, waiting, creditSeconds) => {
      const { waiting: _before, creditSeconds: _credit, ...kept } = await parkedFile(ferret);
      await kernel.state.write(
        FerretWaitFiles,
        {
          ...kept,
          ...(waiting === undefined ? {} : { waiting }),
          ...(creditSeconds === undefined ? {} : { creditSeconds }),
        },
        ferret,
      );
      registry.putWaiting(ferret, waiting);
    },
    saveWorking: async (ferret, working) => {
      const { working: _before, ...kept } = await parkedFile(ferret);
      await kernel.state.write(FerretWaitFiles, { ...kept, ...(working === undefined ? {} : { working }) }, ferret);
      registry.putWorking(ferret, working);
    },
    saveFinished: async (ferret, at) => {
      await kernel.state.write(FerretWaitFiles, { ...(await parkedFile(ferret)), finishedAt: at as never }, ferret);
      registry.putFinished(ferret, at);
    },
    writeSummary: async (ferret, text) => {
      await kernel.state.write(FerretSummaryFiles, new TextEncoder().encode(text), ferret);
    },
    history: appendHistory,
    // `signal done` is the ferret ending on its own word (`completed`); a failure by `signal help` is a plain `stopped`.
    stop: async (ferret, reason, end, stands) => {
      if (stands === undefined) {
        await service.stop(ferret, 'now', reason, { kind: end }, { kind: 'ferret', id: ferret });
        return true;
      }
      // A done whose turn is over: the look and the stop in ONE hold of the queue every message is typed on. At once, as every done: a
      // polite stop waits out its grace in that hold, and what the owner answers to the last words meanwhile would be refused.
      return await service.exclusive(ferret, async () => {
        if (!(await stands())) return false;
        await service.stopHeld(ferret, 'now', reason, { kind: end }, { kind: 'ferret', id: ferret });
        return true;
      });
    },
  };
  const signalRepository = new FerretSignalRepository(signalHost);
  const signalService = new SessionSignalService({
    repository: signalRepository,
    artifacts: new FerretSignalArtifacts(signalHost),
    terminal: new FerretSignalTerminal(signalHost),
    serial: new KeyedSerialExecutor(),
    clock: { now: () => kernel.clock.now() },
    // Once per launch (the service tells only a NEW completion): Board and any other taker hear `ferret.done`.
    completed: (id, message) =>
      f.hooks.observe(FerretDone, { ferret: id as unknown as FerretId, ...(message === undefined ? {} : { message }) }),
  });
  const ferretSignals = new FerretSignals(signalService, {
    resolve: resolveFerret,
    view: async ferret => await service.get(ferret),
  });
  const signalRoutes = sessionSignalRoutes(ferretSignals);
  // What a ferret says about ITSELF: its done waits for its turn to end, and any other word takes a done back.
  const ownSignalRoutes = sessionSignalRoutes({
    signal: async (reference, request) => {
      const ferret = resolveFerret(reference);
      if (ferret !== undefined && request.kind === 'done' && (await f.late.doneSaid?.keep(ferret, request.message)))
        return await ferretSignals.view(reference);
      const takeBack = async (): Promise<boolean> =>
        ferret !== undefined &&
        request.kind !== 'done' &&
        (await f.late.doneSaid?.takeBack(ferret, `it said ${request.kind} after it`)) === true;
      // A call for help writes nothing over what the row says of the done, so that goes first; a wait and long work do.
      if (request.kind === 'help' && ferret !== undefined && (await takeBack())) await f.late.showDone?.(ferret, false);
      const said = await ferretSignals.signal(reference, request);
      await takeBack();
      return said;
    },
  });
  f.late.showDone = async (ferret, stands) => {
    const id = tryParseSessionId(ferret);
    if (id !== undefined)
      await signalService.signal({
        id,
        kind: 'working',
        ...(stands ? { for: DONE_STANDS_FOR, why: DONE_STANDS_WHY } : {}),
      });
  };
  f.late.finishDone = async (ferret, message, reason, stands) => {
    const id = tryParseSessionId(ferret);
    return id !== undefined && (await signalService.finish(id, message, reason, stands));
  };
  // The declared-wait monitor: a wait that ends wakes its ferret. The loop's own record sits in Ferrets' state, a
  // ferret's heartbeat in its own session folder; the tick is one job at the loop's own cadence.
  const monitor = buildMonitor({
    waits: new StorageMonitorWaits(sessionStore, signalRepository, signalService, defaultSessionMonitorSettings),
    files: new MonitorFiles(ferret => sessionFiles.root(ferret), {
      name: MONITOR_RECORD_NAME,
      write: async text => await kernel.state.write(MonitorTickFile, JSON.parse(text)),
    }),
    // A wake goes through the Mailbox when one provides `ferrets.wake`, the harness seam only without one.
    sends: new MailboxMonitorSend(
      () => f.hooks.provider(FerretWake, FERRET_WAKE_KEY),
      new FerretMonitorSend(async ferret => await service.harness(ferret)),
    ),
    clock: { now: () => kernel.clock.now(), nowMs: () => kernel.clock.nowMs() },
  });
  let monitorArmed = false;
  kernel.jobs.add({
    id: MONITOR_TICK_JOB,
    schedule: { every: milliseconds(monitor.intervalMs) },
    run: async signal => {
      await ready();
      await storeLoaded.catch(() => undefined);
      // A stop that landed while this waited arms nothing: `close()` has already said the loop is not running.
      if (signal.aborted) return;
      if (!monitorArmed) {
        monitorArmed = true;
        monitor.arm();
        kernel.lifecycle.onStop(async () => await monitor.close());
      }
      await monitor.run(signal);
    },
  });
  // A ferret signals for itself and its helpers; a person for any ferret (the same rule as stop, resume and rename).
  const signals = {
    'POST /v1/ferrets/:ferretId/signal': async (call: CallContext): Promise<ApiResponse> => {
      const ferret = await pathFerret(call);
      mayAct(call, ferret);
      const routes = callerFerret(call) === ferret ? ownSignalRoutes : signalRoutes;
      return await routes['POST /v1/ferrets/:ferretId/signal'](call);
    },
  };

  return { routes: signals };
}

export default { id: 'signals', register } satisfies FerretsFeature;
