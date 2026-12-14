import { byRecordedHarness, isRecordedHarness, recordedHarnessOf } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { parseHandoffPointer } from '../../turn-handoff.ts';
import { type SendEvidence } from '../../wire-send.ts';
import { PASTE_PLACEHOLDER_PATTERN } from './composer.ts';
import type { ObservedHumanInput } from '../../transcript.ts';
import { type SendRecord } from '../../stores.ts';
import { type SendSenderKind } from './types.ts';

/**
 * The pure half of knowing where a send went: matching ledger records against what the harness
 * transcript proves, and the deadlines by which an unproven send is looked at again.
 *
 * NOTHING HERE ASSUMES. A send is `delivered` only when a user record carrying its text appears in
 * the transcript after it was accepted; it is `queued` only when the harness wrote its own queue
 * record for it. Every other answer is "not proven yet", and the tracker decides what that means at
 * a deadline by looking at the pane as well.
 */

/** Every tunable the tracker owns, injected rather than hard-coded. */
export interface SendTrackerSettings {
  /** How soon after a transport the first look is taken — most sends are proven within a second. */
  readonly firstCheckMs: number;
  /**
   * The deadline of each attempt, measured from that attempt, by who sent it. The array's LENGTH is
   * the number of attempts the daemon makes: a person gets one automatic re-attempt and then a Retry
   * button; an agent has nobody to press one, so the daemon tries harder but briefly — re-attempts at
   * ~15 s, ~30 s and ~60 s after the send, the whole window about a minute; a daemon notice gets one.
   */
  readonly deadlinesMs: Readonly<Record<SendSenderKind, readonly number[]>>;
  /**
   * How long a REVIVE-carried send waits before its first look can judge it, from acceptance, while the
   * relaunch has not yet said what it typed. A relaunch waits for the new harness to be ready and then
   * types its turn pointer — about 45 s at the delivery adapter's worst — and nothing can prove the
   * message before that, so the ordinary first deadline would judge it mid-relaunch.
   */
  readonly reviveLaunchMs: number;
  /** How long a re-check is pushed out when the harness is still visibly holding the message. */
  readonly busyExtensionMs: number;
  /**
   * How often a person's send that nothing has been typed for yet (`untyped`) is tried again. Short,
   * because it is the owner's message waiting, and a try that finds the pane still unreadable costs
   * one capture and types nothing.
   */
  readonly untypedLookMs: number;
  /**
   * How long a person's send may stay `untyped` — retried every `untypedLookMs` against a composer that cannot be
   * proven empty — before it is said OUT LOUD: once, as a warning in the daemon's log, a `control.send_stuck` journal
   * entry and the row's `stuckAt`, which the app shows as "not delivered yet" with what to do. It keeps being tried
   * until `holdLimitMs`. An idle harness draws nothing by itself, so a screen the reader refused stays refused until
   * something redraws it: the owner's message waited ten minutes this way, and a ferret's six and a half hours (v4).
   */
  readonly stuckAlarmMs: number;
  /** The ceiling on waiting behind a busy agent, after which a held send is reported unconfirmed. */
  readonly holdLimitMs: number;
  /**
   * How long a REPAIRABLE send is still looked for — one settled unconfirmed only because its
   * transcript could not be read, or one a person cancelled — so a reading failure that has since been
   * fixed corrects the rows it wrongly settled, without a send ever being watched for good.
   */
  readonly repairLimitMs: number;
  /**
   * How long text must have sat in the composer, unsubmitted, before it is SAID to be "typed, not sent".
   * A harness takes a moment between Enter and its transcript record, and a pane read in that window
   * looks exactly like a stuck message — saying so then flips the row to delivered a second later.
   */
  readonly typedStableMs: number;
  /**
   * When the daemon presses Enter AGAIN for a pointer of its own still sitting typed in the composer,
   * measured from the attempt that typed it: one entry per extra Enter, so the LENGTH bounds them. A
   * pointer is only said to be "typed, not sent" once the last of these has had `typedStableMs` to
   * take, because until then the daemon is still finishing its own job.
   */
  readonly submitNudgesMs: readonly number[];
  /**
   * How soon a nudge that fell due and was NOT pressed — the pane mid-turn, or behind a dialog — is tried
   * again. Longer than a first check, because a turn can run for many minutes and every look reads the pane.
   */
  readonly deferredNudgeMs: number;
  /**
   * How long after its typing an UNCONFIRMED send's composer is looked at on the FAST cadence (`busyExtensionMs`)
   * for its own text to press Enter on (B144): a stalled pane usually draws keys within this. It is the end of the
   * fast cadence, not of the watch (B187): past it the composer is still looked at, on a back-off that starts at
   * `busyExtensionMs`, doubles, and stops at {@link strandedBackoffMaxMs}, for as long as the send is watched.
   */
  readonly strandedWatchMs: number;
  /** The longest wait between two looks at an unconfirmed send never yet seen in the composer (B187). */
  readonly strandedBackoffMaxMs: number;
  /**
   * How long a send handed to a Claude ferret's MCP channel has to show the harness's own RECEIPT — the `enqueue` line the
   * transcript gains the instant the channel message arrives, even mid-turn (measured at 13 ms idle) — counted from the
   * MCP server's claim (from the send, when it never claimed). A claimed message with no receipt by then marks the
   * ferret's channel broken, and the message is typed instead; an unclaimed one is simply typed.
   */
  readonly channelReceiptMs: number;
  /** How long a channel send whose transcript cannot be read waits for it to be, before it is said unconfirmed. */
  readonly channelUnreadableMs: number;
  /** Harness and daemon clocks disagree slightly; a proof this far before acceptance still counts. */
  readonly matchSlackMs: number;
}

