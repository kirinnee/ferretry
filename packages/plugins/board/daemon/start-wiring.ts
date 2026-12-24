/**
 * Starting a ferret on a task (the owner's Start, `startOnTask`): the ports it reads and writes, built from the board's service,
 * the focus store and the ferrets port. One place that knows how a task becomes a running ferret, so `wiring.ts` only calls it.
 */
import { FerretIdSchema, type FerretsApi, PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { type ProjectsApi, ProjectIdSchema } from '@ferretry/plugin-projects/contract';
import type { TaskId, TaskRef, TaskStartResponse } from '../contract/index.ts';
import type { SqliteFerretFocus } from './adapters/store/focus-store.ts';
import {
  type BoardService,
  ferretStartOf,
  ownerDelegation,
  type StartOnTaskPorts,
  TaskStartRefused,
} from './lib/board/index.ts';
import type { KeyedSerial } from './lib/projects/index.ts';
import type { StackKeeper } from './lib/work/index.ts';
import type { WorkService } from './lib/work/stage-service.ts';

const KEPT_START_KEYS = 256;

export const buildStartPorts = (input: {
  readonly kernel: KernelPorts;
  readonly ferrets: FerretsApi;
  readonly projects: () => ProjectsApi | undefined;
  readonly service: BoardService;
  readonly serial: KeyedSerial;
  readonly stack: StackKeeper;
  readonly focus: SqliteFerretFocus;
  readonly work: WorkService;
}): StartOnTaskPorts => {
  const { kernel, ferrets, service, serial, stack, focus, work } = input;
  const startResults = new Map<string, TaskStartResponse>();
  return {
    card: async id => await service.card(id),
    heldIn: async id => {
      const held = await service.heldInNew(id);
      // A task only assigned waits on nothing: the first turn speaks of New only when his ask is not triaged yet or needs its spec.
      return held?.kind === 'waits' ? undefined : held?.sentence;
    },
    mergeTargetOf: async id => await stack.mergeTarget(id),
    folderOf: async task => {
      const project = ProjectIdSchema.safeParse(task.projectId);
      return project.success ? (await input.projects()?.find(project.data))?.path : undefined;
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
      const started = await ferrets.start(ferretStartOf({ folder, prompt, title }), PERSON_ORIGIN);
      if (!started.ok) {
        // ONE line for the log: the task and the reason, never its title.
        kernel.log.warn(`no ferret started on ${task.id}: ${started.error.reason}`);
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
      // stays in New and the ferret is told). Best effort: the ferret is already running on the task.
      await work.quickStart(task.id, { kind: 'ferret', ferret }).catch(() => null);
      return { ferret, status: 'started' as const };
    },
    recall: key => startResults.get(key),
    remember: (key, result) => {
      startResults.set(key, result);
      if (startResults.size > KEPT_START_KEYS) startResults.delete(startResults.keys().next().value as string);
    },
    stop: async (ferret, reason) => {
      kernel.log.warn(`stopping ferret ${ferret}: ${reason}`);
      await ferrets.stop(FerretIdSchema.parse(ferret), 'now');
    },
    bin: 'fy',
  };
};
