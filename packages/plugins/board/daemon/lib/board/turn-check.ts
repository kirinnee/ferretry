import { workLaneCategory, type BoardSkip, type TaskResponse, type TaskRef } from '../../../contract/index.ts';
import type { TranscriptEvent } from './transcript-events.ts';
import { withoutItsLine } from '@ferretry/plugin-conversation/contract';
import { BoardError } from './errors.ts';

/**
 * THE BACKSTOP UNDER THE BOARD RULE (`board-design.md` §3.4, "Turn-end check").
 *
 * A ferret on a board that is ON is told to have a task before its first edit for a new ask (the fixed
 * layer's `Board:` section). A prose rule is not reliable, so when a turn ends the daemon reads it: if the turn did
 * MUTATING work — an edit tool, a git commit or push, a `fy new`, a `gh pr create` — while the session had
 * no focus task in an open lane, the ferret gets ONE queued message telling it to make one, or to record
 * why not with `fy task skip "<why>"`.
 *
 * - **Only where the board is on** (`board-switch.ts`). A ferret on a board the owner turned off has
 *   nothing to be told, and one from before boards were on by default is not told off for that work.
 * - **Evidence, not inference.** Only the turn's own tool calls count. A read-only turn (questions,
 *   research, a plan) never triggers it, however long.
 * - **The work of a task that just ended is work of a task** ({@link isWorkOfEnded}): it was set to done in this very turn, or the turn only commits or
 *   pushes what a finished one left.
 * - **At most once an hour per session.** The send id carries the hour, so a turn end observed twice (a
 *   replayed journal, a restart) is one send, and the check remembers when it last spoke so two turns in
 *   the same hour are one nudge.
 * - **A recorded skip silences it** until the session takes a task, which clears the skip (the session owns
 *   both facts, `config.focusCard` and `config.boardSkip`).
 * - **A turn the nudge started is never checked**, so a reply to it cannot start a loop.
 * - **Never a helper's or a round role's turn**, and never a lead's whose task has no plan or no rounds: those are judged first
 *   by `../work/built-first-service.ts`, which says when this check has nothing to add.
 * - **Silence when unsure.** A task or a session that cannot be read says nothing rather than guessing.
 *
 * Pure except {@link BoardTurnCheck}, which reads and sends through its ports.
 */

/** The first words of every nudge, below the line that says who sent it: how a later turn knows the nudge started it. */
const BOARD_CHECK_OPENING = 'You changed code this turn without a task.';

/** How many transcript events back the turn is looked for. A longer turn is read in part. */
export const BOARD_CHECK_TAIL = 400;

/** The quiet period between two nudges to one session. */
export const BOARD_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/** The tools that write a file: Claude's edit tools and Codex's patch. */
export const EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch']);

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** The shell command a tool call ran, if it ran one: `command` or `cmd`, as a string or an argv. */
export const commandOf = (input: unknown): string | undefined => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const { command, cmd } = input as { readonly command?: unknown; readonly cmd?: unknown };
  const value = command ?? cmd;
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every(part => typeof part === 'string')) return value.join(' ');
  return undefined;
};

/** The mutating commands, each with the words it is reported by. `binary` is the CLI's own name. */
const mutatingCommands = (binary: string): readonly (readonly [RegExp, string])[] => [
  [/\bgit\b(?:\s+-[cC]\s+\S+)*\s+commit\b/u, 'git commit'],
  [/\bgit\b(?:\s+-[cC]\s+\S+)*\s+push\b/u, 'git push'],
  [/\bgh\s+pr\s+create\b/u, 'gh pr create'],
  [new RegExp(`(?:^|[\\s/;&|(])${escapeRegExp(binary)}\\s+new\\b`, 'u'), `${binary} new`],
];

/** A session's last turn: the message that opened it, what followed, and when it began. */
export interface Turn {
  readonly opener: string;
  readonly events: readonly TranscriptEvent[];
  readonly startedAt: string | undefined;
}

/** The session's last turn: everything after its last user-channel message. */
export const lastTurn = (events: readonly TranscriptEvent[]): Turn => {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index] as TranscriptEvent;
    if (event.kind === 'message' && event.role === 'user' && event.inputSource !== 'harness') {
      return { opener: event.text, events: events.slice(index + 1), startedAt: event.timestamp };
    }
  }
  return { opener: '', events: [...events], startedAt: undefined };
};

/**
 * What mutating work the last turn did, each kind named once in the order first seen — empty for a
 * read-only turn, and for a turn the nudge itself started.
 */
