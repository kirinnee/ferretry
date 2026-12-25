import type { AskedQuestionFile, TranscriptEntry } from '@ferretry/core-ferrets/contract';
import type { Question } from '../../../contract/index.ts';
import type { PendingQuestion } from '@ferretry/core-mailbox/contract';
import type { TranscriptEvent } from '../../seams/transcript-types.ts';
import { createHash } from 'node:crypto';
import { parseAskedQuestion } from './asked.ts';
import { paneQuestionUpgrade, projectStructuredQuestion, storedQuestionCount } from './projection.ts';
import type { OpenForm } from './rendered-form.ts';

/** How often the roster is looked at for a question the hook recorded (the plan's 2 s cadence). */
export const QUESTION_WATCH_MS = 2_000;

/** One ferret as the watch sees it: only a Claude Code ferret that is working or idle can be asking. */
export interface WatchedFerret {
  readonly id: string;
  readonly harness: string;
  readonly state: string;
}

/** The part of a ferret's harness seam the watch reads. Both are reads: nothing is typed. */
export interface WatchedHarness {
  askedQuestion?(): Promise<AskedQuestionFile | undefined>;
  readonly transcript: { read(after?: string, limit?: number): Promise<readonly TranscriptEntry[]> };
}

export interface QuestionWatchDeps {
  /** Every ferret, with its harness key and state. */
  roster(): Promise<readonly WatchedFerret[]>;
  harness(ferret: string): Promise<WatchedHarness | undefined>;
  /** `question.json` as it stands. */
  current(ferret: string): Promise<Question | undefined>;
  /**
   * The tool id the answered stamp (`question-answered.json`) names: the last question an answer visibly landed on. A
   * payload or a stored question for that id is over whatever the transcript has caught up to (v4's answered-stamp
   * reconciliation); `undefined` when none was answered. A read that fails throws, and decides nothing.
   */
  lastAnswered(ferret: string): Promise<string | undefined>;
  /** The one writer (`writeAskedQuestion`): the question stored, or `undefined` when the payload cannot be stored whole. */
  write(
    ferret: string,
    payload: string,
    askedAt: AskedQuestionFile['writtenAt'],
    transcript: string | undefined,
  ): Promise<Question | undefined>;
  /** The exact-id clear (`clearAskedQuestion`). */
  clear(ferret: string, toolUseId: string): Promise<void>;
  asked(ferret: string, toolUseId: string): Promise<void>;
  answered(ferret: string, toolUseId: string): Promise<void>;
  /**
   * Codex's half. Its `request_user_input` call is in the transcript while the form is open (no hook file): the tail of the
   * ferret's own proved transcript as parsed events; `'unreadable'` when it cannot be read (then nothing is decided);
   * `undefined` for a ferret that is not a Codex one (its hook file is read instead). Absent: Codex is not watched.
   */
  transcriptEvents?(ferret: string, limit?: number): Promise<readonly TranscriptEvent[] | 'unreadable' | undefined>;
  /**
   * The harness's OWN id of the conversation the ferret's transcript holds now (a Codex rollout's session id), never a path
   * or a handle token: a renamed file is the same conversation. It is stored with a Codex question when first seen, and is
   * the only evidence that the conversation was replaced (a tail that merely lacks the call is not: the reader keeps a
   * bounded window). `undefined` when it cannot be told. Absent: a changed conversation is never inferred.
   */
  conversation?(ferret: string): Promise<string | undefined>;
  /**
   * The one writer for a question the transcript projected (it has no hook payload): stored whole, or `undefined`.
   * `askedAt` is the call's own time, or absent when the event carried none (the writer stamps the instant it saw it).
   * `conversation` is stored with the question (see {@link QuestionWatchDeps.conversation}).
   */
  writeProjected?(
    ferret: string,
    pending: PendingQuestion,
    askedAt: string | undefined,
    conversation?: string,
  ): Promise<Question | undefined>;
  /**
   * M7, Claude's half: what the ferret's PANE shows. `form` is the structured question on screen (`readOpenForm`);
   * `ownsPane` is a numbered surface that is not an extractable question (a review page, a form scrolled out of the
   * capture), which keeps a stored question open rather than reading as gone; `'unreadable'` decides nothing. Absent:
   * Claude is watched by its hook file and its transcript only. Needs {@link writeProjected} and {@link transcriptEvents}.
   */
  paneForm?(ferret: string): Promise<{ readonly form?: OpenForm; readonly ownsPane: boolean } | 'unreadable'>;
}

