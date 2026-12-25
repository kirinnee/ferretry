/**
 * SENT BACK, TWICE AT MOST, THEN THE OWNER (docs/board.md "Built before the task is at work"). At the end of a lead's turn that
 * changed files of its project while its task has no plan, or a plan and no rounds, the lead reads one message with the next steps.
 * A turn that such a message opened and that left the task where it was is the next time. After the second the OWNER gets ONE item:
 * have it reviewed, or leave it. Nothing is ever taken back or deleted.
 *
 * THE COUNT IS THE TASK'S HISTORY: every message leaves a line there, written before it is sent, so a restart forgets nothing, the
 * owner can read it, and one turn end seen twice is one message (a turn that began before the last line was judged already).
 *
 * A FERRET THAT HAS STOPPED CANNOT BE SENT BACK: a Board message never starts one (that stays), so there is no second try to wait for. The
 * owner is asked AT ONCE, without counting, and the same on the Board's clock for a ferret that stopped after the first message. One
 * item per change, kept in the item's own entry, so a restart and a second look never ask twice.
 *
 * NEVER for a helper or a round role: they have a lead, and their work is looked at there. Silence when unsure: whatever cannot be
 * read says nothing.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import type { AlertAbout } from '../board/alert-sends.ts';
import type { TranscriptEvent } from '../board/transcript-events.ts';
import { BOARD_CHECK_TAIL, lastTurn, type Turn } from '../board/turn-check.ts';
import { claimedGo, leaveIn, notHisWords } from './owner-go.ts';
import {
  type BuiltFirst,
  standStillMessage,
  standStillOf,
  stillNote,
  stillToldOf,
  builtFirstMessage,
  builtFirstOf,
  builtFirstSteps,
  type CaseFacts,
  MAX_TOLD,
  namedByCommands,
  openedByUs,
  toldNote,
  toldOf,
  turnWrites,
} from './built-first.ts';
import { type ItemApplied, type ItemState, LEAVE_OPEN, type OpenItem } from './no-review-service.ts';
import type { HisPress } from './his-press.ts';
import type { RoundsHere } from './no-rounds.ts';
import type { ReviewStanding } from './review-gate.ts';
import { BoardError } from '../board/errors.ts';

const BUILT_FIRST = 'built-first:';
export const builtFirstEntry = (id: TaskId, kind: BuiltFirst): string => `${BUILT_FIRST}${id}:${kind}`;
/** The question about a task that stood still has its own entry: it never blocks the one about files changed before a yes, and never the other way. */
export const stillEntry = (id: TaskId): string => `${BUILT_FIRST}${id}:still`;
const ENTRY = /^built-first:([A-Za-z0-9]+):(before|work|still)$/u;
export const parseBuiltFirstEntry = (
  entry: string,
): { readonly id: TaskId; readonly kind: BuiltFirst; readonly still?: true } | undefined => {
  const [, id, kind] = ENTRY.exec(entry) ?? [];
  if (id === undefined || kind === undefined) return undefined;
  // A task that stood still is asked about as the case "no plan": the answer is the same.
  return kind === 'still'
    ? { id: id as TaskId, kind: 'before', still: true }
    : { id: id as TaskId, kind: kind as BuiltFirst };
};

/** What the send ids of the messages about one case start with (the wiring puts `board-` in front). */
const tellKey = (id: TaskId, kind: BuiltFirst): string => `built-first-${id}-${kind}-`;

/** The Board's clock asks only when the ferret has been stopped this long: a move to another login or a restart of the computer asks nothing. */
const STOPPED_FOR_MS = 10 * 60 * 1000;

/** The Board's clock asks only when the last message of this rule is younger than this: nothing old is asked about by itself. */
const STOPPED_ASK_WITHIN_MS = 24 * 60 * 60 * 1000;

const folded = (text: string): string => text.replace(/\s+/gu, ' ');

/** A ferret as this rule reads it. */
export interface TurnFerret {
  readonly name: string;
  readonly folder: string;
  readonly runtime?: string;
  /** A ferret with a lead: a helper, or a role of a round. */
  readonly helper: boolean;
}