export function mutatingWork(events: readonly TranscriptEvent[], binary: string): readonly string[] {
  const { opener, events: turn } = lastTurn(events);
  const opened = withoutItsLine(opener).trimStart();
  // A nudge typed before it lost its `[board] ` tag still started the turn it opened.
  if (opened.startsWith(BOARD_CHECK_OPENING) || opened.startsWith(`[board] ${BOARD_CHECK_OPENING}`)) return [];
  const commands = mutatingCommands(binary);
  const seen: string[] = [];
  const note = (label: string) => {
    if (!seen.includes(label)) seen.push(label);
  };
  for (const event of turn) {
    if (event.kind !== 'tool-call') continue;
    if (EDIT_TOOLS.has(event.call.name)) note(event.call.name);
    const command = commandOf(event.call.input);
    if (command === undefined) continue;
    for (const [pattern, label] of commands) if (pattern.test(command)) note(label);
  }
  return seen;
}

/** The words of the nudge. Short on purpose: it starts a turn. */
export const boardCheckMessage = (binary: string): string =>
  `${BOARD_CHECK_OPENING} Create one (${binary} task new …) or record why not: ${binary} task skip "<why>"`;

/** The send id of the one nudge a session may get in an hour. */
export const boardCheckSendId = (ferret: string, now: number): string =>
  `board-check-${ferret}-${Math.floor(now / BOARD_CHECK_INTERVAL_MS)}`;

/** Whether a task is still being worked: not dropped, and not in a closed lane. */
export const isOpenTask = (response: TaskResponse): boolean =>
  response.card.dropped === null && workLaneCategory(response.card.laneId) !== 'closed';

/** The mutating work that hands over what was made before, and makes nothing. */
const HANDS_OVER: ReadonlySet<string> = new Set(['git commit', 'git push', 'gh pr create']);

/** Whether the turn's work was that of its task, though the task is closed now: it ended while the turn ran, or the turn only handed over what it had made. */
const isWorkOfEnded = ({ card }: TaskResponse, startedAt: string | undefined, seen: readonly string[]): boolean => {
  if (card.dropped !== null) return false;
  if (seen.every(label => HANDS_OVER.has(label))) return true;
  const ended = card.history.findLast(event => event.type === 'staged')?.at;
  return startedAt !== undefined && ended !== undefined && Date.parse(ended) >= Date.parse(startedAt);
};

/** What the check reads and how it sends. */
export interface BoardTurnCheckPorts {
  /** Whether the session has a transcript to read (an agent runtime this daemon can read). */
  readonly readable: (ferret: string) => Promise<boolean>;
  /** Whether the session's board is on; a board that is off is never checked. */
  readonly boardOn: (ferret: string) => Promise<boolean>;
  /** The newest transcript events, oldest first. */
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[]>;
  /** The session's focus task and standing skip (`config.focusCard`, `config.boardSkip`). */
  readonly focus: {
    focusOf(ferret: string): Promise<TaskRef | null>;
    skipOf(ferret: string): Promise<BoardSkip | null>;
  };
  /** One task with its board's lanes; a task that is gone is refused `not-found`. */
  readonly card: (ref: TaskRef) => Promise<TaskResponse>;
  /** The ordinary send; the same id twice is one message. */
  readonly send: (ferret: string, sendId: string, message: string) => Promise<void>;
  /** Journals that a nudge went out, with the work it saw. */
  readonly record: (ferret: string, seen: readonly string[]) => Promise<void>;
  readonly now: () => number;
}

/**
 * Runs the check at a turn end. Every failure is swallowed by the caller: a check that cannot read the
 * transcript, the session or the task says nothing.
 */
export class BoardTurnCheck {
  private readonly lastNudged = new Map<string, number>();

  constructor(
    private readonly ports: BoardTurnCheckPorts,
    private readonly binary: string,
  ) {}

  /** Checks the session's last turn; whether a nudge was sent. */
  async check(ferret: string): Promise<boolean> {
    const now = this.ports.now();
    const last = this.lastNudged.get(ferret);
    if (last !== undefined && now - last < BOARD_CHECK_INTERVAL_MS) return false;
    if (!(await this.ports.readable(ferret))) return false;
    const events = await this.ports.tail(ferret, BOARD_CHECK_TAIL);
    const seen = mutatingWork(events, this.binary);
    if (seen.length === 0) return false;
    if (!(await this.ports.boardOn(ferret))) return false;
    if ((await this.ports.focus.skipOf(ferret)) !== null) return false;
    if (await this.wasOnTask(ferret, lastTurn(events).startedAt, seen)) return false;
    await this.ports.send(ferret, boardCheckSendId(ferret, now), boardCheckMessage(this.binary));
    this.lastNudged.set(ferret, now);
    await this.ports.record(ferret, seen);
    return true;
  }

  private async wasOnTask(ferret: string, startedAt: string | undefined, seen: readonly string[]): Promise<boolean> {
    const focus = await this.ports.focus.focusOf(ferret);
    if (focus === null) return false;
    try {
      const task = await this.ports.card(focus);
      return isOpenTask(task) || isWorkOfEnded(task, startedAt, seen);
    } catch (error) {
      if (error instanceof BoardError && error.code === 'not-found') return false;
      throw error;
    }
  }
}
