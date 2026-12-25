/**
 * COMMAND PROMPT: a Claude Code ferret parked on "Do you want to proceed?" for a shell command is answered by Warden.
 *
 * ═══ WHY ═══
 *
 * In 14 days Claude asked 64 times and nobody decided 61: its own timer refused them, and every second of countdown
 * text made a new prompt id, so a prompt became a card a second. Warden now judges the command and presses for the owner.
 *
 * ═══ WHAT IT DOES (one prompt = one episode) ═══
 *
 * The command comes from a {@link CommandPromptPorts.read} (the ferret's prompt, with a provenance: the exact input of its
 * own transcript's pending tool call, or, when that cannot be had, the recorded pane). The fixed rules
 * (`command-judge.ts`, over the closed `run-allowlist.ts`; refuse is the default) judge it; nothing else is read. Then, for an AUTO ferret:
 *
 *   TRUSTED   → only a command whose provenance is `transcript` (Claude's own tool call, read by the adapter and never copied
 *               from data) can be SAFE. A command read off the pane (`pane`: the transcript could not be read, was ambiguous, or
 *               named another call) is declined with the gentle `untrusted` hint, however plain it looks.
 *   SAFE      → read the record and the live frame again; the SAME prompt must still be up with exactly one cursor row,
 *               on `1. Yes`, which Ferrets recorded too; press Enter, guarded in the write path itself (the port re-reads and presses only if the frame still passes).
 *   NOT YET   → a command read off the pane that WOULD be safe if the transcript vouched for it is waited on for ONE look (nothing
 *               pressed, nothing said): Claude shows the prompt a moment before its transcript holds the call. Still no transcript
 *               on the next look, it is declined the gentle way.
 *   NOT SAFE  → Esc (guarded the same way) and ONE hint to the ferret: a delete is told to use Ferretry's safe delete, a
 *               script to split into plain commands, a command nobody could read to send it again in plain commands.
 *
 * An INTERACTIVE ferret (any ferret not known to be `auto`) is a session the owner drives (`interactive-gate.ts`, item 7 of
 * the owner's list). It gets the YES and nothing else: only on a command judged SAFE, only while the ferret sits idle and the
 * screen is provably not held, with the gate asked again before the key. A prompt that is not judged safe (including one the
 * judge would decline, or cannot prove) is NEVER declined, never hinted: it is handed back untouched
 * ({@link CommandPromptResult.toTell}) to the one notice path that already existed for it. A held or typing screen is left
 * alone and not told: a person has it. This path raises nothing of its own.
 *
 * ═══ EPISODES ═══
 *
 * The id of an episode ignores Claude's countdown ("1:52", "in 90s"): one prompt is one episode however long it counts
 * down. It is kept only while UNRESOLVED (keys that did not take): a prompt that is gone after
 * our key is forgotten at once, so the next prompt of the same words in the same session is judged afresh — two unreadable
 * prompts in one session are both refused and both nudged. Prompts make NO owner cards; one whose key failed is handed
 * back to the notice path once ({@link CommandPromptResult.toTell}).
 *
 * ═══ PROOF LIMIT ═══
 *
 * A key press cannot prove the command. Yes approves what the prompt SHOWED when it was judged, not what then runs.
 *
 * CODEX is read the same way with one difference, on purpose: its shell prompt is read off the pane only (its rollout carries no
 * message id, so Conversation cannot prove a call), and a pane command is never approved. So a Codex shell prompt is only ever
 * DECLINED (Escape, then the hint): refuse is the default and no Yes is pressed on one until a trusted source exists.
 *
 * Every Yes and every refusal is journalled and handed to {@link CommandPromptPorts.acted} (Warden Activity). A later
 * decider (the decision API) plugs in through {@link CommandPromptPorts.later}, asked only where the rules have no opinion
 * (`other`), and it can only refuse. Pure but for its ports.
 */
import {
  type BashDialogReading,
  byRecordedHarness,
  type FormKey,
  hasHidden,
  isRecordedHarness,
  type RecordedFamily,
  withoutKnownTip,
} from '@ferretry/core-ferrets/contract';
import {
  type CommandJudgement,
  type CommandProvenance,
  answerOf,
  isPlainCommand,
  judgeCommand,
  type RefusalKind,
  refusalNudge,
  COMMAND_SHOWN_LIMIT,
} from './command-judge.ts';
import type { ClearFrame } from './dialog-clear.ts';
import type { WatchedDialog } from './dialog-watch.ts';
import { isDriven, type ScreenState, stateAllows } from './interactive-gate.ts';
import type { DeclineEnds } from './decline-ends.ts';
import type { MachineMembersStore } from './machine-notices.ts';
import { SerialQueue } from './serial-queue.ts';
import type { GuardedKey } from './guarded-key.ts';
import { fyRmPaths } from './fy-rm-command.ts';
import { hasMaskMarker } from './command-overrules.ts';
import { isRecordedBashPrompt } from './owner-prompt-frame.ts';
import { readClaudeBashFrame } from './claude-dialog.ts';
import { UNREAD_QUESTION_NOTE } from '../../contract/index.ts';

/** The ONE row's words for a question left standing because it is not on the short list (the existing `refuse_command` row, outcome `held`). */
const LEFT_FOR_YOU_NOTE = 'Left for you: not on the short list.';

/** The ONE row's words for a dangerous question left standing because the Warden's No has reached one of its two ends. */
const LEFT_AFTER_NOS_NOTE = 'Left for you: the Warden has said no to this ferret too often.';

/** The key the unresolved episodes are kept under in the Warden's state file. */
export const COMMAND_PROMPT_REF = 'warden:command-prompt';

/** The second member of an episode that is the owner's to answer: kept so a look never re-judges it or waits it out again. */
const OWNERS = 'owners';

/** The second member of an owner's-ferret prompt the owner was TOLD of (its state could not be read): kept told while it is held or typing, so the notice is not closed and raised again. */
const TOLD = 'told';

/** The second member of a question this reader could not read: kept so its Activity row is written once per question, not once per look. */
const UNREAD = 'unread';

/** How many times a key that did not land is tried for the SAME standing prompt before it is handed back as persistent. */
export const MAX_KEY_TRIES = 3;

/**
 * The memory of a prompt whose key did not land: [episode, 'failed', tries, looks a hold that lasts stopped it, looks it was ABSENT
 * from a readable inventory]. The last two are written only when above 0.
 */
const failedEntry = (episode: string, tries: number, held: number, absent = 0): readonly string[] => [
  episode,
  'failed',
  String(tries),
  ...(held > 0 || absent > 0 ? [String(held)] : []),
  ...(absent > 0 ? [String(absent)] : []),
];

/**
 * How many readable looks in a row must show NO prompt before a ferret's saved key attempts are forgotten. One look is not enough:
 * Ferrets answers a failed read of its stored state as "no prompt", which cannot be told apart from a prompt that is really gone.
 */
const ABSENT_LOOKS_TO_FORGET = 2;

/** How many looks a prompt of an autonomous ferret may be held by a hold that lasts before it is handed to the watch (which tells the lead). Nothing is pressed meanwhile. */
const HELD_HANDBACK = 3;

/** A ferret the owner drives gets ONE try: a key typed again into a person's session is never retried. */
const maxTries = (driven: boolean): number => (driven ? 1 : MAX_KEY_TRIES);

/** How long the pane gets to redraw after our key before it is read again. */
const SETTLE_MS = 300;

/** After a key the pane is read again every {@link SETTLE_MS} for up to this many reads (3 seconds) before the key counts as "sent, not seen yet". */
const SETTLE_STEPS = 10;