/** What the first half of a look decided, and the transcript's events it read (for the pane half, so they are read once). */
interface CodexLook {
  readonly done: 'handled' | 'skip';
  readonly events?: readonly TranscriptEvent[] | 'unreadable';
}

/** The id of a question read from the pane: Claude writes its tool call only once the form is answered, so there is none to read. */
const PANE_ID = 'pane:';
export const isPaneQuestionId = (toolUseId: string): boolean => toolUseId.startsWith(PANE_ID);
const compact = (value: string): string => value.replace(/\s+/gu, ' ').trim();
/** What a form IS, whatever the transcript has gained since: two looks at one form agree, two askings of one text do not. */
const formKey = (form: OpenForm): string =>
  createHash('sha256')
    .update(JSON.stringify([form.header, form.question, form.options.map(option => option.label), form.multiple]))
    .digest('hex')
    .slice(0, 16);
/** The pane question's id: its content, then where the conversation stood when it appeared (a later asking of the same words is a new question). */
const paneQuestionId = (form: OpenForm, events: readonly TranscriptEvent[]): string =>
  `${PANE_ID}${formKey(form)}:${events.findLast(event => event.timestamp !== undefined)?.timestamp ?? events.length}`;

/** How many looks in a row a stored pane question's form must be missing from a readable pane before it is over (a redraw is not an end). */
export const PANE_GONE_LOOKS = 2;

/** How many of a Codex transcript's newest events a look projects (the open call is among the newest). */
export const QUESTION_TAIL_EVENTS = 200;
/**
 * The wider read made once, only for a stored question whose call AND result are both outside the newest
 * {@link QUESTION_TAIL_EVENTS}: it looks for the exact ids further back before deciding anything.
 */
export const QUESTION_DEEP_EVENTS = 2_000;

const callsTool = (event: TranscriptEvent, toolUseId: string): boolean =>
  event.kind === 'tool-call' && event.call.id === toolUseId;
const resultsTool = (event: TranscriptEvent, toolUseId: string): boolean =>
  event.kind === 'tool-result' && event.result.callId === toolUseId;

/**
 * Whether the transcript records THIS pane question as answered or dismissed: a result, written after it was asked, for a
 * question-tool call whose first question is these very words. The call carries no id we hold, so the words and the time
 * stand in for it.
 */
function paneAnswered(events: readonly TranscriptEvent[], open: Question): boolean {
  const askedAtMs = Date.parse(open.askedAt);
  const ids = new Set(
    events.flatMap(event =>
      event.kind === 'tool-call' && compact(event.call.questions?.[0]?.question ?? '') === compact(open.text)
        ? [event.call.id]
        : [],
    ),
  );
  return events.some(
    event =>
      event.kind === 'tool-result' && ids.has(event.result.callId) && Date.parse(event.timestamp ?? '') > askedAtMs,
  );
}

/** The harness whose asking leaves a hook file: Claude Code's. */
const CLAUDE_CODE = 'claude-code';
/** The harness whose asking is read from its transcript: Codex's `request_user_input`. */
const CODEX = 'codex';

/** How many looks store one payload before a state store that keeps failing is left alone (looks are 2 s apart). */
const WRITE_ATTEMPTS = 5;

/** Whether the entry made this call or carries its result, by id (the harness reader puts the ids in `entry.tools`). */
function namesTool(entry: TranscriptEntry, toolUseId: string): boolean {
  return (entry.tools?.calls?.includes(toolUseId) ?? false) || (entry.tools?.results?.includes(toolUseId) ?? false);
}