export const defaultSendTrackerSettings: SendTrackerSettings = {
  firstCheckMs: 2_000,
  deadlinesMs: {
    human: [60_000, 60_000],
    agent: [15_000, 15_000, 30_000, 15_000],
    daemon: [60_000],
  },
  reviveLaunchMs: 90_000,
  busyExtensionMs: 60_000,
  untypedLookMs: 1_000,
  stuckAlarmMs: 2 * 60_000,
  holdLimitMs: 2 * 60 * 60_000,
  repairLimitMs: 3 * 24 * 60 * 60_000,
  matchSlackMs: 5_000,
  channelReceiptMs: 10_000,
  channelUnreadableMs: 30_000,
  typedStableMs: 4_000,
  submitNudgesMs: [4_000, 12_000, 30_000],
  deferredNudgeMs: 1_000,
  strandedWatchMs: 10 * 60_000,
  strandedBackoffMaxMs: 10 * 60_000,
};

/** Fates still being looked for. */
export function isOpenSend(record: SendRecord): boolean {
  return (record.fate === 'accepted' || record.fate === 'queued') && record.held !== true;
}

/**
 * A settled send the transcript may still prove delivered: one unconfirmed only because the
 * transcript could not be read, one a person cancelled — usually while it read as unconfirmed — and one
 * that timed out. A timed-out send was called absent from what the transcript reader understood at the
 * time, and the reader has been wrong: Claude's drained prompts recorded as content blocks went unread,
 * so a message the agent had read showed "not delivered" and was typed again. Watching it lets the
 * record that is there correct it.
 */
export function isRepairableSend(record: SendRecord): boolean {
  return (
    record.fate === 'cancelled' ||
    record.fate === 'timed_out' ||
    (record.fate === 'unaccounted' && record.unaccountedReason === 'transcript_unreadable')
  );
}

/**
 * Judges every watched send, CANCELLED ONES LAST AND ONLY BY WHAT CAME BEFORE THE CANCEL.
 *
 * A cancelled send is proven delivered only by a record written before the person cancelled it —
 * then the cancel came too late, and the agent had it. A record written after is somebody's NEXT
 * message, and judging the cancelled send first would let it take that record from the live send
 * that is actually waiting for it.
 */