/**
 * The second member of a question whose key WAS written but whose screen had not moved on after 3 seconds ("sent, not seen yet").
 * EXACTLY ONCE BEATS BEING ON TIME: no second key is ever typed for this episode (a slow Claude would take both, and the second would
 * answer the NEXT question unread), also after a daemon restart. The looks that follow only watch: gone = the ordinary Activity row,
 * once; still standing after {@link SENT_LOOKS_BEFORE_HANDBACK} looks = left for the owner, the lead told once.
 * [episode, 'sent', 'yes'|'no', kind, by, looks watched, looks absent]
 */
const SENT = 'sent';
const SENT_LOOKS_BEFORE_HANDBACK = 2;
/** What a question seen gone only after its hand-back is told as: only what is known (a person may have answered in between). */
const LATE_NOTE = (answer: 'Yes' | 'No'): string =>
  `The Warden sent ${answer}; the question was still there and went away later. Who ended it is not known.`;
const KEY_SENT_NOTE = 'Left for you: the key was sent and the question is still on screen.';
const sentEntry = (
  episode: string,
  safe: boolean,
  kind: string,
  by: string | undefined,
  looks: number,
  absent = 0,
  /** The moment this question was first answered: the hint's key holds it, so the same words asked again later are a NEW hint. */
  seenAt = '',
): readonly string[] => [episode, SENT, safe ? 'yes' : 'no', kind, by ?? '', String(looks), String(absent), seenAt];
const byOf = (text: string | undefined): 'jev' | 'owner' | undefined =>
  text === 'jev' || text === 'owner' ? text : undefined;

/** What a recorded Bash prompt says, read for one decision (pane/record words: never logged, stored or told). */
export interface CommandPromptRead {
  readonly launch?: string;
  /** The id Ferrets recorded: it must be the dialog the look saw. */
  readonly id: string;
  /** Which harness drew the prompt; absent reads as Claude Code (the only one with a trusted source). */
  readonly harness?: RecordedFamily | undefined;
  /**
   * Where the command came from. Only `transcript` (the exact input of Claude's own tool call) can ever be approved; a
   * command read off the pane is `pane` and is refused, however plain it looks.
   */
  readonly provenance: CommandProvenance;
  readonly tool: string;
  /** The transcript tool call this prompt was read for (`transcript` provenance only): it must be the same call at the press. */
  readonly toolUseId?: string | undefined;
  /** The command as the ferret's record gives it; `undefined` when nothing could be read. */
  readonly command?: string | undefined;
  /** The description line Claude prints under the command, when it printed one. */
  readonly detail?: string | undefined;
  readonly question: string;
  /** The row Ferrets saw the cursor on, when it saw exactly one. */
  readonly selected?: number | undefined;
  /** What Ferrets made of option 1 ('allow' for a plain Yes). */
  readonly firstKind?: string | undefined;
}

/** A refusal: the only verdict a later decider may give. */
type RefusedJudgement = Extract<CommandJudgement, { readonly safe: false }>;

/** What a later decider is asked: the command only (the ferret's free task text is never sent out). */
export interface CommandPromptInput {
  readonly sessionId: string;
  readonly command: string;
}

export interface CommandPromptPorts {
  /** Fresh connectivity check at the act boundary; unknown preserves the existing behavior. */
  offlineNow?(): Promise<boolean>;
  /** WHY a command question was left unpressed this look (journal only; said once per change, never one per look). */
  left?(sessionId: string, why: string): void;
  /** The shared connectivity verdict read synchronously, at its true age: no probe, no I/O inside the key's confirmation budget. Unknown is false. */
  offlineKnown?(): boolean;
  readonly overrule?: {
    matching(sessionId: string, read: CommandPromptRead): Promise<string | undefined>;
    take(id: string, sessionId: string, read: CommandPromptRead): Promise<boolean>;
    remember(sessionId: string, read: CommandPromptRead, masked: boolean, generation: number): Promise<void>;
    /** The ferret's launch count: read WITH the prompt's first observation and carried to {@link remember}. */
    generation(sessionId: string): number;
    /** The Yes of a spent allowance was typed. */
    pressed(id: string): Promise<void>;
    /** Only an outage refusal before any key may return the exact unexpired allowance. */
    restore?(id: string): Promise<void>;
  };
  /** The recorded prompt of a ferret, or `undefined` when it cannot be read. */
  read(sessionId: string): Promise<CommandPromptRead | undefined>;
  /**
   * The decision API, asked only when the rules have no opinion. It may only REFUSE (`undefined`: no opinion, the rules' refusal
   * stands); a `safe` answer is never read as a Yes. A refusal says who made it (`by`), which Activity then shows.
   */
  later?(input: CommandPromptInput): Promise<(RefusedJudgement & { readonly by?: 'jev' }) | undefined>;
  frame(sessionId: string): Promise<ClearFrame | undefined>;
  /**
   * Presses one key only if `stillOn` accepts the pane read immediately before it. `false` ONLY when nothing was typed for certain (a
   * guard, a hold, a closed refusal); `true` when the key was typed OR MAY HAVE BEEN (a rejected write, an unconfirmed one): it is never sent again.
   */
  key(sessionId: string, key: FormKey, stillOn: (frame: ClearFrame) => boolean, only?: GuardedKey): Promise<boolean>;
  /**
   * Says a message to the ferret as its next turn, through the verified send. Never awaited, never fails the look. `key` names ONE hint
   * (the question's episode): the same key is the same message however often it is asked, so a hint is never said twice.
   */
  nudge(sessionId: string, text: string, key?: string): void;
  /** A managed work folder's named trash hint, once for these exact command bytes; all other cases keep today's hint. */
  deleteHint?(sessionId: string, command: string | undefined): Promise<string | undefined>;
  sleep(ms: number): Promise<void>;
  /** What can be proved of an interactive ferret's screen (`interactive-gate.ts`). Absent: nothing can, so it is never pressed. */
  screenState?(sessionId: string): Promise<ScreenState>;
  nowMs(): number;
  /**
   * Whether Claude's own permission hook allowed THIS command of THIS ferret a moment ago (`permission-hook.ts`): the question then goes away
   * by itself, and the screen way presses and says nothing for it (one Yes, never two). Optional: no hook, no memory.
   */
  hookAllowed?(sessionId: string, command: string | undefined): boolean;
  /**
   * Whether the ferret is still alive (`false`: stopped or ended, `undefined`: not known). A question seen gone from a ferret that is no
   * longer alive went WITH the ferret: nobody knows whether our key arrived, so it is told only as far as it is known, never as declined.
   */
  alive?(sessionId: string): Promise<boolean | undefined>;
  /**
   * The two ends of the Warden's No (3 in a row, 10 in 60 minutes), kept across restarts. Absent: no end, as before the ends existed.
   * What is counted: a No sent by the command step, a Yes sent by it, and a person's answer to a question it left standing.
   */
  readonly ends?: DeclineEnds;
  /** `[episode, state, ...]` per ferret whose prompt is still unresolved. */
  readonly memory: MachineMembersStore;
  /**
   * A keyed one-way digest of a text: the same text always gives the same answer on this machine, and nothing else can
   * compute or reverse it (an HMAC under a random secret that never leaves the Warden's own state). Episodes are kept under it,
   * so what is stored never holds, or lets anyone check a guess of, a command.
   */
  fingerprint(text: string): Promise<string>;
  /** Warden Activity: one line per Yes and per refusal. */
  acted(
    sessionId: string,
    action: 'approve_command' | 'refuse_command',
    outcome: 'done' | 'held' | 'failed',
    detail: string,
    /** Who decided: absent is the fixed rules (`auto`). */
    by?: 'jev' | 'owner',
  ): void;
  record(type: string, data: Readonly<Record<string, string>>): void;
}

