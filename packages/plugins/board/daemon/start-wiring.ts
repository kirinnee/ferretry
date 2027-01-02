/**
 * Starting a ferret on a task from the board (the owner's Start): what `startOnTask` asks of the daemon, kept out of `wiring.ts` (a hot,
 * oversize composition root). The start itself and its rules are `lib/board/start-on-task.ts`.
 */
import { FerretIdSchema, type FerretsApi, PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import { ProjectIdSchema, type ProjectsApi } from '@ferretry/plugin-projects/contract';
import { type RuntimesApi, runtimeWords } from '@ferretry/plugin-runtimes/contract';
import type { TaskId, TaskRef, TaskStartResponse } from '../contract/index.ts';
import type { SqliteFerretFocus } from './adapters/store/focus-store.ts';
import {
  type AlertAbout,
  type BoardCaller,
  BoardError,
  type BoardService,
  type FerretNames,
  ferretStartOf,
  heldBy,
  ownerDelegation,
  startedPast,
  startOnTask,
  startStateOf,
  takenBefore,
  type StartOnTaskPorts,
  type StartStatePorts,
  TaskStartRefused,
} from './lib/board/index.ts';
import type { KeyedSerial } from './lib/projects/index.ts';
import type { StackKeeper } from './lib/work/index.ts';
import type { WorkService } from './lib/work/stage-service.ts';

/** How many answered starts are remembered, so a retried one is answered from the first. */
const KEPT_START_KEYS = 256;

export interface StartWiringNeeds {
  readonly service: BoardService;
  readonly stack: StackKeeper;
  readonly work: WorkService;
  readonly focus: SqliteFerretFocus;
  readonly serial: KeyedSerial;
  readonly ferrets: FerretsApi;
  readonly projects: () => ProjectsApi | undefined;
  readonly names: Pick<FerretNames, 'nameOf'>;
  readonly tell: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<void>;
  /** Whether the task's spec or design waits for the owner's yes, and what that yes starts. */
  readonly waitsForYes: StartStatePorts['waitsForYes'];
  readonly runtimes: () => Pick<RuntimesApi, 'default' | 'catalog'> | undefined;
  readonly log: { readonly warn: (message: string) => void };
}

export const startWiring = (needs: StartWiringNeeds) => {
  const { service, stack, work, focus, serial, ferrets, projects, names, tell, log } = needs;
  const startResults = new Map<string, TaskStartResponse>();
  const startPorts: StartOnTaskPorts = {
    card: async id => await service.card(id),
    heldIn: async id => {
      const held = await service.heldInNew(id);
      // A task only assigned waits on nothing: the first turn speaks of Triage only when his ask is not triaged yet or needs its spec.
      return held?.kind === 'waits' ? undefined : held?.sentence;
    },
    mergeTargetOf: async id => await stack.mergeTarget(id),
    folderOf: async task => {
      const project = ProjectIdSchema.safeParse(task.projectId);
      return project.success ? (await projects()?.find(project.data))?.path : undefined;
    },
    live: async () => {
      const all = await ferrets.list();
      const out = new Map<string, TaskId | null>();
      for (const each of all)
        if (each.state !== 'stopped') out.set(each.id, (await focus.focusOf(each.id))?.id ?? null);
      return out;
    },
    // Ferrets has no `kill_failed` state: a pane that would not stop reads as stopped (GAP).
    stuck: async () => new Map(),
    exclusive: async (id, work) => await serial.run(`board:start:${id}`, work),
    start: async ({ card: task, folder, title, prompt }) => {
      // Only the owner reaches this (`startOnTask` refuses any other caller before the port is asked), so it is a person's start.
      // The dependency admission runs BEFORE the launch (a blocked task launches nothing); the assignment re-judges it in its write.
      await service.requireHandOver(task.id);
      // The task's title is the session's TITLE (free-form, cut to its 120): no callsign is asked for, so the ferret gets a free name
      // and a title with a space, an emoji or a twin on another task starts.
      const started = await ferrets.start(ferretStartOf({ folder, prompt, title, task: task.id }), PERSON_ORIGIN);
      if (!started.ok) {
        // ONE line for the log: the task and the reason, never its title.
        log.warn(`no ferret started on ${task.id}: ${started.error.reason}`);
        throw new TaskStartRefused(started.error.reason);
      }
      const ferret = started.value;
      // The new ferret holds the task from the first turn: assigned as the owner's act, and its focus.
      await service
        .assignForOwner(task.id, ferret, ownerDelegation(task).held ?? { owner: task.owner, assignee: task.assignee })
        .catch(async (error: unknown) => {
          // The race lost after the launch (a dependency, a drop): no ferret is left running on a task it was not given.
          await ferrets
            .stop(ferret, 'now', `${task.id} could not be assigned: ${String(error)}`)
            .catch(() => undefined);
          throw error;
        });
      await focus.setFocus(ferret, { id: task.id } as TaskRef, task.title, { anchor: true });
      // His Start IS the work starting, as a start by a ferret is: a task nobody triaged takes the quick path (his own untriaged ask
      // stays in Triage and the ferret is told). Best effort: the ferret is already running on the task.
      await work.quickStart(task.id, { kind: 'ferret', ferret }).catch(() => null);
      return { ferret, status: 'started' as const };
    },
    recall: key => startResults.get(key),
    remember: (key, result) => {
      startResults.set(key, result);
      if (startResults.size > KEPT_START_KEYS) startResults.delete(startResults.keys().next().value as string);
    },
    // Only a word: a lead that stopped since is not started for it.
    tellLead: async (lead, ferret, task) =>
      await names
        .nameOf(ferret)
        .then(name =>
          tell(lead, startedPast(task, name), `started:${task.id}:${ferret}`, {
            task: task.id,
            start: false,
            news: true,
          }),
        )
        .catch((error: unknown) => log.warn(`the lead of ${task.id} was not told of its start: ${String(error)}`)),
    stop: async (ferret, reason) => {
      log.warn(`stopping ferret ${ferret}: ${reason}`);
      await ferrets.stop(FerretIdSchema.parse(ferret), 'now');
    },
    bin: 'fy',
  };
  const nameOf = async (ferret: string): Promise<string> => await names.nameOf(ferret);
  return {
    start: async (id: TaskId, caller: BoardCaller, key?: string) => await startOnTask(startPorts, id, caller, key),
    /** Who has the task now, by the rule the page and the start go by. */
    holder: async (id: TaskId) => heldBy((await startPorts.card(id)).card, await startPorts.live()),
    // In the start's own line: a start whose answer was lost may still be on its way, and is waited for.
    takenBefore: async (id: TaskId, own?: string) =>
      await startPorts.exclusive(
        id,
        async () => await takenBefore({ ...startPorts, waitsForYes: needs.waitsForYes, nameOf }, id, own),
      ),
    startState: async (id: TaskId) =>
      await startStateOf(
        {
          ...startPorts,
          waitsForYes: needs.waitsForYes,
          // Runtimes off, or a read that fails: nobody can say, and the page lets a person choose.
          startsOn: async () => {
            const runtimes = needs.runtimes();
            const chosen = await runtimes?.default().catch(() => undefined);
            if (runtimes === undefined || chosen === undefined) return undefined;
            const words = runtimeWords(await runtimes.catalog().catch(() => []), undefined);
            return words.get(chosen)?.name ?? chosen;
          },
          nameOf,
          refusal: async task =>
            await service.requireHandOver(task).then(
              () => undefined,
              (error: unknown) => {
                if (error instanceof BoardError) return error.message;
                throw error;
              },
            ),
        },
        id,
      ),
  };
};