export function judgeWatchedSends(
  watched: readonly SendRecord[],
  claimed: ReadonlySet<string>,
  allInputs: readonly ObservedHumanInput[],
  slackMs: number,
): ReadonlyMap<string, SendVerdict> {
  const inputs = allInputs.filter(isReadableInput);
  const live = watched.filter(record => record.fate !== 'cancelled');
  const verdicts = new Map(judgeSends(live, claimed, inputs, slackMs));
  const taken = new Set([
    ...claimed,
    ...[...verdicts.values()].flatMap(verdict => (verdict.delivered === undefined ? [] : [verdict.delivered.key])),
  ]);
  const cancelled = watched
    .filter(record => record.fate === 'cancelled')
    .sort((left, right) => Date.parse(left.acceptedAt) - Date.parse(right.acceptedAt));
  for (const record of cancelled) {
    const cancelledAt = Date.parse(record.fateAt ?? record.acceptedAt) + slackMs;
    const before = inputs.filter(input => Date.parse(input.observedAt) <= cancelledAt);
    const verdict = judgeSends([record], taken, before, slackMs).get(record.sendId);
    if (verdict?.delivered === undefined) continue;
    taken.add(verdict.delivered.key);
    verdicts.set(record.sendId, verdict);
  }
  return verdicts;
}

/** The attempts the daemon makes for this sender before settling the send. */
export function attemptsAllowed(record: SendRecord, settings: SendTrackerSettings): number {
  return settings.deadlinesMs[record.senderKind ?? 'human'].length;
}

/** The instant this send is next looked at, in epoch milliseconds. */
export function deadlineOf(record: SendRecord, settings: SendTrackerSettings): number {
  if (record.deadlineAt !== undefined) return Date.parse(record.deadlineAt);
  if (record.untyped === true) return Date.parse(record.attemptAt ?? record.acceptedAt) + settings.untypedLookMs;
  // A revive that has not reported what it typed is still relaunching, or cannot say: either way the
  // first attempt's window cannot have started yet.
  if (record.path === 'revive' && record.matchText === undefined)
    return Date.parse(record.acceptedAt) + settings.reviveLaunchMs;
  const schedule = settings.deadlinesMs[record.senderKind ?? 'human'];
  const attempt = Math.max(1, record.attempt ?? 1);
  const index = Math.min(attempt, schedule.length) - 1;
  return Date.parse(record.attemptAt ?? record.acceptedAt) + (schedule[index] as number);
}

/** What the transcript proves about one open send. */
export interface SendVerdict {
  /** The user record that proves it entered the conversation. */
  readonly delivered?: SendEvidence;
  /** When the harness first recorded holding it in its own queue. */
  readonly queuedAt?: string;
  /** The harness's last word on its queue entry for this text was "holding". */
  readonly holding: boolean;
  /** The harness held it and then let go of it, and no user record followed. */
  readonly released: boolean;
}

/** Whitespace-insensitive, case-sensitive: a soft-wrapped composer is not a different message. */
function normalized(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/** Text shorter than this is matched exactly only: "ok" inside a longer record proves nothing. */
const CONTAINED_MATCH_MIN = 12;

function carries(observed: string, needle: string): boolean {
  if (observed === needle) return true;
  if (needle.length >= CONTAINED_MATCH_MIN && observed.includes(needle)) return true;
  return carriesThroughPlaceholders(observed, needle) || carriesThroughPaste(observed, needle);
}

/** An exact match, or one that differs only where the harness swapped something for a placeholder. */
function sameText(observed: string, needle: string): boolean {
  return observed === needle || carriesThroughPlaceholders(observed, needle) || carriesThroughPaste(observed, needle);
}

/** The tags Claude Code wraps a bracketed paste in when it records one: `<pasted_content id="703a">`. */
const PASTE_WRAPPER = /<\/?pasted_content(?:\s+id="[^"]*")?\s*>/giu;

/** A placeholder standing for a file the harness attached: `[Image #7]`, `[Audio #2]`. */
const FILE_PLACEHOLDERS = /\[(?:image|audio)[^\]\n]*\]/giu;

/** One whitespace-free token that names an image file by path, as a message types one. */
const IMAGE_PATH = /^\S*\/\S+\.(?:png|jpe?g|gif|webp|heic|bmp|tiff?)$/iu;

const withoutImagePaths = (text: string): { readonly text: string; readonly removed: number } => {
  const tokens = text.split(' ');
  const kept = tokens.filter(token => !IMAGE_PATH.test(token));
  return { text: kept.join(' '), removed: tokens.length - kept.length };
};

/**
 * Whether the harness recorded this send as a PASTE it lifted images out of.
 *
 * Claude Code records a long typed message as `<pasted_content id="…">…</pasted_content id="…">`, and an
 * image path in it that names a real file becomes an attachment: the path leaves the text and an
 * `[Image #7]` goes in FRONT of the paste, not where the path was — so neither the wrapper's text nor the
 * placeholder's position matches what was typed. On 2026-10-30 that is how a ferret's message the lead had
 * read four times was called "not delivered". With the wrapper and the file placeholders taken out of the
 * record, and every image-path token out of both, the two must be the same text: the send had at least one
 * image path to lift, and the record at least one placeholder for it, so plain text never matches this way.
 */