export interface CommandPromptResult {
  /** The dialogs that stay the notice's: not a command prompt, an interactive one Warden may not answer, or keys that failed. */
  readonly toTell: readonly WatchedDialog[];
  /** How many keys were pressed this look. */
  readonly pressed: number;
}

/** A countdown: `1:52`, `0:09:10`, `in 90s`, `2 minutes`. The only words of a prompt that change while it stands. */
const COUNTDOWN = /\b\d{1,2}:\d{2}(?::\d{2})?\b|\b\d+\s*(?:hours?|hrs?|minutes?|mins?|seconds?|secs?|h|m|s)\b/giu;

/** The text with every countdown folded to one mark, so a ticking prompt reads the same on every look. */
export const withoutCountdown = (text: string): string => text.replaceAll(COUNTDOWN, '#');

/**
 * One prompt = one episode: the command and the question, countdown folded away, under the machine's keyed digest
 * ({@link CommandPromptPorts.fingerprint}), so the kept value is never a bare hash of the command. Never the recorded id (it ticks).
 */
export const episodeOf = async (
  read: CommandPromptRead,
  fingerprint: CommandPromptPorts['fingerprint'],
): Promise<string> =>
  await fingerprint(`${read.tool}\u0000${read.command ?? ''}\u0000${withoutCountdown(read.question)}`);

/** The tool a harness family's shell prompt is recorded under, or `undefined` for a harness this answers nothing for. */
const shellToolOf = (family: string | undefined): string | undefined =>
  family !== undefined && isRecordedHarness(family)
    ? byRecordedHarness(family, { claude: () => 'Bash', codex: () => 'Shell' })
    : undefined;

/** The prompt's own harness (Claude when the record says none): each reads its own frame and has its own source. */
const harnessOf = (read: CommandPromptRead): RecordedFamily => read.harness ?? 'claude';

/** Whether a command read off the pane may be waited on for its transcript: only Claude's transcript can prove a call. */
export const hasTranscriptSource = (read: CommandPromptRead): boolean =>
  byRecordedHarness(harnessOf(read), { claude: () => true, codex: () => false });

/** The full-width rule Claude draws above a dialog, and how far above its question a dialog's header may sit. */
const RULE = /^[─━]{20,}$/u;
const TITLE = /^bash command$/iu;
const HEADER_REACH_LINES = 60;

const lines = (frame: string): readonly string[] =>
  frame
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map(line => line.replace(/^\s*[│|]\s?/u, '').trim())
    .filter(line => line !== '');

const APPROVAL_NOTICE = 'This command requires approval';
const FENCE = /^[╌┄-]{20,}$/u;

/**
 * The command lines of a Bash dialog, from its non-empty lines between the title and the question. Chrome is accepted by
 * POSITION only: one known Tip (see {@link withoutKnownTip}: it may be broken over several lines, and then only if the lines walk exactly to its end) from the first line (above the command) and, below it, one exact approval notice and one dash
 * fence at the very end. Anything else, wherever it sits and whatever it starts with (`Tip:;rm -rf src`), is a line of the
 * command, so a hidden second line can never be mistaken for chrome.
 */
export function commandLines(between: readonly string[]): readonly string[] {
  const body = [...withoutKnownTip(between)];
  let notice = false;
  let fence = false;
  for (;;) {
    const last = body.at(-1) ?? '';
    if (!notice && last === APPROVAL_NOTICE) notice = true;
    else if (!fence && FENCE.test(last)) fence = true;
    else break;
    body.pop();
  }
  return body;
}

/** Whitespace folded to single spaces: two commands that differ only in a space are different commands. */
/**
 * A Bash dialog's header, read for a Yes: above the question, within reach, exactly ONE rule line and exactly ONE `bash command`
 * title, the rule first. A command can print its own rule and title (`rm x` / rule / `Bash command` / `ls`) to fake the header
 * of a dialog that is only its last line; two of either means the dialog cannot be told from its command, so nothing is pressed.
 */
function hasOneHeader(shown: readonly string[], questionAt: number): boolean {
  const above = shown.slice(Math.max(0, questionAt - HEADER_REACH_LINES), questionAt);
  const rules = above.flatMap((line, index) => (RULE.test(line) ? [index] : []));
  const titles = above.flatMap((line, index) => (TITLE.test(line) ? [index] : []));
  return rules.length === 1 && titles.length === 1 && (rules[0] as number) < (titles[0] as number);
}

const collapse = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();
/** Whitespace removed: only for a prompt that is being DECLINED, whose lines may have wrapped mid-word. */
const squash = (text: string): string => text.replaceAll(/\s+/gu, '');

const CURSOR_ROW = /^[❯›>»▌]\s*\d+[.)]\s/u;
const YES_ROW = /^[❯›>»▌]\s*1[.)]\s+Yes$/u;