/**
 * Whether the transcript says the question is over: an entry names the call or its result by id (exactly: the id is a
 * field of the entry, never searched for in prose), or holds any event newer than the question.
 */
function endedBy(entries: readonly TranscriptEntry[], toolUseId: string, askedAtMs: number): boolean {
  return entries.some(entry => {
    const at = Date.parse(entry.at);
    if (Number.isFinite(at) && at > askedAtMs) return true;
    return namesTool(entry, toolUseId);
  });
}

/**
 * THE QUESTION WATCH: sees the question Claude Code's hook recorded and makes it `question.json`, and retires it when the
 * transcript says it was answered. The app, the agenda and the Console read `question.json`; this is the only thing that
 * puts a question there. Nothing is typed: it reads the hook's file and the transcript.
 *
 * - A payload is stored once (by its text, per ferret): the hook leaves the file after the form is answered, so a payload
 *   already stored, answered or refused is not stored again. A payload the transcript already names, or that is older than
 *   a transcript event, is a question that is over (a daemon restart meets that file again) and is never shown.
 * - A transcript that cannot be read decides nothing: the payload is looked at again at the next look.
 * - Looks are serial per ferret, so a slow transcript read never overlaps itself.
 */
export class QuestionWatch {
  readonly #seen = new Map<string, string>();
  /** A payload whose write failed, and how many looks have tried it (bounded by {@link WRITE_ATTEMPTS}). */
  readonly #failed = new Map<string, { readonly payload: string; readonly attempts: number }>();
  readonly #looking = new Map<string, Promise<void>>();
  /** Looks in a row at which a stored pane question's form was missing from a readable pane. */
  readonly #gone = new Map<string, number>();

  constructor(private readonly deps: QuestionWatchDeps) {}

  /** One look at every ferret that can be asking. A ferret whose look fails is skipped; the others are still looked at. */
  async sweep(): Promise<void> {
    const roster = await this.deps.roster();
    for (const ferret of roster) {
      if (
        (ferret.harness !== CLAUDE_CODE && !(ferret.harness === CODEX && this.deps.transcriptEvents !== undefined)) ||
        (ferret.state !== 'working' && ferret.state !== 'idle')
      )
        continue;
      await this.look(ferret.id, ferret.harness, ferret.state === 'working').catch(() => undefined);
    }
  }