function carriesThroughPaste(observed: string, needle: string): boolean {
  if (!observed.match(PASTE_WRAPPER)) return false;
  const placeholders = observed.match(FILE_PLACEHOLDERS)?.length ?? 0;
  if (placeholders === 0) return false;
  const sent = withoutImagePaths(needle);
  if (sent.removed === 0) return false;
  const recorded = withoutImagePaths(normalized(observed.replace(PASTE_WRAPPER, ' ').replace(FILE_PLACEHOLDERS, ' ')));
  return sent.text.length >= CONTAINED_MATCH_MIN && recorded.text === sent.text;
}

const PLACEHOLDER = new RegExp(PASTE_PLACEHOLDER_PATTERN, 'giu');

/** A file path the harness turned into an attachment is ONE token; pasted text it elided can be many. */
const FILE_PLACEHOLDER = /^\[(?:image|audio)/iu;

/**
 * Whether the harness recorded this send with part of it swapped for a placeholder.
 *
 * Claude Code turns an image path typed into its composer into `[Image #5]` and records THAT, so a
 * message that ends in "- /…/shot.png (image/png)" is written down as "- [Image #5] (image/png)" and
 * no longer contains what was typed. Pasted text it elides shows up as `[...Truncated text #1 +40
 * lines...]`. Every piece of the record that is NOT a placeholder must still sit in the send, in
 * order and anchored at both ends, and the send's remainder between two pieces must be exactly what
 * a placeholder can stand for: one token per file placeholder, anything for elided text. That is
 * strict enough that another message cannot prove this one, and loose enough that the placeholder
 * does not make a delivered send look lost.
 */
function carriesThroughPlaceholders(observed: string, needle: string): boolean {
  const found = [...observed.matchAll(PLACEHOLDER)];
  if (found.length === 0) return false;
  // The record cut at each placeholder: the piece before it, then the piece after the last.
  const pieces: string[] = [];
  let from = 0;
  for (const match of found) {
    pieces.push(observed.slice(from, match.index).trim());
    from = (match.index ?? 0) + match[0].length;
  }
  pieces.push(observed.slice(from).trim());
  let cursor = 0;
  let matched = 0;
  let pending: string[] = [];
  for (const [index, piece] of pieces.entries()) {
    if (index > 0) pending.push((found[index - 1] as RegExpMatchArray)[0]);
    if (piece === '') continue;
    const at = needle.indexOf(piece, cursor);
    if (at === -1 || !gapIsExplained(needle.slice(cursor, at), pending)) return false;
    cursor = at + piece.length;
    matched += piece.length;
    pending = [];
  }
  return matched >= CONTAINED_MATCH_MIN && gapIsExplained(needle.slice(cursor), pending);
}

function gapIsExplained(gap: string, placeholders: readonly string[]): boolean {
  const left = gap.trim();
  if (left === '') return true;
  if (placeholders.length === 0) return false;
  if (!placeholders.every(placeholder => FILE_PLACEHOLDER.test(placeholder))) return true;
  return left.split(' ').length <= placeholders.length;
}

const ENTERED = new Set(['normal-user-record', 'native-queue-drain']);

function tierOf(record: SendRecord): SendEvidence['tier'] {
  if (record.path === 'turn-file') return 'turn-instruction';
  // A revive types its turn pointer, or — into a pane that turned out live — the message itself.
  if (record.path === 'revive' && record.matchText !== undefined && parseHandoffPointer(record.matchText) !== null)
    return 'turn-instruction';
  if (record.path === 'native-file') return 'queue-file-id';
  return 'exact-text';
}

function kindOf(input: ObservedHumanInput): SendEvidence['kind'] {
  return byRecordedHarness(input.harness, {
    claude: () => (input.proof === 'native-queue-drain' ? 'queued_command' : 'chat.user'),
    codex: () => 'response_item',
  });
}

/**
 * An input proves a send only when its harness is one whose record shapes this policy knows. A third harness's parser
 * may emit one, and it is not read as Claude's: it proves nothing, so the send is judged on the inputs that do and an
 * unproven send ends unconfirmed (never "delivered" on a guess).
 */
const isReadableInput = (input: ObservedHumanInput): boolean => isRecordedHarness(recordedHarnessOf(input.harness));

/**
 * The earliest instant a transcript input may count as this send's: the durable floor a person's Retry of an
 * update-unconfirmed send wrote (no slack: the input that left it unconfirmed is history), else the ordinary clock-skew
 * slack before its acceptance.
 */
function evidenceSince(record: SendRecord, slackMs: number): number {
  return record.evidenceNotBefore === undefined
    ? Date.parse(record.acceptedAt) - slackMs
    : Date.parse(record.evidenceNotBefore);
}

/**
 * Whether this input may prove this send at all. A message that came through Ferretry's channel carries the `send_id` of
 * the send it is, and ONLY that send is proven by it; a send handed to the channel is proven ONLY by an input carrying its
 * own id. Two identical channel messages share a text and never a receipt, and a typed send never takes a channel message's
 * proof for its own. Anything else is told by its text, as before.
 */
function ownedBy(input: ObservedHumanInput, record: SendRecord): boolean {
  if (input.channelSendId !== undefined) return input.channelSendId === record.sendId;
  return record.path !== 'channel';
}

/**
 * Judges every watched send against one reading of the transcript, ONE-TO-ONE.
 *
 * Sends are taken oldest first and each takes the EARLIEST unclaimed user record that carries its
 * text and was written no earlier than its acceptance, so five identical "continue"s are proven by
 * five records, in order, and an older identical message can never prove a newer send. A record a
 * delivered send already cites (`claimed`) is never offered again.
 */
function judgeSends(
  watched: readonly SendRecord[],
  claimed: ReadonlySet<string>,
  inputs: readonly ObservedHumanInput[],
  slackMs: number,
): ReadonlyMap<string, SendVerdict> {
  const taken = new Set(claimed);
  const verdicts = new Map<string, SendVerdict>();
  const ordered = [...watched].sort((left, right) => Date.parse(left.acceptedAt) - Date.parse(right.acceptedAt));
  // Joined sends first: their one record is claimed before any per-send match could take it by containment.
  const joined = judgeJoined(ordered, verdicts, taken, inputs, slackMs);
  for (const record of ordered) {
    if (joined.has(record.sendId)) continue;
    const needle = normalized(record.matchText ?? record.message);
    const since = evidenceSince(record, slackMs);
    const after = (input: ObservedHumanInput): boolean =>
      Date.parse(input.observedAt) >= since && ownedBy(input, record);
    const entered = inputs.find(
      input =>
        ENTERED.has(input.proof) &&
        !taken.has(input.proofKey) &&
        after(input) &&
        carries(normalized(input.text), needle),
    );
    const queue = inputs.filter(
      input => !ENTERED.has(input.proof) && after(input) && sameText(normalized(input.text), needle),
    );
    const firstHold = queue.find(input => input.proof === 'native-queue-hold');
    const last = queue.at(-1);
    const holding = last?.proof === 'native-queue-hold';
    if (entered !== undefined) taken.add(entered.proofKey);
    verdicts.set(record.sendId, {
      ...(entered === undefined ? {} : { delivered: evidenceOf(entered, record, tierOf(record)) }),
      ...(firstHold === undefined ? {} : { queuedAt: firstHold.observedAt }),
      holding,
      released: firstHold !== undefined && !holding,
    });
  }
  judgeMerged(
    ordered.filter(record => !joined.has(record.sendId)),
    verdicts,
    taken,
    inputs,
    slackMs,
  );
  return verdicts;
}

/** A Claude paste wrapper's tags, open or close, with any attributes: `<pasted_content id="703a">`. */
const PASTE_TAG = /<\/?pasted_content(?:\s[^>]*)?>/giu;

/**
 * Whether a user record is EXACTLY a joined text: the bodies as typed, whitespace re-flowed at most, with a Claude paste
 * wrapper taken off (the words typed after the rewound ones are pasted, and a paste Claude collapsed is recorded inside
 * `<pasted_content>`). Whitespace is kept as ONE space, so the boundary between the two bodies still counts: "check the
 * build OK" alone is not "check the build OK" followed by "OK".
 */
function sameJoined(observed: string, joined: string): boolean {
  return normalized(observed.replace(PASTE_TAG, '\n')) === normalized(joined);
}

/**
 * THE SENDS ONE ENTER CARRIED TOGETHER (a speech-wins rewind and the owner's next words, `merge-rewind.ts`): the send
 * the words were typed after, and each send joined into it (`joinedInto`), all holding the joined text as `matchText`.
 * They are proven ONLY by one user record of exactly that text, written no earlier than each one's own floor (the
 * Enter), and that record is claimed here BEFORE any per-send match runs, so no other pending send takes it by
 * containment, and no record of one body alone proves any of them. A send of the group the record does not prove stays
 * unproven, and the tracker's ordinary deadlines settle it. Answers the sends judged here, which no later rule judges.
 */
function judgeJoined(
  ordered: readonly SendRecord[],
  verdicts: Map<string, SendVerdict>,
  taken: Set<string>,
  inputs: readonly ObservedHumanInput[],
  slackMs: number,
): ReadonlySet<string> {
  const groups = new Map<string, SendRecord[]>();
  for (const record of ordered) {
    const head =
      record.joinedInto ?? (ordered.some(other => other.joinedInto === record.sendId) ? record.sendId : undefined);
    if (head !== undefined && record.path !== 'channel') groups.set(head, [...(groups.get(head) ?? []), record]);
  }
  const judged = new Set<string>();
  for (const members of groups.values()) {
    /** The records this group took: a send of the group may cite the record another of it took. */
    const own = new Set<string>();
    for (const record of members) {
      judged.add(record.sendId);
      const text = record.matchText;
      const since = evidenceSince(record, slackMs);
      const entered =
        text === undefined
          ? undefined
          : inputs.find(
              input =>
                ENTERED.has(input.proof) &&
                input.channelSendId === undefined &&
                (!taken.has(input.proofKey) || own.has(input.proofKey)) &&
                Date.parse(input.observedAt) >= since &&
                sameJoined(input.text, text),
            );
      if (entered !== undefined) {
        taken.add(entered.proofKey);
        own.add(entered.proofKey);
      }
      verdicts.set(record.sendId, {
        ...(entered === undefined ? {} : { delivered: evidenceOf(entered, record, 'merged-text') }),
        holding: false,
        released: false,
      });
    }
  }
  return judged;
}

function evidenceOf(entered: ObservedHumanInput, record: SendRecord, tier: SendEvidence['tier']): SendEvidence {
  return {
    key: entered.proofKey,
    harness: entered.harness,
    kind: kindOf(entered),
    proof: entered.proof as SendEvidence['proof'],
    observedAt: entered.observedAt as Instant,
    ...(entered.originatedAt === undefined ? {} : { originatedAt: entered.originatedAt as Instant }),
    shapeVersion: entered.shapeVersion,
    matchedTurn: record.turn ?? record.acceptedTurn,
    tier,
  };
}

function squeezed(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, '');
}