/** The record's question as a frame row begins it: countdown folded away, cut at the first `#` or `(`, lower case. */
const askedOf = (read: CommandPromptRead): string =>
  withoutCountdown(read.question).split(/[#(]/u)[0]?.trim().toLowerCase() ?? '';

/** Where the dialog's title and question sit among the frame's lines, or `undefined` when this is not that dialog. */
function locate(frame: ClearFrame, read: CommandPromptRead) {
  if (frame.blocking !== 'permission') return undefined;
  const shown = lines(frame.visible);
  const asked = askedOf(read);
  const questionAt = shown.findLastIndex(
    line => asked !== '' && withoutCountdown(line).toLowerCase().startsWith(asked),
  );
  const titleAt = shown.findLastIndex((line, index) => index < questionAt && /^bash command$/iu.test(line));
  return questionAt < 0 || titleAt < 0 ? undefined : { shown, questionAt, titleAt };
}

/**
 * Whether the frame is the permission prompt the command was read for: its question is on it, and what sits between the
 * dialog's title and that question IS the command (and its description), the whole of it, compared with whitespace
 * collapsed (never deleted). A prompt for `ls; rm -rf /` is not the prompt for `ls`, though it contains it. A prompt whose
 * command was unreadable is judged on its title and question alone: it is only ever declined, and a decline needs no
 * command. A prompt with a second line (`detail`) is only ever declined too, so its lines may have wrapped mid-word and are
 * compared without whitespace.
 *
 * When `approve` is set (a Yes is about to be pressed) the body must be exactly ONE line after the chrome (by position, see {@link commandLines}) is dropped: the
 * record is a cached observation that can lag the pane, and a stale record `cat git push origin main` would otherwise equal
 * a newly shown two-line prompt `cat` / `git push origin main` once the lines are joined. A Yes is never pressed on that.
 */
export function showsPrompt(frame: ClearFrame, read: CommandPromptRead, approve = false): boolean {
  return byRecordedHarness(harnessOf(read), {
    claude: () => showsClaudePrompt(frame, read, approve),
    codex: () => !approve && showsCodexPrompt(frame, read),
  });
}

/**
 * The card's reading of a 2.1.353 frame (a fence between the title and the question), or `undefined` for any other frame, which
 * the older reader below still reads exactly as before.
 */
function claudeFenced(frame: ClearFrame, read: CommandPromptRead) {
  if (frame.blocking !== 'permission') return undefined;
  const seen = readClaudeBashFrame(frame.visible, askedOf(read), withoutCountdown);
  return seen.kind === 'fenced' ? seen.reading : undefined;
}

/**
 * {@link showsPrompt} for a 2.1.353 frame. Only a SURE reading shows anything: otherwise the frame is not known, and nothing is
 * decided on it. The compare is the COMMAND alone, never the description or the reason. A decline reads whitespace folded; a Yes
 * (`approve`) is bound to ONE command line, byte for byte the record's.
 */
function showsFencedPrompt(reading: BashDialogReading, read: CommandPromptRead, approve: boolean): boolean {
  if (!reading.sure) return false;
  if (read.command === undefined) return true;
  // ONE line (a command broken over two rows by a narrow pane is two lines here), byte for byte the record's.
  // A character nobody sees (the card's own `hasHidden`: zero width, bidi, braille blank ...) in the frame or in the record: whatever
  // the rules say, no Yes: it may run something other than what a person would read.
  if (approve)
    return (
      !reading.command.includes('\n') &&
      reading.command === read.command &&
      !hasHidden(reading.command) &&
      !hasHidden(read.command)
    );
  return collapse(reading.command) === collapse(read.command);
}

/** {@link showsPrompt} for a Claude Bash dialog. */
function showsClaudePrompt(frame: ClearFrame, read: CommandPromptRead, approve: boolean): boolean {
  const fenced = claudeFenced(frame, read);
  if (fenced !== undefined) return showsFencedPrompt(fenced, read, approve);
  const at = locate(frame, read);
  if (at === undefined) return false;
  if (approve && !hasOneHeader(at.shown, at.questionAt)) return false;
  if (read.command === undefined) return true;
  const body = commandLines(at.shown.slice(at.titleAt + 1, at.questionAt));
  if (approve && body.length !== 1) return false;
  if (read.detail !== undefined) return squash(body.join('')) === squash(`${read.command}${read.detail}`);
  // A Yes is bound to the EXACT command: byte for byte, no whitespace folded inside its arguments (`ls  a` is not `ls a`).
  // Only a decline, which needs no more than "that prompt is up", reads the line with its whitespace folded.
  if (approve) return body[0] === read.command;
  return collapse(body.join(' ')) === collapse(read.command);
}

const CODEX_QUESTION = 'would you like to run the following command?';
const CODEX_ROW = /^[›>]?\s*\d+[.)]\s/u;

/**
 * Whether the frame is the Codex shell prompt the command was read for: its question is on it, and the `$ ` line under it is
 * the command (whitespace collapsed, never deleted); a `Reason:` line is the description. Codex is only ever DECLINED, so
 * this proves no more than "that prompt is up" (a decline needs no command); it is never asked for a Yes.
 */
function showsCodexPrompt(frame: ClearFrame, read: CommandPromptRead): boolean {
  if (frame.blocking !== 'permission') return false;
  const shown = lines(frame.visible);
  const questionAt = shown.findLastIndex(line => line.toLowerCase() === CODEX_QUESTION);
  if (questionAt < 0) return false;
  const rows = shown.slice(questionAt + 1);
  const body = rows.slice(
    0,
    Math.max(
      0,
      rows.findIndex(line => CODEX_ROW.test(line)),
    ),
  );
  if (read.command === undefined) return true;
  const typed = body.find(line => line.startsWith('$ '));
  if (typed === undefined || collapse(typed.slice(2)) !== collapse(read.command)) return false;
  return read.detail === undefined || body.some(line => squash(line) === squash(`Reason:${read.detail}`));
}

/**
 * Whether Enter alone would pick a plain "Yes": among the option rows AFTER the question line there is exactly one cursor
 * row, it is the row right under the question, and it is exactly `1. Yes` (not "Yes, and don't ask again"). Text above the
 * question, a description or scrollback drawn like a cursor row counts for nothing.
 */
export function yesIsSelected(frame: ClearFrame, read: CommandPromptRead): boolean {
  if (!hasTranscriptSource(read)) return false;
  const at = locate(frame, read);
  if (at === undefined) return false;
  const below = at.shown.slice(at.questionAt + 1);
  const cursors = below.filter(line => CURSOR_ROW.test(line));
  return cursors.length === 1 && cursors[0] === below[0] && YES_ROW.test(cursors[0] as string);
}

/** The same prompt read again: same source, same tool call. A judge on the transcript never presses on a pane record, or on another call. */
const sameSource = (fresh: CommandPromptRead, read: CommandPromptRead): boolean =>
  fresh.provenance === read.provenance && fresh.toolUseId === read.toolUseId && fresh.launch === read.launch;

/**
 * The prompt is exactly one recorded Claude Bash layout for the command the record names (see {@link isRecordedBashPrompt}), on a
 * transcript record that says Yes: the only prompt a refusal is offered on, and an owner Yes is pressed on.
 */
function ownerShape(frame: ClearFrame, read: CommandPromptRead): boolean {
  const at = locate(frame, read);
  return (
    at !== undefined &&
    hasOneHeader(at.shown, at.questionAt) &&
    read.launch !== undefined &&
    read.provenance === 'transcript' &&
    read.command !== undefined &&
    read.command.length < COMMAND_SHOWN_LIMIT &&
    isPlainCommand(read.command) &&
    recordSaysYes(read) &&
    frame.blocking === 'permission' &&
    isRecordedBashPrompt(frame.visible, read.command, read.detail) &&
    withoutCountdown(read.question).startsWith('Do you want to proceed')
  );
}

/**
 * The line the rules are told sits under the command. On a SURE 2.1.353 frame the fences prove it is the agent's description, which
 * never counts for a decision, so the rules are told none; on every other frame it is the record's, as before.
 */
const judgedDetail = (frame: ClearFrame, read: CommandPromptRead): string | undefined =>
  claudeFenced(frame, read)?.sure === true ? undefined : read.detail;

/**
 * Whether Warden has to say it could not read the question: a Claude Bash question that no reader of this file knows whole, or a
 * 2.1.353 frame that does not show the command of the record (an invisible character is drawn as its letters, a stale frame).
 * Called only where the prompt was not shown, so a fenced frame that reaches here is one that was not matched.
 */
const cannotRead = (frame: ClearFrame, read: CommandPromptRead): boolean => {
  if (frame.blocking !== 'permission' || harnessOf(read) !== 'claude') return false;
  const seen = readClaudeBashFrame(frame.visible, askedOf(read), withoutCountdown);
  return seen.kind === 'none' || seen.kind === 'fenced';
};

/** Whether a mask marker is in the text or on the pane: whatever was hidden may be in what a person would be allowing. */
const marked = (frame: ClearFrame, read: CommandPromptRead): boolean =>
  hasMaskMarker(read.command ?? '') || hasMaskMarker(frame.visible);

/** An owner Yes presses only on that prompt, with nothing masked in it. */
const ownerCommandPrompt = (frame: ClearFrame, read: CommandPromptRead): boolean =>
  ownerShape(frame, read) && !marked(frame, read);

type PromptJudgement = CommandJudgement & { readonly by?: 'jev' | 'owner'; readonly overrule?: string };

/** Ferrets' own record must agree: the cursor on row 1 and row 1 a plain allow. Silence is a no. */
const recordSaysYes = (read: CommandPromptRead): boolean => read.selected === 1 && read.firstKind === 'allow';

/** `held`: a person may have the pane (or whether one does could not be read): nothing is pressed, whatever the ferret's mode. */
/** `unproven`: the very prompt is up, but a Yes cannot be proved safe on this frame (the approve checks fail): it is declined. */
/** `late`: the key was WRITTEN but the screen had not moved on (or could not be read) within 3 seconds: sent, not seen yet. Never a second key. */
/** `failed`: the key was NOT written (the write failed); only that may be tried again. */
type Pressed = 'sent' | 'failed' | 'stale' | 'unproven' | 'held' | 'late';

export class WardenCommandPrompts {
  private readonly queue = new SerialQueue();
  /**
   * The question each ferret was last said to be unreadable (ONE Activity row per question, however many looks it stands for or
   * however its drawing flickers). Forgotten after two looks in a row with no prompt, as the failed-key counts are.
   */
  private readonly said = new Map<string, { readonly episode: string; absent: number }>();
  /**
   * The question each ferret was unreadable for on its LAST look only. The pane and the record are read a moment apart, so one look
   * that disagrees may be a race (the next question drawn before the record has it, or the other way round): the row is written on
   * the SECOND look in a row for the same question, never on the first.
   */
  private readonly firstUnread = new Map<string, string>();
  /** The last reason a question was left unpressed, per ferret: one journal line per change, never one per look. */
  private readonly lastLeft = new Map<string, string>();

  /** Says WHY a command question was not pressed this look (journal only, no behaviour), then hands back the answer unchanged. */
  private left<T>(sessionId: string, why: string, answer: T): T {
    if (this.lastLeft.get(sessionId) !== why) {
      this.lastLeft.set(sessionId, why);
      this.ports.left?.(sessionId, why);
    }
    return answer;
  }

  constructor(private readonly ports: CommandPromptPorts) {}

  /** Answer every Claude Bash prompt the rules judge; hand back what is still the notice's. */
  handle(dialogs: readonly WatchedDialog[], unreadable: readonly string[] = []): Promise<CommandPromptResult> {
    return this.queue.run(async () => {
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return { toTell: dialogs, pressed: 0 };
      const memory = await this.ports.memory.read();
      const next: Record<string, readonly string[]> = {};
      const completed: Record<string, readonly string[]> = { ...memory };
      const saveCompleted = async (): Promise<void> => {
        if (JSON.stringify(completed) !== JSON.stringify(memory)) await this.ports.memory.write(completed);
      };
      const toTell: WatchedDialog[] = [];
      const requests = new Map<string, string>();
      let pressed = 0;
      for (const watched of dialogs) {
        if ((await this.ports.offlineNow?.().catch(() => false)) === true) {
          await saveCompleted();
          return { toTell: dialogs, pressed };
        }
        const outcome = await this.one(watched, memory[watched.sessionId], next, requests);
        // A prompt handed back carries the transcript's own call id where there is one: that, not the pane's digest, is its identity.
        if (outcome.pressed > 0 || outcome.attempted === true) {
          const entry = next[watched.sessionId];
          if (entry === undefined) delete completed[watched.sessionId];
          else completed[watched.sessionId] = entry;
        }
        const requestId = requests.get(watched.sessionId);
        if (outcome.tell) toTell.push(requestId === undefined ? watched : { ...watched, requestId });
        pressed += outcome.pressed;
      }
      // A ferret that showed no prompt this look keeps its saved key attempts: a prompt list that could not be read is not "no prompt",
      // and even a readable "none" is believed only on the second look in a row (a failed stored-state read reads as none too).
      const seen = new Set(dialogs.map(watched => watched.sessionId));
      for (const sessionId of [...this.firstUnread.keys()])
        if (!seen.has(sessionId)) this.firstUnread.delete(sessionId);
      for (const [sessionId, said] of [...this.said]) {
        if (seen.has(sessionId)) said.absent = 0;
        else if (said.absent + 1 >= ABSENT_LOOKS_TO_FORGET) this.said.delete(sessionId);
        else said.absent += 1;
      }
      // A question our key was sent for that is gone now (or replaced by another) was answered: the ordinary row, once. Absent for only a
      // look or two it may be a flicker: kept, and watched, never re-judged.
      for (const [sessionId, entry] of Object.entries(memory)) {
        if (entry[1] !== SENT || entry[0] === undefined || next[sessionId]?.[0] === entry[0]) continue;
        if (unreadable.includes(sessionId)) {
          next[sessionId] = entry;
          continue;
        }
        const absent = Number(entry[6] ?? '0') + 1;
        // Gone: no question of this ferret stands at all (a NEW question is never typed into, so a hint owed is dropped then).
        const gone = !seen.has(sessionId) && next[sessionId] === undefined;
        if (gone && absent < ABSENT_LOOKS_TO_FORGET)
          next[sessionId] = sentEntry(
            entry[0],
            entry[2] === 'yes',
            entry[3] ?? 'other',
            byOf(entry[4]),
            Number(entry[5] ?? '0'),
            absent,
            entry[7],
          );
        else {
          // A question gone because the FERRET is gone (a person stopped it, it ended): the key may never have arrived.
          const ferretGone = gone && (await this.ports.alive?.(sessionId).catch(() => undefined)) === false;
          this.rowFor(sessionId, entry[2] === 'yes', entry[3] ?? 'other', byOf(entry[4]), ferretGone);
          // The hint a LATE No owed (the receipt says `no`): now, and only now that nothing stands (and nobody is there to hear it).
          if (
            gone &&
            !ferretGone &&
            entry[2] === 'no' &&
            !((await this.ports.offlineNow?.().catch(() => false)) === true)
          )
            this.ports.nudge(
              sessionId,
              refusalNudge((entry[3] ?? 'other') as RefusalKind),
              `hint-${entry[0]}-${entry[7] ?? ''}`,
            );
        }
      }
      // A question left standing that is gone now was answered by a person (or the ferret ended): the Warden's No count starts from 0.
      for (const [sessionId, entry] of Object.entries(memory)) {
        if (entry[1] !== OWNERS || unreadable.includes(sessionId) || next[sessionId]?.[0] === entry[0]) continue;
        // A handed-back question of OUR key (Yes or No): its row is told now, late; it is not a person's answer, so the No count stays.
        if (entry[2] === 'yes' || entry[2] === 'no')
          this.rowFor(sessionId, entry[2] === 'yes', entry[3] ?? 'other', byOf(entry[4]), true);
        else await this.ports.ends?.answered(sessionId);
      }
      for (const [sessionId, entry] of Object.entries(memory)) {
        if (seen.has(sessionId) || entry[1] !== 'failed' || entry[0] === undefined) continue;
        if (unreadable.includes(sessionId)) next[sessionId] = entry;
        else {
          const absent = Number(entry[4] ?? '0') + 1;
          if (absent < ABSENT_LOOKS_TO_FORGET)
            next[sessionId] = failedEntry(entry[0], Number(entry[2] ?? '1'), Number(entry[3] ?? '0'), absent);
        }
      }
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) {
        await saveCompleted();
        return { toTell: dialogs, pressed };
      }
      if (JSON.stringify(next) !== JSON.stringify(memory)) await this.ports.memory.write(next);
      return { toTell, pressed };
    });
  }

  private async one(
    watched: WatchedDialog,
    kept: readonly string[] | undefined,
    next: Record<string, readonly string[]>,
    requests: Map<string, string>,
  ): Promise<{ readonly tell: boolean; readonly pressed: number; readonly attempted?: true }> {
    const { sessionId } = watched;
    const mine = { tell: false, pressed: 0 };
    if (shellToolOf(watched.harness) === undefined || watched.dialog.kind !== 'permission')
      return this.left(sessionId, 'not-a-shell-question', { ...mine, tell: true });
    // A saved attempt count survives any look that cannot judge the prompt (an unreadable record or pane, a mismatched frame).
    const keepAttempts = (): void => {
      if (kept?.[1] === 'failed')
        next[sessionId] = failedEntry(kept[0] ?? '', Number(kept[2] ?? '1'), Number(kept[3] ?? '0'));
    };
    // The owner's terminal (or one not known to be autonomous): a Yes on a safe command while idle, nothing else.
    const driven = isDriven(watched.mode);
    const generation = this.ports.overrule?.generation(sessionId) ?? 0;
    const read = await this.ports.read(sessionId);
    // Not a shell prompt of this harness, or the record is of another prompt than the look saw: the notice's, or the next look's.
    if (read === undefined || read.tool !== shellToolOf(watched.harness)) {
      keepAttempts();
      return this.left(sessionId, read === undefined ? 'no-record-read' : 'record-of-another-tool', {
        ...mine,
        tell: true,
      });
    }
    if (read.id !== watched.dialog.id) {
      keepAttempts();
      return this.left(sessionId, 'record-of-another-question', mine);
    }
    if (read.toolUseId !== undefined) requests.set(sessionId, read.toolUseId);
    const episode = await episodeOf(read, this.ports.fingerprint);
    // Claude's own hook allowed this very call a moment ago: it runs by itself, so no key and no row (the hook wrote its own).
    if (this.ports.hookAllowed?.(sessionId, read.command) === true) return this.left(sessionId, 'allowed-by-hook', mine);
    // Our key for this very question is already out: only watch it, never a second key.
    if (kept?.[0] === episode && kept[1] === SENT) return this.sentStill(sessionId, episode, kept, next);
    const toldBefore = kept?.[0] === episode && kept[1] === TOLD;
    const frame = await this.ports.frame(sessionId);
    // An unreadable pane is told to the watch for an autonomous ferret (which counts how long a prompt has stood and tells the
    // lead): never parked on in silence. A ferret the owner drives is not read at all, as before.
    if (frame === undefined) {
      keepAttempts();
      return this.left(sessionId, 'pane-unreadable', driven ? mine : { ...mine, tell: true });
    }
    // A Bash record the frame does not show (a title or rule in the command, a changed pane) is never parked on in silence:
    // the notice path says so, as it does for any prompt Warden leaves alone.
    const tries = kept?.[0] === episode && kept[1] === 'failed' ? Number(kept[2] ?? '1') : 0;
    // How many looks in a row a hold that lasts has stopped the key (autonomous ferrets only).
    const heldLooks = kept?.[0] === episode && kept[1] === 'failed' ? Number(kept[3] ?? '0') : 0;
    if (!showsPrompt(frame, read)) {
      // A Claude question in a layout this reader does not know, or a 2.1.353 frame that is not exactly the known shape: nothing is
      // pressed, ONE row says so per question, and the notice path shows the ferret as waiting (as for any prompt Warden leaves alone).
      if (cannotRead(frame, read)) {
        const told = (kept?.[0] === episode && kept[1] === UNREAD) || this.said.get(sessionId)?.episode === episode;
        if (!told && this.firstUnread.get(sessionId) !== episode) {
          // The first look that cannot read it: maybe a race. Nothing is written yet.
          this.firstUnread.set(sessionId, episode);
          keepAttempts();
          return this.left(sessionId, 'frame-not-known-first-look', { ...mine, tell: true });
        }
        this.firstUnread.delete(sessionId);
        if (!told) this.ports.acted(sessionId, 'refuse_command', 'held', UNREAD_QUESTION_NOTE);
        this.said.set(sessionId, { episode, absent: 0 });
        next[sessionId] = [episode, UNREAD];
      } else {
        this.firstUnread.delete(sessionId);
        keepAttempts();
      }
      return this.left(sessionId, cannotRead(frame, read) ? 'frame-not-known' : 'frame-does-not-show-the-command', {
        ...mine,
        tell: true,
      });
    }
    this.firstUnread.delete(sessionId);
    const owner =
      read.launch !== undefined && read.provenance === 'transcript' && read.command !== undefined
        ? await this.ports.overrule?.matching(sessionId, read).catch(() => undefined)
        : undefined;
    if (owner !== undefined && !ownerCommandPrompt(frame, read)) return mine;
    if (
      owner === undefined &&
      kept !== undefined &&
      kept[0] === episode &&
      ((kept[1] === 'failed' && tries >= maxTries(driven)) || kept[1] === OWNERS)
    ) {
      // Our key did not land MAX_KEY_TRIES times and the prompt is still up, or it is the owner's to answer: handed back (the watch
      // tells the lead once for an autonomous ferret), pressed no more. Kept, so the next look reads the same episode.
      next[sessionId] = kept[1] === 'failed' ? failedEntry(episode, tries, heldLooks) : kept;
      return { ...mine, tell: true };
    }
    // A pane command the rules WOULD approve from the transcript: Claude draws the prompt a moment before its transcript holds the
    // call, so ONE look is waited out (nothing pressed, nothing said). The next look, still no transcript, declines it.
    if (
      read.provenance === 'pane' &&
      hasTranscriptSource(read) &&
      kept?.[0] !== episode &&
      judgeCommand(read.command, judgedDetail(frame, read), 'transcript').safe
    ) {
      next[sessionId] = [episode, 'waiting'];
      return this.left(sessionId, 'command-from-pane-waiting-for-transcript', mine);
    }
    if (driven) {
      // Held or typing: a person has the screen, nothing pressed, nothing said. Unknown: told, never pressed.
      const verdict = stateAllows(await this.screenStateOf(sessionId));
      if (verdict === 'tell') {
        next[sessionId] = [episode, TOLD];
        return this.left(sessionId, 'screen-unknown', { ...mine, tell: true });
      }
      if (verdict === 'wait')
        return this.left(
          sessionId,
          'screen-held-or-typing',
          toldBefore ? this.stillTold(sessionId, episode, next) : mine,
        );
    }
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return mine;
    const judged: PromptJudgement =
      owner === undefined
        ? await this.judge(sessionId, read, judgedDetail(frame, read))
        : { safe: true, by: 'owner', overrule: owner };
    // The owner's prompt that is not judged safe is theirs: never an Esc, never a hint. The fy rm Yes is for autonomous ferrets only.
    if (
      driven &&
      (!judged.safe || (owner === undefined && read.command !== undefined && fyRmPaths(read.command) !== undefined))
    )
      return this.theOwners(sessionId, episode, next);
    // THE THREE ANSWERS for a ferret that works alone: Yes only on the short list, No (Esc and the hint) only on a command that is
    // dangerous by its program, and everything else stands: no key, nothing typed to the ferret, ONE row, and the question stays the
    // notice's (the lead is told after three looks and Kirin sees it), as a question of the owner's does.
    const answerKind =
      !driven && owner === undefined && !judged.safe
        ? answerOf(read.command, judgedDetail(frame, read), read.provenance)
        : undefined;
    if (answerKind === 'stand') {
      this.ports.acted(sessionId, 'refuse_command', 'held', LEFT_FOR_YOU_NOTE, judged.by === 'jev' ? 'jev' : undefined);
      return this.theOwners(sessionId, episode, next);
    }
    // THE TWO ENDS OF THE NO, asked ONCE when a dangerous question is first judged (a later look of the same question is the kept
    // episode's, so a question left standing stays standing after the 15 minutes pass, and across a restart: the episode is in the memory).
    if (
      answerKind === 'no' &&
      kept?.[0] !== episode &&
      (await this.ports.ends?.ended(sessionId, read.launch ?? 'unknown', this.ports.nowMs())) === true
    ) {
      this.ports.acted(
        sessionId,
        'refuse_command',
        'held',
        LEFT_AFTER_NOS_NOTE,
        judged.by === 'jev' ? 'jev' : undefined,
      );
      return this.theOwners(sessionId, episode, next);
    }
    // Offered only for a refusal the replay can actually press: the very frame shown now is one of the recorded layouts.
    const offerable = ownerShape(frame, read);
    const hidden = marked(frame, read);
    const answered = await this.answer(
      watched,
      read,
      judged,
      episode,
      next,
      driven,
      tries,
      heldLooks,
      offerable,
      hidden,
      generation,
    );
    // A person took the screen between the look and the key: what was told stays told.
    return driven && toldBefore && !answered.tell && answered.pressed === 0
      ? this.stillTold(sessionId, episode, next)
      : answered;
  }

  /** The ordinary Activity row and journal line of a question that was answered (written once, when the screen has moved on). */
  /** `hinted`: whether the hint was handed to the send: the row says "told the ferret" only then. */
  private rowFor(
    sessionId: string,
    safe: boolean,
    kind: string,
    by: 'jev' | 'owner' | undefined,
    late = false,
    hinted = true,
  ): void {
    // A key we sent whose question was seen gone only AFTER it had been handed back: the log says only what is KNOWN. A person may have
    // answered in between (even the other way), so it never says the Warden declined or approved it. No hint follows.
    this.ports.acted(
      sessionId,
      safe ? 'approve_command' : 'refuse_command',
      'done',
      safe
        ? by === 'owner'
          ? 'Pressed Yes once on the exact command the owner allowed.'
          : late
            ? LATE_NOTE('Yes')
            : 'Pressed Yes on a command prompt: a command allowed by the local rules.'
        : late
          ? LATE_NOTE('No')
          : hinted
            ? `Declined a command prompt (${kind}) and told the ferret how to send it again.`
            : `Declined a command prompt (${kind}). The ferret was not told: it is not running, or the computer is offline.`,
      by,
    );
    this.ports.record(
      late
        ? 'fleet.warden_command_key_sent_late'
        : safe
          ? 'fleet.warden_command_approved'
          : 'fleet.warden_command_refused',
      { sessionId, kind },
    );
  }

  /** A question our ONE key was sent for and that is still up: only watched, never a second key; handed back after a few looks. */
  private sentStill(
    sessionId: string,
    episode: string,
    kept: readonly string[],
    next: Record<string, readonly string[]>,
  ): { readonly tell: boolean; readonly pressed: number } {
    const looks = Number(kept[5] ?? '0') + 1;
    if (looks >= SENT_LOOKS_BEFORE_HANDBACK) {
      this.ports.acted(sessionId, 'refuse_command', 'held', KEY_SENT_NOTE, byOf(kept[4]));
      // The answer we sent stays in the entry, so a question later seen gone is told as OUR key's, not as a person's.
      next[sessionId] = [episode, OWNERS, kept[2] ?? '-', kept[3] ?? 'other', kept[4] ?? '-'];
      return { tell: true, pressed: 0 };
    }
    next[sessionId] = sentEntry(episode, kept[2] === 'yes', kept[3] ?? 'other', byOf(kept[4]), looks, 0, kept[7]);
    return { tell: false, pressed: 0 };
  }

  /** A screen the owner was told of, now held or typing: stays told for its episode. */
  private stillTold(
    sessionId: string,
    episode: string,
    next: Record<string, readonly string[]>,
  ): { readonly tell: boolean; readonly pressed: number } {
    next[sessionId] = [episode, TOLD];
    return { tell: true, pressed: 0 };
  }

  /** A prompt of the owner's ferret that Warden may not answer: kept as the owner's for its episode, and told (once, by the notice path). */
  private theOwners(
    sessionId: string,
    episode: string,
    next: Record<string, readonly string[]>,
  ): { readonly tell: boolean; readonly pressed: number } {
    next[sessionId] = [episode, OWNERS];
    return { tell: true, pressed: 0 };
  }

  /** A ferret whose state cannot be read is unknown. */
  private async screenStateOf(sessionId: string): Promise<ScreenState> {
    return (await this.ports.screenState?.(sessionId).catch(() => undefined)) ?? 'unknown';
  }

  private async judge(
    sessionId: string,
    read: CommandPromptRead,
    detail: string | undefined,
  ): Promise<CommandJudgement & { readonly by?: 'jev' }> {
    const ruled = judgeCommand(read.command, detail, read.provenance);
    // A command with a byte outside plain printable ASCII is never put to a later decider: it judged text it cannot see whole.
    if (ruled.safe || ruled.kind !== 'other' || read.command === undefined || !isPlainCommand(read.command))
      return ruled;
    const later = await this.ports.later?.({ sessionId, command: read.command });
    // A later decider can only refuse: whatever it says, "safe" is not a Yes (and a port that returned one is ignored).
    return later === undefined || later.safe ? ruled : later;
  }

  /** Press for the verdict, and say so. The prompt is forgotten once it is gone; kept as `failed` while it stays. */
  private async answer(
    watched: WatchedDialog,
    read: CommandPromptRead,
    verdict: PromptJudgement,
    episode: string,
    next: Record<string, readonly string[]>,
    driven: boolean,
    tries: number,
    heldLooks: number,
    offerable: boolean,
    hidden: boolean,
    generation: number,
  ): Promise<{ readonly tell: boolean; readonly pressed: number; readonly attempted?: true }> {
    const { sessionId } = watched;
    // A try that came to nothing (the prompt moved, a person may hold the pane) keeps the counts of the keys that did not land.
    const unresolved = (): { readonly tell: boolean; readonly pressed: number } => {
      if (tries > 0 || heldLooks > 0) next[sessionId] = failedEntry(episode, tries, heldLooks);
      return { tell: false, pressed: 0 };
    };
    let judged: PromptJudgement = verdict;
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return unresolved();
    // WRITE-AHEAD: the receipt of the key is on disk BEFORE the key, so a daemon that dies between the key and the next look presses no
    // second one, and a receipt that cannot be written means no key at all. Anything but a key that was written takes it back.
    const before = await this.ports.memory.read().catch(() => undefined);
    // The episode is a digest WITHOUT the moment, so the same command asked again an hour later is the same episode: the moment is
    // kept in the receipt and in the hint's key, or the ledger would drop the second hint as a repeat and the ferret would stand idle.
    const seenAt = String(this.ports.nowMs());
    const receipt = sentEntry(episode, judged.safe, judged.safe ? 'safe' : judged.kind, judged.by, 0, 0, seenAt);
    if (
      before === undefined ||
      !(await this.ports.memory.write({ ...before, [sessionId]: receipt }).then(
        () => true,
        () => false,
      ))
    )
      return unresolved();
    let result = await this.press(sessionId, read, judged.safe, judged.overrule);
    if (result !== 'late') await this.ports.memory.write(before).catch(() => undefined);
    if (judged.overrule !== undefined && result === 'unproven') return unresolved();
    // A command the rules judged safe, on a frame that fails only the Yes checks (a rule or a `Bash command` line in the
    // scrollback, a tall command): left alone it would be parked on in silence every look until Claude's timer refuses it.
    // Under the three answers a doubt about a Yes is never a No: the question is left standing, like anything not on the short list.
    if (result === 'unproven' && driven) return this.theOwners(sessionId, episode, next);
    if (result === 'unproven') {
      this.ports.acted(sessionId, 'refuse_command', 'held', LEFT_FOR_YOU_NOTE, judged.by === 'jev' ? 'jev' : undefined);
      return this.theOwners(sessionId, episode, next);
    }
    if (result === 'held' && !driven) {
      // A hold that lasts is handed to the watch (which tells the lead) after a few looks, with nothing pressed; each look asks again.
      const held = heldLooks + 1;
      next[sessionId] = failedEntry(episode, tries, held);
      return { tell: held >= HELD_HANDBACK, pressed: 0 };
    }
    if (result === 'stale' || result === 'held') return unresolved();
    const action = judged.safe ? 'approve_command' : 'refuse_command';
    const kind: RefusalKind | 'safe' = judged.safe ? 'safe' : judged.kind;
    if (result === 'failed') {
      // A key that was NOT written (the write failed) is counted and may be tried again; a stale guard (above) is not. A key that WAS
      // written is never a failure and never typed twice: see `late` below.
      const tried = tries + 1;
      next[sessionId] = failedEntry(episode, tried, heldLooks);
      this.ports.acted(
        sessionId,
        action,
        'failed',
        'The key for a command prompt could not be written; the prompt is still up.',
        judged.by,
      );
      this.ports.record('fleet.warden_command_prompt_failed', { sessionId, action, kind });
      return { tell: tried >= maxTries(driven), pressed: 0, attempted: true };
    }
    // `late`: the key is out and the screen has not moved on yet. It is kept in the receipt of this question, so no second key is ever
    // typed for it (not at the next look, not after a restart); the ordinary row is written when the question is seen gone.
    if (result === 'late') next[sessionId] = sentEntry(episode, judged.safe, kind, judged.by, 0, 0, seenAt);
    else delete next[sessionId];
    let hinted = true;
    if (!judged.safe) {
      // With a LATE No NOTHING is typed: the dangerous question may still stand, and text typed into an open dialog could be taken as a
      // Yes. The hint is owed (the receipt says `no`) and goes out only when the question is seen gone and no other one stands.
      if (result === 'sent') {
        const hint =
          judged.kind === 'delete'
            ? await this.ports.deleteHint?.(sessionId, read.command).catch(() => undefined)
            : undefined;
        // A ferret that is gone (stopped by a person, ended) hears nothing, and neither does an offline computer: the row then does not say
        // the ferret was told.
        hinted =
          !((await this.ports.offlineNow?.().catch(() => false)) === true) &&
          (await this.ports.alive?.(sessionId).catch(() => undefined)) !== false;
        if (hinted) this.ports.nudge(sessionId, hint ?? refusalNudge(judged.kind), `hint-${episode}-${seenAt}`);
      }
      if (offerable)
        await this.ports.overrule
          ?.remember(sessionId, read, hidden, generation)
          .catch(() => this.ports.record('fleet.warden_overrule_unavailable', { sessionId }));
    }
    if (result === 'sent') this.rowFor(sessionId, judged.safe, kind, judged.by, false, hinted);
    // What the two ends count: this No, this Yes of the Warden's, or a person's own Yes (the owner's allowance answers the question).
    if (!judged.safe) await this.ports.ends?.declined(sessionId, read.launch ?? 'unknown', this.ports.nowMs());
    else if (judged.by === 'owner') await this.ports.ends?.answered(sessionId);
    else await this.ports.ends?.approved(sessionId);
    return { tell: false, pressed: 1 };
  }

  /**
   * One guarded key; then the pane is read again: still the same prompt means the key did not take. The ferret's record is
   * read again first and must be the SAME prompt (same id, same episode): a record that moved on is stale and nothing is pressed.
   */
  private async press(
    sessionId: string,
    read: CommandPromptRead,
    approve: boolean,
    overrule?: string,
  ): Promise<Pressed> {
    const fresh = await this.ports.read(sessionId);
    if (
      fresh === undefined ||
      fresh.id !== read.id ||
      (await episodeOf(fresh, this.ports.fingerprint)) !== (await episodeOf(read, this.ports.fingerprint)) ||
      !sameSource(fresh, read)
    )
      return 'stale';
    const stillOn = (live: ClearFrame): boolean =>
      overrule === undefined
        ? showsPrompt(live, fresh, approve) && (!approve || (recordSaysYes(fresh) && yesIsSelected(live, fresh)))
        : ownerCommandPrompt(live, fresh);
    const before = await this.ports.frame(sessionId);
    if (before === undefined) return 'stale';
    if (!stillOn(before)) return approve && showsPrompt(before, fresh, false) ? 'unproven' : 'stale';
    // The write path's own guard: a refusal by THIS test is a stale screen, not a key that failed to land.
    let guarded = false;
    const guard = (live: ClearFrame): boolean => {
      const ok = stillOn(live);
      if (!ok) guarded = true;
      return ok;
    };
    // The hold is asked again immediately before the key, of EVERY ferret, the autonomous ones included: a pane a person is viewing
    // or typing in, or whose hold cannot be read, is never typed into.
    if (stateAllows(await this.screenStateOf(sessionId)) !== 'press') return 'held';
    // The record is read ONCE MORE, as close to the key as it can be: the prompt, its episode and its tool call must be the very
    // ones judged, so a changed approval can never inherit the earlier verdict. Then the write path re-reads the pane itself.
    const last = await this.ports.read(sessionId);
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'stale';
    if (
      last === undefined ||
      last.id !== read.id ||
      (await episodeOf(last, this.ports.fingerprint)) !== (await episodeOf(read, this.ports.fingerprint)) ||
      !sameSource(last, read) ||
      last.command !== read.command ||
      last.detail !== read.detail
    )
      return 'stale';
    // The fy rm Yes goes only through the launch-bound conditional key, never the plain one.
    const fyRm = approve && read.command !== undefined && fyRmPaths(read.command) !== undefined;
    if (fyRm && last.launch === undefined) return 'stale';
    const only: GuardedKey | undefined =
      last.launch === undefined
        ? undefined
        : {
            launch: last.launch,
            ...(overrule === undefined && !fyRm ? {} : { required: true as const }),
            confirm: async () => {
              // The prompt and the hold are read again; for an owner Yes, once more after the allowance is durably spent.
              const checked = async (): Promise<CommandPromptRead | undefined> => {
                const current = await this.ports.read(sessionId);
                const held = stateAllows(await this.screenStateOf(sessionId)) !== 'press';
                if (this.ports.offlineKnown?.() === true) {
                  guarded = true;
                  return undefined;
                }
                return current !== undefined &&
                  current.id === read.id &&
                  sameSource(current, read) &&
                  current.command === read.command &&
                  current.detail === read.detail &&
                  withoutCountdown(current.question) === withoutCountdown(read.question) &&
                  (recordSaysYes(current) || !approve) &&
                  !held
                  ? current
                  : undefined;
              };
              const current = await checked();
              if (current === undefined) return false;
              if (overrule === undefined) return true;
              if ((await this.ports.overrule?.take(overrule, sessionId, current)) !== true) return false;
              // After the spend: a fresh capture must still be the recorded prompt with its cursor, then the final hold.
              const after = await this.ports.frame(sessionId);
              const final = after === undefined || !ownerCommandPrompt(after, current) ? undefined : await checked();
              if (final === undefined && this.ports.offlineKnown?.() === true) {
                guarded = true;
                await this.ports.overrule?.restore?.(overrule);
              }
              return final !== undefined;
            },
          };
    if (overrule !== undefined && only === undefined) return 'stale';
    // Warm any provider probe BEFORE Ferrets starts its two-second confirmation budget.
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'stale';
    if (!(await this.ports.key(sessionId, approve ? 'Enter' : 'Escape', guard, only)))
      return guarded ? 'stale' : 'failed';
    if (overrule !== undefined) await this.ports.overrule?.pressed(overrule).catch(() => undefined);
    // The key is out. Look again every 300 ms for up to 3 seconds: a busy computer redraws late, and a late screen is not a failed key.
    for (let step = 0; step < SETTLE_STEPS; step += 1) {
      await this.ports.sleep(SETTLE_MS);
      const after = await this.ports.frame(sessionId);
      if (after !== undefined && !showsPrompt(after, fresh)) return 'sent';
    }
    return 'late';
  }
}