export interface BuiltFirstPorts {
  /** `undefined`: it cannot be read, or its folder is not known. */
  readonly ferret: (ferret: string) => Promise<TurnFerret | undefined>;
  readonly boardOn: (ferret: string) => Promise<boolean>;
  /**
   * When the ferret stopped (milliseconds), or `undefined`: it runs, it cannot be read, or the Board may not start it again (the owner's or
   * the Warden's stop, a limit), where "Have it planned" would reach nobody.
   */
  readonly stoppedSince: (ferret: string) => Promise<number | undefined>;
  /** Now, in milliseconds: the Board's clock asks only about work that was sent back lately. */
  readonly nowMs: () => number;
  /** Whether a question of the task waits for the owner. `true` also when that cannot be read: then nothing is said. */
  readonly asked: (task: Task) => Promise<boolean>;
  /** The open tasks: the Board's clock looks at the ones a ferret left after a message. */
  readonly cases: () => Promise<readonly Task[]>;
  readonly skipped: (ferret: string) => Promise<boolean>;
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[]>;
  /** Whether the opener only points at the file that holds a message whose send id starts with `prefix`. */
  readonly pointsAt: (ferret: string, opener: string, prefix: string) => Promise<boolean>;
  /** The open task the ferret works on and holds itself, with enough of its history to count in. */
  readonly leads: (ferret: string) => Promise<Task | undefined>;
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** The files git says were changed in the ferret's folder since a moment; empty when it cannot say. */
  readonly changedSince: (ferret: string, folder: string, since: string) => Promise<readonly string[]>;
  readonly standing: (task: Task) => Promise<ReviewStanding>;
  readonly rounds: (task: Task) => Promise<RoundsHere>;
  /** Whether a round was ever started for the task; `undefined` when nobody can say. */
  readonly started: (task: TaskId) => Promise<boolean | undefined>;
  /** `fy round start …` for the task, with what is known filled in. */
  readonly roundStart: (task: Task, ferret: TurnFerret) => Promise<string>;
  readonly items: {
    raise(entry: string, task: Task, kind: BuiltFirst, name: string, facts: CaseFacts): Promise<void>;
    state(entry: string): Promise<ItemState>;
    openUnder(prefix: string): Promise<readonly OpenItem[]>;
  };
  /** What the owner wrote to this ferret about this task. Rejects when it cannot be read. */
  readonly ownerOn: (ferret: string, task: Task) => Promise<readonly string[]>;
  /** His "Build it" that is the yes to the plan of this task already. */
  readonly hisPress: (ferret: string, task: Task) => Promise<HisPress | undefined>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  /** One message to a ferret, once per key; `about` says whether it hands work over, for a ferret that is stopped by then. */
  /** `'stopped'`: the ferret was stopped, so the words were not delivered. */
  readonly tell: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<'stopped' | undefined>;
  readonly warn: (message: string) => void;
}

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class BuiltFirstService {
  constructor(private readonly ports: BuiltFirstPorts) {}

  /** The end of a ferret's turn. Answers whether this rule has judged it: then no other turn-end check speaks. */
  async turnEnded(ferret: string): Promise<boolean> {
    const who = await this.ports.ferret(ferret);
    // A helper's or a round role's turn is never checked, by nobody: a message about it would reach its lead, untrue.
    if (who?.helper === true) return true;
    if (who === undefined) return false;
    const task = await this.ports.leads(ferret);
    const kind = task === undefined ? undefined : builtFirstOf(task);
    // A tiny task never gets the messages below: `builtFirstOf` leaves out what carries the quick mark.
    if (task === undefined) return false;
    // It holds an open task, so "without a task" would not be true either.
    if (kind === undefined && standStillOf(task) === undefined) return true;
    if (!(await this.ports.boardOn(ferret)) || (await this.ports.skipped(ferret))) return true;
    const last = lastTurn(await this.ports.tail(ferret, BOARD_CHECK_TAIL));
    // A turn longer than the tail began before the oldest event of it.
    const turn = { ...last, startedAt: last.startedAt ?? last.events.find(event => event.timestamp)?.timestamp };
    // A task that needs a plan and is no case of "built first" (an act task, say): only the one line, then the owner.
    if (kind === undefined) {
      await this.standStill(ferret, task, who, turn);
      return true;
    }
    const told = toldOf(task, kind);
    // This turn began before the last message: it is the one that message was about.
    if (told.at !== undefined && !(Date.parse(turn.startedAt ?? '') > Date.parse(told.at))) return true;
    // Our own message about it opened this turn, and the task still stands there: that is the next time, whatever was edited. Any other
    // turn counts when it changed files, WHOEVER opened it: the Board's own line about a new task opens most of them.
    const ours =
      openedByUs(turn, task, kind) ||
      (await this.ports.pointsAt(ferret, turn.opener, `board-${tellKey(task.id, kind)}`));
    if (!ours && !(await this.changedFiles(ferret, who.folder, turn))) {
      // No file was changed: the plan is what is missing, and a lead that ended its turn without one is told once.
      await this.standStill(ferret, task, who, turn);
      return true;
    }
    const facts = await this.factsOf(task, kind, who);
    if (facts === undefined) return true;
    // Where no review can run there is one thing to know at work, once; the item is `no-review-service.ts`'s, when it is built.
    const most = kind === 'work' && facts.noRounds !== undefined ? 1 : MAX_TOLD;
    if (told.times < most) {
      const time = told.times + 1;
      const key = `${tellKey(task.id, kind)}${String(time)}`;
      await this.ports.note(task.id, toldNote(kind, time), `board.${key}`);
      // Its turn just ended, so it is there; stopped in between, it is not started for this: the next move or done says it again.
      const outcome = await this.ports.tell(ferret, builtFirstMessage(kind, task, facts), key, {
        task: task.id,
        start: false,
      });
      // The send itself found it stopped: there is no second try, so the owner has it now, unless the Board may not start it (the owner's stop).
      if (outcome === 'stopped' && most === MAX_TOLD && (await this.stoppedFor(ferret)) !== undefined)
        await this.askOwner(task, kind, who.name, { ...facts, stopped: true });
    } else if (most === MAX_TOLD) await this.askOwner(task, kind, who.name, facts);
    return true;
  }

  /**
   * A ferret's move to work that quotes the owner's "no plan": his whole sentence, when it gives that leave. Refused when it does not, or
   * when that cannot be read; `undefined` when the move claims nothing (the ordinary rules decide).
   */
  async onHisWord(ferret: string, id: TaskId, stage: string, reason: string | undefined): Promise<string | undefined> {
    const task = await this.ports.get(id);
    const quote = task === undefined ? undefined : claimedGo(task, stage, reason);
    if (task === undefined || quote === undefined) return undefined;
    let messages: readonly string[];
    try {
      messages = await this.ports.ownerOn(ferret, task);
    } catch (error) {
      throw new BoardError(
        'blocked-by',
        `what the owner wrote to you cannot be read right now (${said(error)}), so ${formatTaskRef(task)} is not moved on his word: try again, or write the plan`,
      );
    }
    const [leave] = messages.flatMap(message => leaveIn(quote, message) ?? []);
    if (leave === undefined) throw new BoardError('blocked-by', notHisWords(task, quote));
    return leave;
  }

  /** Whether the task waits for something (a dependency, a block, open parts) or for the owner: then nothing is said about its plan. */
  private async waits(task: Task): Promise<boolean> {
    if (task.dependsOn.length > 0 || task.blocked !== null) return true;
    if (Object.keys(task.worldBlocks ?? {}).length > 0) return true;
    if (await this.ports.asked(task).catch(() => true)) return true;
    const cards = await this.ports.cases().catch(() => undefined);
    // Parts below it that are not done: it waits for them. Cards that cannot be read: nothing is said.
    return (
      cards === undefined ||
      cards.some(card => card.parent?.id === task.id && card.dropped === null && card.work.stage !== 'done')
    );
  }

  /**
   * A lead's turn ended, nothing was changed, and its task that needs a plan has none. ONE line to it, once per task (a note first, so
   * a restart forgets nothing). The owner is asked only when the turn that OUR line opened ended the same way, with nothing it waits for
   * (a dependency, a block, open parts, a question): a turn the owner opened, or a talk, never raises it. Never while "built first" has
   * the task, and never twice (its own entry).
   */
  private async standStill(
    ferret: string,
    task: Task,
    who: TurnFerret,
    turn: { readonly startedAt?: string | undefined; readonly opener: string },
  ): Promise<void> {
    const kind = standStillOf(task);
    if (kind === undefined) return;
    if (builtFirstOf(task) !== undefined && toldOf(task, 'before').times > 0) return;
    if ((await this.ports.items.state(builtFirstEntry(task.id, 'before'))) !== 'none') return;
    if (await this.waits(task)) return;
    const told = stillToldOf(task);
    if (told.times === 0) {
      const key = `stand-still-${task.id}`;
      await this.ports.note(task.id, stillNote(), `board.${key}`);
      await this.ports.tell(ferret, standStillMessage(task, kind), key, { task: task.id, start: false });
      return;
    }
    // Only the turn that our line opened: the line begins with the task's name and the words below, whatever wraps it.
    const ours =
      folded(turn.opener).includes(`${formatTaskRef(task)} has no plan yet, and your turn ended without one`) ||
      (await this.ports.pointsAt(ferret, turn.opener, `board-stand-still-${task.id}`));
    if (!ours) return;
    // This turn began before the line was left: it is the turn the line was about, seen twice.
    if (told.at !== undefined && !(Date.parse(turn.startedAt ?? '') > Date.parse(told.at))) return;
    const facts = await this.factsOf(task, 'before', who);
    if (facts !== undefined) await this.askOwner(task, 'before', who.name, { ...facts, still: true });
  }

  private async stoppedFor(ferret: string): Promise<number | undefined> {
    return await this.ports.stoppedSince(ferret).catch(() => undefined);
  }

  /**
   * On the Board's clock: a task whose lead was sent back once and then stopped has no turn end left to count a second time, so the owner
   * is asked here. Never for a task that is no case any more, a helper, a ferret that works without the Board, or work with no review to ask for.
   */
  private async askForStopped(): Promise<void> {
    for (const card of await this.ports.cases()) {
      if (builtFirstOf(card) === undefined && standStillOf(card) === undefined) continue;
      const name = card.assignee ?? card.owner;
      // Stopped for ten minutes or more, and one the Board may start again: a restart of the computer, or Kirin's own stop, asks nothing.
      const since = await this.stoppedFor(name);
      if (since === undefined || this.ports.nowMs() - since < STOPPED_FOR_MS) continue;
      // The list carries no history: the count of messages is read from the task itself.
      const task = await this.ports.get(card.id);
      if (task === undefined) continue;
      const who = await this.ports.ferret(name);
      if (who === undefined || who.helper) continue;
      if (!(await this.ports.boardOn(name)) || (await this.ports.skipped(name))) continue;
      // Only work that was told lately: a line with no readable time, or one a day old or more, is not asked about by itself.
      const lately = (sent: { readonly times: number; readonly at?: string }): boolean => {
        const at = Date.parse(sent.at ?? '');
        return sent.times > 0 && Number.isFinite(at) && this.ports.nowMs() - at < STOPPED_ASK_WITHIN_MS;
      };
      const kind = builtFirstOf(task);
      // A case of "built first" that was sent back (its own lines count first) ...
      if (kind !== undefined && lately(toldOf(task, kind))) {
        const facts = await this.factsOf(task, kind, who);
        if (facts === undefined || (kind === 'work' && facts.noRounds !== undefined)) continue;
        await this.askOwner(task, kind, who.name, { ...facts, stopped: true });
        continue;
      }
      // ... else a task that stood still and was told once, with nothing it waits for and no round-P line.
      if (
        standStillOf(task) === undefined ||
        !lately(stillToldOf(task)) ||
        (kind !== undefined && toldOf(task, kind).times > 0)
      )
        continue;
      if (await this.waits(task)) continue;
      const facts = await this.factsOf(task, 'before', who);
      if (facts !== undefined) await this.askOwner(task, 'before', who.name, { ...facts, still: true, stopped: true });
    }
  }

  private async changedFiles(ferret: string, folder: string, turn: Turn): Promise<boolean> {
    const writes = turnWrites(turn, folder);
    if (writes.files.length > 0) return true;
    if (writes.commands.length === 0 || turn.startedAt === undefined) return false;
    const changed = await this.ports.changedSince(ferret, folder, turn.startedAt);
    return namedByCommands(changed, writes.commands).length > 0;
  }

  /** What the words need, or `undefined` when this is no case after all: it was reviewed, rounds were started, or nobody can say. */
  private async factsOf(task: Task, kind: BuiltFirst, who: TurnFerret): Promise<CaseFacts | undefined> {
    const standing = await this.ports.standing(task);
    // Decided no loop: nothing built is waiting for rounds nobody starts. Before a plan has his yes it is still a case: no loop is no way round the yes.
    const noLoop = standing.kind === 'no-loop';
    if (noLoop && kind === 'work') return undefined;
    // The merge builds such a plan, a pass is a pass, and an unreadable file is the gate's to say.
    if (kind === 'work' && standing.kind !== 'none') return undefined;
    const here = standing.kind === 'off' || noLoop ? undefined : await this.ports.rounds(task);
    if (kind === 'work') {
      if (here === undefined || here.kind === 'unknown') return undefined;
      if ((await this.ports.started(task.id)) !== false) return undefined;
    }
    const noRounds = noLoop ? undefined : here === undefined ? 'off' : here.kind === 'none' ? here.why : undefined;
    // Not read is not there: the steps then end with his yes, and `fy task spec` looks again.
    const press =
      kind === 'before'
        ? await this.ports.hisPress(task.assignee ?? task.owner, task).catch(() => undefined)
        : undefined;
    return {
      ...(noRounds === undefined ? {} : { noRounds }),
      ...(noLoop ? { noLoop } : {}),
      ...(press === undefined ? {} : { press }),
      roundStart: await this.ports.roundStart(task, who),
    };
  }

  private async askOwner(task: Task, kind: BuiltFirst, name: string, facts: CaseFacts): Promise<void> {
    const still = facts.still === true;
    const entry = still ? stillEntry(task.id) : builtFirstEntry(task.id, kind);
    if ((await this.ports.items.state(entry)) !== 'none') return;
    // Never both open: when files were changed with no plan, the question about THAT comes instead of "no plan yet".
    if (!still && kind === 'before')
      for (const open of await this.ports.items.openUnder(stillEntry(task.id)))
        await open.close('Files were changed since, so the question about that comes instead.');
    await this.ports.items.raise(entry, task, kind, name, facts);
  }

  /** On the Board's clock: an open item whose task moved on closes itself. Never rejects. */
  async tidy(): Promise<void> {
    try {
      for (const item of await this.ports.items.openUnder(BUILT_FIRST)) {
        const asked = parseBuiltFirstEntry(item.entry);
        if (asked === undefined) continue;
        const task = await this.ports.get(asked.id);
        if (asked.still === true) {
          if (task !== undefined && standStillOf(task) !== undefined) continue;
        } else if (task !== undefined && builtFirstOf(task) === asked.kind) {
          if (asked.kind === 'before' || (await this.ports.started(asked.id)) !== true) continue;
        }
        await item.close('The task moved on, so this needs no answer any more.');
      }
    } catch (error) {
      this.ports.warn(`the items about work nobody planned were not looked at: ${said(error)}`);
    }
    try {
      await this.askForStopped();
    } catch (error) {
      this.ports.warn(`the stopped ferrets that left work nobody planned were not looked at: ${said(error)}`);
    }
  }

  /** The owner pressed. Before it is recorded (`committed`) it is only checked. */
  async answered(
    asked: { readonly id: TaskId; readonly kind: BuiltFirst; readonly still?: true },
    choice: string,
    answerId: string,
    committed: boolean,
  ): Promise<ItemApplied> {
    const task = await this.ports.get(asked.id);
    if (task === undefined || task.dropped !== null) return { refused: 'that task is gone', kind: 'gone' };
    if (!committed) return 'applied';
    const ref = formatTaskRef(task);
    const lead = task.assignee ?? task.owner;
    const key = `built-first-${answerId}`;
    const off = asked.still === true || (await this.ports.standing(task)).kind === 'off';
    if (choice === LEAVE_OPEN) {
      const seen = off ? 'it has no plan' : 'nobody else has looked at it';
      await this.ports.note(task.id, `the owner leaves it as it is: ${seen}`, `board.${key}`);
      const words = `The owner leaves ${ref} as it is. Ask nothing about it yourself.`;
      await this.ports.tell(lead, words, key, { task: task.id, start: false });
      return 'applied';
    }
    const wants = off ? 'a plan first' : 'somebody else to look at it';
    await this.ports.note(task.id, `the owner wants ${wants}`, `board.${key}`);
    // Its yes came meanwhile, or its rounds did: then the ordinary way is on already.
    if (asked.still === true ? standStillOf(task) === undefined : builtFirstOf(task) !== asked.kind) return 'applied';
    const who = await this.ports.ferret(lead);
    const found = who === undefined ? undefined : await this.factsOf(task, asked.kind, who);
    const facts = found === undefined || asked.still !== true ? found : { ...found, still: true as const };
    if (facts !== undefined)
      await this.ports.tell(
        lead,
        `The owner wants ${off || asked.still === true ? `a plan of ${ref} first` : `somebody else to look at ${ref}`}.${asked.still === true ? '' : ' Keep what you wrote,'} Do this now:\n${builtFirstSteps(asked.kind, task, facts)}`,
        key,
        { task: task.id, start: true },
      );
    return 'applied';
  }

  /** The owner wrote instead of pressing: his words reach the task's lead. */
  async wrote(id: TaskId, words: string, answerId: string): Promise<void> {
    const task = await this.ports.get(id);
    if (task === undefined) return;
    const off = (await this.ports.standing(task)).kind === 'off';
    await this.ports.tell(
      task.assignee ?? task.owner,
      `The owner wrote about ${formatTaskRef(task)}${off ? '' : ', which nobody else has looked at'}: ${words}`,
      `built-first-${answerId}`,
      { task: task.id, start: true },
    );
  }
}