/**
 * Proves sends that reached the conversation JOINED into one user record.
 *
 * A TUI submits whatever its composer holds, so a message typed onto one left sitting there unsent is
 * submitted with it as a single message — `hi` and `hello` arrived as `hihello`. No per-send match
 * can find either, and both rows then waited for proof that already existed. A record is offered here
 * only when it is EXACTLY two or more still-unproven sends, consecutive in acceptance order, written
 * after the first of them was accepted — never a looser containment, which would let one message
 * prove another.
 */
function judgeMerged(
  ordered: readonly SendRecord[],
  verdicts: Map<string, SendVerdict>,
  taken: Set<string>,
  inputs: readonly ObservedHumanInput[],
  slackMs: number,
): void {
  // A channel message is one whole message with its own id: it is never half of a joined record, nor a joined one.
  const pending = ordered.filter(
    record => record.path !== 'channel' && verdicts.get(record.sendId)?.delivered === undefined,
  );
  for (const input of inputs) {
    if (!ENTERED.has(input.proof) || taken.has(input.proofKey) || input.channelSendId !== undefined) continue;
    const target = squeezed(input.text);
    const run = mergedRun(pending, target, Date.parse(input.observedAt), slackMs);
    if (run === undefined) continue;
    taken.add(input.proofKey);
    for (const record of run) {
      const verdict = verdicts.get(record.sendId) as SendVerdict;
      verdicts.set(record.sendId, { ...verdict, delivered: evidenceOf(input, record, 'merged-text') });
      pending.splice(pending.indexOf(record), 1);
    }
  }
}

