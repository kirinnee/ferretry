/**
 * Builds the watch half of the loops daemon from kernel ports (E12). One place that knows which port answers which question,
 * so `index.ts` adds a few lines and the timer, runner and service stay free of kernel types.
 */
import type { AskRef, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { seconds } from '@ferretry/std';
import { ok } from '@ferretry/std';
import type { BoardApi, TaskId } from '@ferretry/plugin-board/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { WatchSpec } from '../../../contract/index.ts';
import { githubReader } from './github-reader.ts';
import type { PlacementApi } from '@ferretry/plugin-terminals/contract';
import { DEFAULT_WATCH_SETTINGS, WATCH_CONFIG, type WatchDecisionApi } from '../../../contract/index.ts';
import { leadStandingOf } from '../lead-standing.ts';
import type { ApprovedWatch } from './approval.ts';
import { WatchFilters } from './filters.ts';
import { ProbeRunner } from './probes.ts';
import { WatchService } from './service.ts';
import { WatchStore } from './store.ts';
import { type TaskRead, WatchTimer } from './timer.ts';
import type { WakeSender } from './wake.ts';
import { WindowEndStore } from './window-end-store.ts';
import { WindowEnds } from './window-ends.ts';
import { windowBoard } from './window-board.ts';

/** How often the timer looks at the active watches; a tick finer than 30 s is never due, so 15 s never misses one. */
const WATCH_TIMER_SECONDS = 15;

export interface WatchWiring {
  readonly service: WatchService;
  /** The ids of the tasks whose watch is active: Loops' half of `topic.activity`. */
  readonly active: () => Promise<readonly string[]>;
  readonly timer: WatchTimer;
}

/**
 * How the Board says a task ended, only when it says so for certain (dropped, done or superseded; the stage and the drop record agree on
 * it). A Board that is off, cannot read the task or does not know it answers `undefined`: nothing ends and the watch is asked about again.
 */
export const taskEndOf = async (board: () => BoardApi | undefined, task: string): Promise<TaskRead | undefined> => {
  const view = await board()?.card(task as TaskId);
  if (view === undefined) return undefined;
  const stage = view.work?.stage;
  if (stage === 'dropped' || stage === 'done' || stage === 'superseded') return stage;
  if (view.dropped !== null) return 'dropped';
  // `fy task supersede`: a plan the OWNER approved was replaced and the one that stands has no yes yet. A plan rewritten before anybody ever
  // approved it (a later version, no yes in the history) is not this case. The history is the newest events: an approval older than that
  // window is not seen, and the watch goes on (it never rests on a guess).
  const spec = view.work?.spec;
  if (spec === undefined || spec.approved !== undefined) return undefined;
  return view.history.some(event => event.type === 'spec-approved' && event.via === 'owner') ? 'rests' : undefined;
};

/** Whether the topic the task is on is closed (Asks archives it; a watch that runs keeps the machine from doing so by itself). */
export const topicClosedOf = async (
  board: () => BoardApi | undefined,
  asks: () => Pick<AsksApiV2, 'readTopic'> | undefined,
  task: string,
): Promise<boolean> => {
  const view = await board()?.card(task as TaskId);
  const topic = view?.effectiveTopic ?? view?.topic;
  if (topic == null) return false;
  return (await asks()?.readTopic?.(topic.id as AskRef))?.state === 'archived';
};

export function buildWatches(input: {
  readonly kernel: KernelPorts;
  readonly db: WorkerDb;
  readonly ferrets: Pick<FerretsApi, 'get' | 'resolve' | 'rosterComplete' | 'launchDrift'>;
  readonly conversation: () => ConversationApi | undefined;
  readonly placement: () => PlacementApi | undefined;
  /** A watch was stored as started on this task (published as Board's `board.task-work-started`). */
  readonly started: (task: string) => void;
  /** A watch was started, approved or stopped by a request: the owner's items are looked at now. */
  readonly changed: (task: string) => void;
  readonly decisions: () => WatchDecisionApi | undefined;
  /** The Board (E14): told how a window ended, it finishes the watch task and may prove its parent. */
  readonly board: () => BoardApi | undefined;
  /** Whether a topic is closed; Asks off: none is. */
  readonly asks: () => Pick<AsksApiV2, 'readTopic'> | undefined;
  /** The Runtimes plugin: what the lead's runtime lets it run unasked (point 176). Off: nothing runs unasked, so every watch asks. */
  readonly runtimes: () => RuntimesApi | undefined;
  /** Pulls: the checks of a pull request and the person's setting for reading GitHub. Off: a github watch asks. */
  readonly pulls: () => Pick<PullsApi, 'ciRuns' | 'lookSetting'> | undefined;
}): WatchWiring {
  const { kernel, ferrets } = input;
  const store = new WatchStore(input.db);
  const settings = () => kernel.config.file(WATCH_CONFIG) ?? DEFAULT_WATCH_SETTINGS;
  const wake: WakeSender = {
    send: async (lead, sendId, message) => {
      const conversation = input.conversation();
      if (conversation === undefined) return false;
      const sent = await conversation.send(lead, { kind: 'loops' }, { message, sendId, label: 'action' });
      if (!sent.ok) kernel.log.warn('loops: a watch wake was refused', { code: sent.error.code });
      return sent.ok;
    },
  };
  const github = githubReader({ pulls: input.pulls, board: input.board });
  // The probe runner asks the timer (built below) before every launch: a late reference, set once the timer exists.
  let stillApproved: (approved: ApprovedWatch, folder: string) => Promise<boolean> = async () => false;
  const runner = new ProbeRunner({
    confirm: (approved, folder) => stillApproved(approved, folder),
    spawn: kernel.spawn,
    clock: kernel.clock,
    // Without Terminals there is no limits slice to offer: the command runs as given (still sealed, still bounded).
    place: async (ferret, command) => (await input.placement()?.place(ferret, command)) ?? ok(command),
    work: ferret => kernel.roots.root('work', { ferret }),
    github,
  });
  const folderOf = (lead: FerretId): string | undefined => {
    const folder = kernel.roots.root('work', { ferret: lead }).resolve('');
    return folder.ok ? folder.value : undefined;
  };
  const ends = new WindowEnds({
    store: new WindowEndStore(input.db),
    board: windowBoard(input.board),
    taskEnd: task => taskEndOf(input.board, task),
    wake,
    clock: kernel.clock,
    warn: (what, detail) => kernel.log.warn(`loops: ${what}`, detail),
  });
  /**
   * The lead's own mode, read NOW from its runtime's agent permissions: `skip` runs any command unasked and without a sandbox of its own (Claude's
   * bypass mode, Codex's `never` with full access). Auto, any other mode, a ferret without a named runtime, a runtime that cannot be read: `ask`.
   */
  const leadMode = async (lead: FerretId, spec: WatchSpec): Promise<'free' | 'ask' | 'unknown'> => {
    try {
      // A read of GitHub through Ferretry's account needs no shell and no sandbox: the PERSON's setting for reading is the question, not the ferret's mode.
      if (spec.probe.kind === 'github') {
        const looks = await input.pulls()?.lookSetting?.();
        return looks === 'on' ? 'free' : looks === 'ask' || looks === 'off' ? 'ask' : 'unknown';
      }
      const runtimes = input.runtimes();
      const record = await ferrets.get(lead);
      if (runtimes === undefined || record === undefined || record.runtime === undefined) return 'unknown';
      const view = (await runtimes.catalog()).find(each => each.name === record.runtime || each.id === record.runtime);
      if (view === undefined) return 'unknown';
      // Only a SURE "asks": the setting says Auto or any mode that asks.
      if (view.fixedLayer?.agentPermissions !== 'skip') return 'ask';
      // The mode of the ferret that RUNS, not only the setting of this minute: a process keeps the permission mode it was launched with until its restart.
      // Another section of its settings (a hook, an update) changes nothing here; a harness that cannot say is not known.
      const drift = await ferrets.launchDrift?.(lead);
      return drift === 'current' || drift === 'other' ? 'free' : drift === 'mode' ? 'ask' : 'unknown';
    } catch {
      return 'unknown';
    }
  };
  /** Whether the lead's SESSION lives: any state but `stopped` (starting, working or idle all wait for a wake). */
  const leadAlive = async (lead: FerretId): Promise<'alive' | 'ended' | 'waiting' | 'unknown'> => {
    try {
      const complete = (await ferrets.rosterComplete?.()) === true;
      const record = await ferrets.get(lead);
      if (record === undefined) return complete ? 'ended' : 'unknown';
      if (record.state !== 'stopped') return 'alive';
      // Somebody chose these ends; a crash, a restart of the computer or a login that ended is brought back, so the watch waits for it.
      const kind = record.cause?.kind;
      return kind === 'stopped' || kind === 'completed' || kind === 'clean_exit' ? 'ended' : 'waiting';
    } catch {
      return 'unknown';
    }
  };
  const timer = new WatchTimer({
    store,
    leadAlive,
    leadMode,
    taskEnd: task => taskEndOf(input.board, task),
    runner,
    clock: kernel.clock,
    wake,
    ends,
    folderOf,
    leadStanding: lead => leadStandingOf(ferrets, lead),
    topicClosed: async task =>
      await topicClosedOf(input.board, input.asks, task).catch((error: unknown) => {
        kernel.log.warn('loops: the topic of a watch could not be read', { task, error: String(error) });
        return false;
      }),
    settings,
    filters: new WatchFilters(input.decisions, (what, detail) => kernel.log.warn(`loops: ${what}`, detail)),
    warn: (what, detail) => kernel.log.warn(`loops: ${what}`, detail),
  });
  stillApproved = (approved, folder) => timer.stillApproved(approved, folder);
  const service = new WatchService({
    store,
    leadMode,
    taskIsOwnedBy: async (task, ferret) => {
      const view = await input.board()?.card(task as TaskId);
      return view !== undefined && (view.owner === ferret || view.assignee === ferret);
    },
    clock: kernel.clock,
    github,
    resolveFerret: reference => ferrets.resolve(reference),
    folderOf,
    abort: task => timer.abort(task),
    taskEnd: task => taskEndOf(input.board, task),
    started: input.started,
    changed: input.changed,
  });
  kernel.jobs.add({
    id: 'loops-watch',
    schedule: { every: seconds(WATCH_TIMER_SECONDS) },
    run: async () => {
      await timer.tick();
    },
  });
  kernel.lifecycle.onStop(() => timer.shutdown());
  return { service, timer, active: async () => await store.activeTasks() };
}