  /**
   * One look at one ferret, after any look already running for it. A caller that says nothing of the harness is a state
   * change Ferrets reported: the roster says which it is, and its pane is read once, because a question can appear in
   * any state.
   */
  async look(ferret: string, harness?: string, working = true): Promise<void> {
    const previous = this.#looking.get(ferret) ?? Promise.resolve();
    const mine = previous.catch(() => undefined).then(async () => await this.#lookNow(ferret, harness, working));
    this.#looking.set(ferret, mine);
    try {
      await mine;
    } finally {
      if (this.#looking.get(ferret) === mine) this.#looking.delete(ferret);
    }
  }

  /** The ferret stopped or went away: what was stored for it is forgotten, so a revive's old file is read afresh. */
  forget(ferret: string): void {
    this.#seen.delete(ferret);
    this.#failed.delete(ferret);
    this.#gone.delete(ferret);
  }

  async #lookNow(ferret: string, family: string | undefined, working: boolean): Promise<void> {
    family ??= (await this.deps.roster()).find(known => known.id === ferret)?.harness;
    if (family !== CLAUDE_CODE && family !== CODEX) return;
    const claude = family === CLAUDE_CODE;
    // The transcript's events are read ONCE per look (by the first half) and handed on to the pane half.
    const first = await this.#codex(ferret, claude);
    if (first.done === 'handled') return;
    const harness = await this.deps.harness(ferret);
    if (harness === undefined) return;
    await this.#hookFile(ferret, harness);
    if (claude && this.deps.paneForm !== undefined) await this.#pane(ferret, working, first.events);
  }

  /** The question Claude's hook recorded, for a ferret launched with the hook (older launches; a new one writes none). */
  async #hookFile(ferret: string, harness: WatchedHarness): Promise<void> {
    let open = await this.deps.current(ferret);
    // Read before the file, so a stamp written in between can only make a question over, never bring one back.
    const stamped = await this.deps.lastAnswered(ferret);
    if (
      open !== undefined &&
      !isPaneQuestionId(open.toolUseId) &&
      (open.toolUseId === stamped || (await this.#over(harness, open.toolUseId, Date.parse(open.askedAt))) === true)
    ) {
      await this.deps.clear(ferret, open.toolUseId);
      await this.deps.answered(ferret, open.toolUseId);
      open = undefined;
    }
    const file = await harness.askedQuestion?.();
    if (file === undefined || this.#seen.get(ferret) === file.payload) return;
    const parsed = parseAskedQuestion(file.payload, Date.parse(file.writtenAt), file.transcript);
    if (parsed !== undefined) {
      // A form an answer already landed on: the hook leaves its file behind, so it is never stored again.
      if (parsed.toolUseId === stamped) {
        this.#seen.set(ferret, file.payload);
        return;
      }
      const over = await this.#over(harness, parsed.toolUseId, parsed.askedAtMs);
      // Unreadable: decide nothing, look again. Over: a question that is gone, never shown.
      if (over === undefined) return;
      if (over) {
        this.#seen.set(ferret, file.payload);
        return;
      }
    }
    // The payload is remembered only once the write has landed: a transient state failure leaves it unseen, so the next
    // look stores it. A payload that keeps failing is retried a bounded number of looks, then left (a forget or a new
    // payload starts it afresh), so a broken store is not hammered forever. Publishing is separate: it runs after the
    // payload is remembered, so a publish failure never writes (or announces) the question a second time.
    try {
      const stored = await this.deps.write(ferret, file.payload, file.writtenAt, file.transcript);
      this.#seen.set(ferret, file.payload);
      this.#failed.delete(ferret);
      // The write replaces the file whole: the question it held is gone, and its card goes with it.
      if (open !== undefined && stored?.toolUseId !== open.toolUseId) await this.deps.answered(ferret, open.toolUseId);
      if (stored !== undefined) await this.deps.asked(ferret, stored.toolUseId);
    } catch (error) {
      if (this.#seen.get(ferret) === file.payload) throw error;
      const previous = this.#failed.get(ferret);
      const attempts = (previous?.payload === file.payload ? previous.attempts : 0) + 1;
      if (attempts >= WRITE_ATTEMPTS) {
        this.#seen.set(ferret, file.payload);
        this.#failed.delete(ferret);
      } else this.#failed.set(ferret, { payload: file.payload, attempts });
      throw error;
    }
  }

  /**
   * A Codex ferret's look: the transcript IS the evidence. The open call is stored once; it is retired by the call's own
   * result (the only release a tail carries: a turn event is not one), or by the answered stamp. A transcript that cannot
   * be read decides nothing. `'skip'` means this is not a Codex ferret (or the half is not mounted), so the hook path runs.
   *
   * M7: a Claude ferret takes the same path for the one case its transcript can show an open form (a `tool_use` of its
   * question tool with no result yet), and otherwise `'skip'`s to the hook file and the pane. Its transcript does NOT hold
   * an open call back in the long run (the call lands with its result), so for Claude an open question is never retired
   * for the call's absence: only by its result, its answered stamp, or a different pending call.
   */
  async #codex(ferret: string, claude = false): Promise<CodexLook> {
    const read = this.deps.transcriptEvents;
    const write = this.deps.writeProjected;
    if (read === undefined || write === undefined) return { done: 'skip' };
    const events = await read(ferret);
    if (events === undefined) return { done: 'skip' };
    const out = (done: CodexLook['done']): CodexLook => ({ done, events });
    if (events === 'unreadable') return out(claude ? 'skip' : 'handled');
    const open = await this.deps.current(ferret);
    const stamped = await this.deps.lastAnswered(ferret);
    const projection = projectStructuredQuestion(events);
    const pending = projection.kind === 'pending' ? projection.question : undefined;
    // The call for the very form a pane question was read from is that question's upgrade, not another question.
    const upgrade =
      claude && open !== undefined && isPaneQuestionId(open.toolUseId)
        ? paneQuestionUpgrade(open, projection)
        : undefined;
    const over =
      open !== undefined &&
      (open.toolUseId === stamped ||
        (projection.kind === 'resolved' && projection.toolUseId === open.toolUseId) ||
        (pending !== undefined && upgrade === undefined && pending.toolUseId !== open.toolUseId) ||
        (claude
          ? events.some(event => resultsTool(event, open.toolUseId)) ||
            (isPaneQuestionId(open.toolUseId) && paneAnswered(events, open))
          : await this.#codexReleased(ferret, open, events)));
    if (over) {
      await this.deps.clear(ferret, open.toolUseId);
      await this.deps.answered(ferret, open.toolUseId);
    }
    // A pane question holds only the tab that was on screen: the call carries them all, so it is stored whole, in place
    // (same id, same time: nothing is retired or asked anew). The pane's own look still runs for its retirement.
    if (upgrade !== undefined && open !== undefined && !over) {
      if (upgrade.questions.length > storedQuestionCount(open)) {
        const stored = await write(ferret, upgrade, open.askedAt, open.conversation);
        if (stored !== undefined) await this.deps.asked(ferret, stored.toolUseId);
      }
      return out('skip');
    }
    if (pending === undefined) return out(claude ? 'skip' : 'handled');
    if (pending.toolUseId === stamped) return out('handled');
    if (!over && open?.toolUseId === pending.toolUseId) return out('handled');
    const key = `codex:${pending.toolUseId}`;
    if (this.#seen.get(ferret) === key) return out('handled');
    try {
      // The conversation is stored WITH the question the first time it is seen, so a later watcher (after a restart) can tell a switch.
      const conversation = claude ? undefined : await this.deps.conversation?.(ferret).catch(() => undefined);
      const stored = await write(ferret, pending, pending.askedAt, conversation);
      this.#seen.set(ferret, key);
      this.#failed.delete(ferret);
      if (stored !== undefined) await this.deps.asked(ferret, stored.toolUseId);
    } catch (error) {
      if (this.#seen.get(ferret) === key) throw error;
      const previous = this.#failed.get(ferret);
      const attempts = (previous?.payload === key ? previous.attempts : 0) + 1;
      if (attempts >= WRITE_ATTEMPTS) {
        this.#seen.set(ferret, key);
        this.#failed.delete(ferret);
      } else this.#failed.set(ferret, { payload: key, attempts });
      throw error;
    }
    return out('handled');
  }

  /**
   * M7: the question a Claude ferret's PANE shows. Claude writes its question call to the transcript only once the form is
   * answered, so the screen is the one place an open form is visible; the transcript then says it is over. A form read off
   * the screen is stored as a pane question ({@link paneQuestionId}) through the one writer Codex's projected questions use,
   * so the mailbox, the Agenda card and the answer path see the same `question.json` the hook used to produce.
   *
   * Over is: the answered stamp, the transcript's own result for those words ({@link paneAnswered}), another form on the
   * pane, or {@link PANE_GONE_LOOKS} looks of a readable pane that holds no numbered surface at all. A question the hook (or a
   * real transcript call) stored is left to its own retirement. Reads only.
   */
  async #pane(
    ferret: string,
    working: boolean,
    events: readonly TranscriptEvent[] | 'unreadable' | undefined,
  ): Promise<void> {
    const read = this.deps.paneForm;
    const write = this.deps.writeProjected;
    if (read === undefined || write === undefined || events === undefined || events === 'unreadable') return;
    const open = await this.deps.current(ferret);
    const mine = open !== undefined && isPaneQuestionId(open.toolUseId);
    // The pane of an idle ferret with nothing stored is not read: a question is asked inside a turn.
    if ((open !== undefined && !mine) || (open === undefined && !working)) return;
    const seen = await read(ferret);
    if (seen === 'unreadable') return;
    const retire = async (question: Question): Promise<void> => {
      this.#gone.delete(ferret);
      await this.deps.clear(ferret, question.toolUseId);
      await this.deps.answered(ferret, question.toolUseId);
    };
    if (mine && paneAnswered(events, open)) return await retire(open);
    if (seen.form === undefined) {
      if (!mine || seen.ownsPane) return void this.#gone.delete(ferret);
      const misses = (this.#gone.get(ferret) ?? 0) + 1;
      if (misses < PANE_GONE_LOOKS) return void this.#gone.set(ferret, misses);
      return await retire(open);
    }
    this.#gone.delete(ferret);
    const key = formKey(seen.form);
    if (mine && open.toolUseId.startsWith(`${PANE_ID}${key}:`)) return;
    const id = paneQuestionId(seen.form, events);
    if (id === (await this.deps.lastAnswered(ferret))) return;
    if (mine) await retire(open);
    const { header, question, options, multiple } = seen.form;
    const stored = await write(
      ferret,
      {
        toolUseId: id,
        questions: [
          {
            ...(header === undefined ? {} : { header }),
            question,
            options: [...options],
            ...(multiple ? { multiSelect: true } : {}),
          },
        ],
      },
      undefined,
    );
    if (stored !== undefined) await this.deps.asked(ferret, stored.toolUseId);
  }

  /**
   * Whether the transcript positively releases the STORED question, independently of the projector's one final pick (a
   * result whose call left the newest tail, or an earlier question's result behind a later question, projects to none):
   *
   * 1. its exact tool-result is among the events: released;
   * 2. its exact call is among them with no result: still open (a turn event is never release evidence);
   * 3. neither: a tail that lacks the call proves nothing (the reader's window is bounded and says neither where it began
   *    nor whether it is whole), so a full tail takes one wider read for the exact ids (a result there releases, a call
   *    there keeps it), and then the ONLY release is positive evidence the conversation was replaced: the ferret's
   *    transcript holds a different conversation (its native id, stored with the question) from the one it was asked in.
   *
   * An unreadable wide read decides nothing. An empty read decides nothing (a transcript still being written).
   */
  async #codexReleased(ferret: string, open: Question, events: readonly TranscriptEvent[]): Promise<boolean> {
    const toolUseId = open.toolUseId;
    if (events.some(event => resultsTool(event, toolUseId))) return true;
    if (events.some(event => callsTool(event, toolUseId))) return false;
    if (events.length === 0) return false;
    if (events.length >= QUESTION_TAIL_EVENTS) {
      const wide = await this.deps.transcriptEvents?.(ferret, QUESTION_DEEP_EVENTS);
      if (wide === undefined || wide === 'unreadable') return false;
      if (wide.some(event => resultsTool(event, toolUseId))) return true;
      if (wide.some(event => callsTool(event, toolUseId))) return false;
    }
    // The conversation the question was first seen in is stored with it, so this holds across a restart. A question stored
    // without one (an older file) is never retired by a switch.
    const known = open.conversation;
    const now = known === undefined ? undefined : await this.deps.conversation?.(ferret).catch(() => undefined);
    return known !== undefined && now !== undefined && now !== known;
  }

  /** `true` the question is over, `false` still open, `undefined` the transcript could not be read. */
  async #over(harness: WatchedHarness, toolUseId: string, askedAtMs: number): Promise<boolean | undefined> {
    const entries = await harness.transcript.read().then(
      read => read,
      () => undefined,
    );
    return entries === undefined ? undefined : endedBy(entries, toolUseId, askedAtMs);
  }
}