function mergedRun(
  pending: readonly SendRecord[],
  target: string,
  observedAt: number,
  slackMs: number,
): readonly SendRecord[] | undefined {
  for (let start = 0; start < pending.length; start += 1) {
    let joined = '';
    for (let end = start; end < pending.length; end += 1) {
      const record = pending[end] as SendRecord;
      // Every part must have been accepted before the record that carries it was written.
      if (observedAt < evidenceSince(record, slackMs)) break;
      joined += squeezed(record.matchText ?? record.message);
      if (!target.startsWith(joined)) break;
      if (joined === target && end > start) return pending.slice(start, end + 1);
    }
  }
  return undefined;
}

/**
 * The note handed back to an agent whose message did not arrive.
 *
 * An agent has nobody watching a Retry button, so the daemon tells it directly — in its own session —
 * and leaves the decision with it: resend, choose another route, or give up.
 */
/**
 * What an agent is told when its message has been STUCK past the limit: nothing could be typed for it, because
 * `recipient`'s input box could not be proven empty. Not a failure — the message is kept and still tried — so the
 * sentence says not to send it again: a second copy would land beside the first the moment the box reads clear.
 */
export function sendStuckNotice(recipient: string, record: SendRecord, waitedMs: number): string {
  return (
    `Your message to ${recipient} (send ${record.sendId}) has not been delivered yet: for ${Math.round(waitedMs / 60_000)} min ` +
    `${recipient}’s input box was not safe to type into (its screen could not be read to prove it empty, it held text, a dialog was up, or it was compacting), so nothing was typed. It is kept and tried ` +
    `again every second, and you will be told if it is finally given up on. Do not send it again. If it is urgent, ` +
    'tell the owner: whatever is on that ferret’s screen instead of an empty input box is what holds it.'
  );
}

