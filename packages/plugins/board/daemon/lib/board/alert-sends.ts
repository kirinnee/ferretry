/**
 * A BOARD ALERT IS NEVER TYPED INTO THE OWNER'S OWN CHAT. A stale task, a red CI and a PR closed unmerged are
 * routed by `noticeRecipient` (`notice-route.ts`), which falls to an interactive session only when no automatic one is alive —
 * and for a lead the owner chats with, whose helpers have ended, that is nearly always: from 2026-10-31 to
 * 2026-11-03 one such lead had 177 of them typed into it as turns, 158 of them "CI is red".
 *
 * The send path cannot hold them back: a daemon message to an interactive session is not in the queue's delivery
 * order (`boardOnly`), so the queue hands it to the direct send path, which TYPES it. So this does, at the one
 * place every alert passes, whoever it was routed to — the alert route, the pre-routing fallback, or a helper's
 * lead standing in for it. The session's mode is read as the send path reads it (`config.mode`).
 *
 * Holding one back loses nothing the board does not show: a red CI is the task's PR fact, a PR closed unmerged is
 * a note in the task's history, a stale task is its activity. The alert is journalled on the session it was for,
 * so what was withheld can be counted. An automatic session gets every alert as before.
 *
 * A PRIVATE task is hidden from the default board, so a red CI or a PR closed unmerged on one is seen by nobody
 * who does not open it. Such an alert is also written as a note on the nearest PUBLIC ancestor that is still open ({@link AlertSurface}),
 * which the owner's default board does show — still not a turn. A stale nudge is journalled only: it is a task's own
 * quiet, and a note on its parent would count as the parent's activity.
 */
import type { Task, TaskId } from '../../../contract/index.ts';

/** How a ferret takes messages: `interactive` is the owner's own chat, `auto` a ferret on its own errand. */
export type InteractionMode = 'auto' | 'interactive';

/** A daemon notice to an interactive ferret is never typed into it: it belongs on the board, not in the queue. */
const boardOnly = (mode: InteractionMode): boolean => mode === 'interactive';

import { BoardIndex, taskCategory } from './graph.ts';
import { isOpenOnBoard } from './query.ts';
import { taskVisibility } from './visibility.ts';

/** The task an alert is about, and whether its words hand work over (a stopped ferret is then started again) or are only a word (a note on the task). */
export interface AlertAbout {
  readonly task: TaskId;
  readonly start: boolean;
  /** To this very ferret: whoever sends it chose who hears it already, so a lead that has a lead itself is not passed over. */
  readonly exactly?: true;
}

export interface BoardAlertPorts {
  /** How the session takes messages, as the send path reads it; `undefined` when it cannot be read. */
  mode(ferret: string): Promise<InteractionMode | undefined>;
  /** Sends the alert to the session through the ordinary send path, as the Board's; `about` says what becomes of it when the session is stopped. */
  send(ferret: string, message: string, about?: AlertAbout): Promise<void>;
  /**
   * Sends a task's REMINDER: as {@link send}, but one key per task, so it replaces the one still waiting in the same
   * queue instead of piling up behind it.
   */
  remind(ferret: string, message: string, task: TaskId): Promise<void>;
  /** Takes back a task's reminder still waiting in the ferret's queue; never a delivered one, never another message. */
  withdraw(ferret: string, task: TaskId): Promise<void>;
  /** Journals an alert that was held back on the session it was for. */
  withheld(ferret: string, message: string): Promise<void>;
  /** Puts a held-back alert about a task where the board shows it, without typing it anywhere. */
  surface(task: TaskId, message: string): Promise<void>;
}

/** What became of one alert: typed by the send path, or held back from an interactive session. */
export type BoardAlertOutcome = 'sent' | 'withheld';

export class BoardAlerts {
  constructor(private readonly ports: BoardAlertPorts) {}

  /**
   * Sends one alert unless its session is interactive. A session whose mode cannot be read — or whose read fails —
   * is sent to: the send path refuses one it cannot read, exactly as before. `about` names the task whose
   * actionable alert this is, so a held-back one can be surfaced on the board.
   */
  async send(
    ferret: string,
    message: string,
    about?: TaskId,
    options?: { readonly start?: boolean; readonly surface?: boolean },
  ): Promise<BoardAlertOutcome> {
    const mode = await this.ports.mode(ferret).catch(() => undefined);
    if (mode !== undefined && boardOnly(mode)) {
      await this.ports.withheld(ferret, message);
      if (about !== undefined && options?.surface !== false) await this.ports.surface(about, message);
      return 'withheld';
    }
    await this.ports.send(
      ferret,
      message,
      about === undefined ? undefined : { task: about, start: options?.start ?? true },
    );
    return 'sent';
  }

  /** {@link send} for a task's reminder (replacing the one still waiting); held back from an interactive session the same way. */
  async remind(ferret: string, message: string, task: TaskId): Promise<BoardAlertOutcome> {
    const mode = await this.ports.mode(ferret).catch(() => undefined);
    if (mode !== undefined && boardOnly(mode)) {
      await this.ports.withheld(ferret, message);
      return 'withheld';
    }
    await this.ports.remind(ferret, message, task);
    return 'sent';
  }

  async withdraw(ferret: string, task: TaskId): Promise<void> {
    await this.ports.withdraw(ferret, task);
  }
}

export interface AlertSurfacePorts {
  /** A task with its ancestors and the rest of its neighbourhood: never the whole board. */
  around(id: TaskId): Promise<{ readonly cards: readonly Task[] }>;
  /** Writes a note on a task's history as the daemon. */
  note(task: TaskId, text: string): Promise<void>;
  machineId(): string | undefined;
}

/**
 * The nearest ancestor of `task` that is public AND on the default board (open, not dropped, not in a closed lane —
 * the board's own `isOpenOnBoard`), never the task itself; `undefined` when there is none. An archived ancestor is
 * walked past: a note on it would sit where the default board does not list it.
 */
const visibleAncestor = (task: Task, index: BoardIndex): Task | undefined => {
  const seen = new Set<TaskId>([task.id]);
  let parent = task.parent === null ? undefined : index.get(task.parent);
  while (parent !== undefined && !seen.has(parent.id)) {
    if (taskVisibility(parent) === 'public' && isOpenOnBoard(taskCategory(parent), parent.dropped !== null))
      return parent;
    seen.add(parent.id);
    parent = parent.parent === null ? undefined : index.get(parent.parent);
  }
  return undefined;
};

/**
 * Where a held-back alert about a PRIVATE task is seen: a note on its nearest public ancestor that the default
 * board lists (open). A public task needs nothing (its own PR facts show), and a private task with no such ancestor
 * has nowhere visible to go — journalled only, a declared gap (docs/board.md).
 */
export class AlertSurface {
  constructor(private readonly ports: AlertSurfacePorts) {}

  async surface(id: TaskId, message: string): Promise<void> {
    const { cards: tasks } = await this.ports.around(id);
    const task = tasks.find(entry => entry.id === id);
    if (task === undefined || taskVisibility(task) === 'public') return;
    const ancestor = visibleAncestor(task, new BoardIndex(tasks, this.ports.machineId() ?? ''));
    if (ancestor !== undefined)
      await this.ports.note(ancestor.id, `sub-task alert, not typed to the interactive lead: ${message}`);
  }
}
