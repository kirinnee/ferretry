/**
 * What Board contributes to the hooks and events other plugins declare: its hook takers (`start.decide`, `sitrep.lines`,
 * `turn.ended`, the ferret life hooks, the search and reference catalogs, the archive keeps, the launch parts, the agenda
 * context and the topic activity) and the events it subscribes to. One table here, so `index.ts` only passes the parts.
 */
import type { StateFileDef } from '@ferretry/kernel/contract';
import type { HookImplsOf, SubscribersOf } from '@ferretry/kernel/manifest';
import type { TaskId } from '../contract/index.ts';
import type manifest from '../manifest.ts';
import { boardAgendaContext } from './adapters/agenda-context.ts';
import { boardArchiveKeeps } from './adapters/archive-keeps.ts';
import { BoardReferenceCatalog } from './adapters/reference-catalog.ts';
import { boardLaunchParts } from './launch-wiring.ts';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { BoardWorld } from './wiring.ts';

export const boardHooks = (input: {
  readonly kernel: KernelPorts;
  readonly world: BoardWorld;
  /** Wakes the planner (a ferret was archived or started: a freed slot may let something start). */
  readonly kickPlanner: () => void;
  readonly planningSkill: StateFileDef;
}): HookImplsOf<typeof manifest> => {
  const { kernel, world, kickPlanner } = input;
  const { service } = world;
  return {
    'start.decide': async input => await world.startDecide(input),
    'agenda.context:board': boardAgendaContext({ focusOf: async ferret => await world.focus.focusOf(ferret) }),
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
    'launch.parts': () => boardLaunchParts(kernel, input.planningSkill),
    // A turn ended (Conversation): the turn-end check.
    'turn.ended': async payload => {
      await world.turnEnded(payload.ferret);
    },
    // Ferrets: a ferret was archived (its steps go with it), started (its task) or said done (noted on that task).
    'ferret.changed': async payload => {
      await world.ferretArchived(payload);
      kickPlanner();
    },
    'ferret.started': async payload => {
      await world.ferretStarted(payload);
      kickPlanner();
    },
    'ferret.done': async payload => await world.ferretDone(payload),
  };
};

/** The events Board subscribes to. `asksChanged` is the project needs' own read, told when the asks change. */
export const boardSubscribers = (input: {
  readonly world: BoardWorld;
  readonly manifestId: string;
  readonly asksChanged: () => void;
}): SubscribersOf<typeof manifest> => {
  const { world } = input;
  return {
    // Anything about the machine's asks changed: the tasks' asks are read once more, then kept until the next change.
    'asks.v2.changed': () => {
      world.asksChanged();
      input.asksChanged();
    },
    // A watch started on a task (Loops): the topic the task hangs on is brought back if it was archived.
    'loops.v1.watch-started': async started => {
      // Loops names the task by its id as Board wrote it; an id Board does not hold wakes nothing.
      await world.topicHooks.watchStarted(started.task as TaskId);
    },
    'asks.v2.answered': async wake => {
      if (wake.raiser !== input.manifestId) return;
      // A wake-up is never the truth: the answers feed is read from the board's durable cursor, and every answer past
      // it (this one, and any recorded while the board was off) goes through the SAME apply as the hook, once by its
      // answer id; the tasks' asks then follow.
      await world.drainAnswers();
    },
  };
};