export function sendFailureNotice(recipient: string, record: SendRecord, clientName: string): string {
  // Its own sentence, because the generic one is wrong twice over here: the keys DID reach the
  // recipient's terminal, and "decide whether to send it again" invites the duplicate. What is
  // missing is the proof, and only a restart of the recipient can supply it.
  if (record.fate === 'unaccounted' && record.unaccountedReason === 'transcript_unbound')
    return (
      `Ferretry typed your message to ${recipient} (send ${record.sendId}) into ${recipient}’s terminal, but it ` +
      `has no transcript it can prove is ${recipient}’s, so whether ${recipient} read it cannot be confirmed. ` +
      `Do not send it again — it most likely arrived. Ask the owner to restart ${recipient}’s CLI, which gives ` +
      'it a transcript Ferretry can read.'
    );
  // A revive handed the message over as the relaunched agent's next turn, so "may still have landed"
  // undersells it: the agent was started on it. What is missing is only the transcript's word.
  if (record.fate === 'unaccounted' && record.unaccountedReason === 'revive_unconfirmed')
    return (
      `Ferretry handed your message to ${recipient} (send ${record.sendId}) to ${recipient} as the first turn of ` +
      `its relaunch, but its transcript never showed it arriving, so delivery cannot be confirmed. It most ` +
      `likely landed — do not send it again unless ${recipient} stays silent.`
    );
  const resend = `Decide whether to send it again with \`${clientName} send ${recipient} …\`.`;
  // An unconfirmed message is not one that "did not reach it": it may be sitting in the recipient's
  // queue right now, and a sender told otherwise sends the copy the daemon itself refused to type.
  if (record.fate !== 'timed_out')
    return (
      `Ferretry could not confirm your message to ${recipient} (send ${record.sendId}) ` +
      `(${(record.unaccountedReason ?? 'timeout').replaceAll('_', ' ')}) — it may still have landed, ` +
      `so sending it again may deliver it twice. ${resend}`
    );
  return (
    `Ferretry could not deliver your message to ${recipient} (send ${record.sendId}): it was not delivered ` +
    `(${(record.unaccountedReason ?? 'not_delivered').replaceAll('_', ' ')}) after ${record.attempt ?? 1} attempt(s). ` +
    resend
  );
}
