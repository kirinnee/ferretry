// Ported from anomalyco/opencode@36ba068fa066832bbbd360480558bbfedcbaf25f:packages/core/src/session/compaction.ts:127-176,760-815,1070-1190 and recent-text.ts:12-90 — MIT, Copyright (c) 2025 opencode. Changes: the latest real user message is kept verbatim in a <current-request> block when the kept tail starts after it (a mid-turn compaction would otherwise leave the turn's brief only as a summary bullet); works on the strict mode's own message model; the request is always sent as text (the unchanged-request cache path and native compaction are not ported).
import { CLEARED_OUTPUT } from '../prune.ts';
import { estimateTokens, type Message } from '../model.ts';

/** Characters kept, from the start and end, of a cut tool input, tool output, or user message. */
const TRANSCRIPT_CLIP = 2_000;
/** Tool output in the recent part of a summary is cut to this many characters. */
const RECENT_TOOL_OUTPUT_MAX_CHARS = 1_250;

/**
 * How far one exchange of a summary transcript is shortened, in the order the levels apply: whole; tool outputs cut;
 * tool outputs left out and tool inputs cut; only the user's text, cut; omitted.
 */
const OUTPUTS_CLIPPED = 1;
const OUTPUTS_REMOVED = 2;
const USER_ONLY = 3;
const OMITTED = 4;
const TRANSCRIPT_LEVELS: readonly number[] = [0, OUTPUTS_CLIPPED, OUTPUTS_REMOVED, USER_ONLY, OMITTED];

/** `value` cut to `TRANSCRIPT_CLIP` characters from its start and end, never splitting a surrogate pair. */
const clip = (value: string): string => {
  if (value.length <= TRANSCRIPT_CLIP) return value;
  const chars = Array.from(value);
  if (chars.length <= TRANSCRIPT_CLIP) return value;
  const half = TRANSCRIPT_CLIP / 2;
  const omitted = chars.length - TRANSCRIPT_CLIP;
  return `${chars.slice(0, half).join('')}\n[… ${omitted} characters omitted …]\n${chars.slice(-half).join('')}`;
};

/** `recent-text.ts` `truncateToolOutput`: the first 1 250 code points, then `[truncated]`. */
const truncateToolOutput = (value: string): string => {
  if (value.length <= RECENT_TOOL_OUTPUT_MAX_CHARS) return value;
  let end = 0;
  let kept = 0;
  for (const char of value) {
    if (kept === RECENT_TOOL_OUTPUT_MAX_CHARS) break;
    end += char.length;
    kept++;
  }
  return end === value.length ? value : `${value.slice(0, end)}\n[truncated]`;
};

const inputText = (input: unknown): string => (typeof input === 'string' ? input : (JSON.stringify(input) ?? ''));

/** The text a user part contributes; reminders (synthetic) and ignored parts never enter a summary. */
const userText = (message: Message): string =>
  message.parts
    .flatMap(part =>
      part.type === 'text' && part.synthetic !== true && part.ignored !== true && part.text ? [part.text] : [],
    )
    .join('\n');

const outputText = (state: { readonly output: string; readonly compactedAt?: number }): string =>
  state.compactedAt !== undefined ? CLEARED_OUTPUT : state.output;

/**
 * One message as the recent, verbatim part of a summary shows it (`messageToText`). Empty for messages that part
 * leaves out: a checkpoint (handled as the previous summary) and anything with no text.
 */
const messageToText = (message: Message): string => {
  if (message.checkpoint !== undefined) return '';
  if (message.role === 'user') {
    const text = userText(message);
    return text ? `[User]: ${text}` : '';
  }
  return message.parts
    .flatMap((part): string[] => {
      if (part.type === 'text') return part.text ? [`[Assistant]: ${part.text}`] : [];
      // Providers return summaries of the real reasoning; written out as text it can read like an extraction attempt.
      if (part.type === 'reasoning') return [];
      const call = `[Assistant tool call]: ${part.tool}(${inputText(part.input)})`;
      if (part.state.status === 'completed')
        return [call, `[Tool result]: ${truncateToolOutput(outputText(part.state))}`];
      if (part.state.status === 'error') return [call, `[Tool error]: ${part.state.error}`];
      return [call];
    })
    .join('\n');
};

/** One message as transcript lines at a shortening level. Empty for what that level leaves out. */
const flattenMessage = (message: Message, level: number): string => {
  if (message.checkpoint !== undefined || level === OMITTED) return '';
  if (level >= USER_ONLY && message.role !== 'user') return '';
  if (message.role === 'user') {
    const text = userText(message);
    if (!text) return '';
    return `[User]: ${level >= USER_ONLY ? clip(text) : text}`;
  }
  return message.parts
    .flatMap((part): string[] => {
      if (part.type === 'reasoning') return [];
      if (part.type === 'text') return part.text ? [`[Assistant]: ${part.text}`] : [];
      const input = inputText(part.input);
      const call = `[Assistant tool call]: ${part.tool}(${level >= OUTPUTS_REMOVED ? clip(input) : input})`;
      if (part.state.status === 'error') {
        return [
          call,
          level >= OUTPUTS_REMOVED
            ? '[Tool error omitted]'
            : `[Tool error]: ${level >= OUTPUTS_CLIPPED ? clip(part.state.error) : part.state.error}`,
        ];
      }
      if (part.state.status !== 'completed') return [call];
      if (level >= OUTPUTS_REMOVED) return [call, '[Tool result omitted]'];
      const output = outputText(part.state);
      return [call, `[Tool result]: ${level >= OUTPUTS_CLIPPED ? clip(output) : output}`];
    })
    .join('\n');
};

// ---- Which messages stay verbatim beside the summary -------------------------------------------------------------

/** The oldest index whose suffix still fits `budget` (upstream `oldestToDrop`). */
const oldestToDrop = <T>(items: readonly T[], size: (item: T) => number, budget: number): number => {
  let total = 0;
  let start = items.length;
  while (start > 0) {
    const item = items[start - 1];
    if (item === undefined) break;
    const next = total + size(item);
    if (next > budget) break;
    total = next;
    start--;
  }
  return start;
};

export interface Split {
  /** The id of the first message kept verbatim beside the summary; undefined when nothing is kept. */
  readonly keepId: string | undefined;
}

/**
 * The newest messages within `keep` tokens, from `keepId` on, stay verbatim beside the summary. Undefined when there
 * is nothing to compact (no message with text).
 */
export const splitConversation = (messages: readonly Message[], keep: number): Split | undefined => {
  const entries = messages.flatMap(message => {
    const text = messageToText(message);
    return text ? [{ message, text }] : [];
  });
  if (entries.length === 0) return undefined;

  const previous = messages[0]?.checkpoint;
  // One token more per message covers the separator and rounding. A newest message larger than `keep` alone is
  // summarized with the rest.
  let start = oldestToDrop(entries, entry => estimateTokens(entry.text) + 1, keep);
  if (start === 0) {
    // Everything fits: keep only the latest exchange rather than duplicating the whole conversation beside the summary.
    const latestUser = entries.findLastIndex(entry => entry.message.role === 'user');
    if (latestUser > 0) start = latestUser;
    // One exchange, nothing older: summarize it all and keep nothing, unless a previous summary already kept recent
    // text, in which case keep everything and summarize only the summary before it.
    else start = previous?.recent ? 0 : entries.length;
  }
  return { keepId: entries[start]?.message.id };
};

const CURRENT_REQUEST_OPEN = '<current-request>\n';
const CURRENT_REQUEST_CLOSE = '\n</current-request>';

/** The text of a `<current-request>` block that starts a previous checkpoint's recent text, or undefined. */
const pinnedRequest = (recent: string): string | undefined =>
  recent.startsWith(CURRENT_REQUEST_OPEN)
    ? /^<current-request>\n([\s\S]*?)\n<\/current-request>(?=\n\n|$)/u.exec(recent)?.[1]
    : undefined;

/**
 * The user's request the conversation is working on, verbatim: the latest real (non-checkpoint, non-reminder) user
 * message, or, when there is none after a previous checkpoint, the request that checkpoint pinned. `undefined` when
 * it is inside the part kept verbatim anyway (from `keepId` on) or there is no request at all.
 */
const currentRequest = (messages: readonly Message[], keepId: string | undefined): string | undefined => {
  const latest = messages.findLastIndex(
    message => message.role === 'user' && message.checkpoint === undefined && userText(message) !== '',
  );
  const keptFrom = keepId === undefined ? messages.length : messages.findIndex(message => message.id === keepId);
  if (latest >= 0) {
    const message = messages[latest];
    return message === undefined || (keptFrom >= 0 && latest >= keptFrom) ? undefined : userText(message);
  }
  const previous = messages[0]?.checkpoint;
  return previous === undefined ? undefined : pinnedRequest(previous.recent);
};

/**
 * The recent text a checkpoint keeps: every message from `keepId` on, joined as upstream's `messageToText` shows. When
 * the kept part starts after the latest user request (a long agentic turn is all tool steps), that request leads it
 * in full inside a `<current-request>` block, so the work in progress never survives only as a summary bullet.
 */
export const recentText = (messages: readonly Message[], keepId: string | undefined): string => {
  const index = keepId === undefined ? -1 : messages.findIndex(message => message.id === keepId);
  const kept = index < 0 ? '' : messages.slice(index).map(messageToText).filter(Boolean).join('\n\n');
  const request = currentRequest(messages, index < 0 ? undefined : keepId);
  if (request === undefined) return kept;
  const block = `${CURRENT_REQUEST_OPEN}${request}${CURRENT_REQUEST_CLOSE}`;
  return kept ? `${block}\n\n${kept}` : block;
};

// ---- The transcript sent to the summarising model ----------------------------------------------------------------

export interface FlattenResult {
  /** The checkpoint text of the previous compaction (summary only), or '' when there is none. */
  readonly lead: string;
  /** The conversation since, shortened until it fits; leading note of omitted exchanges included. */
  readonly transcript: string;
  readonly omitted: number;
}

const note = (omitted: number): string =>
  omitted ? `[${omitted} older ${omitted === 1 ? 'exchange' : 'exchanges'} omitted]\n\n` : '';
const size = (text: string): number => (text ? estimateTokens(text) + 1 : 0);

/**
 * The conversation after any previous checkpoint as ONE text transcript, shortened oldest first, one level at a time,
 * until it fits `room` tokens: every exchange reaches a level before any reaches the next, so detail is lost from
 * the oldest history first and whole exchanges are omitted only as a last resort. The newest exchange is never
 * omitted. A previous summary stays in front as the `lead`; its verbatim recent part becomes the oldest exchange.
 * Undefined when the transcript cannot fit even so, or holds nothing.
 *
 * `room` is the budget AFTER the caller has taken out everything else in the request (system, lead, prompt).
 */
export const flattenAndDropOldest = (messages: readonly Message[], room: number): FlattenResult | undefined => {
  const previous = messages[0]?.checkpoint;
  const since = previous === undefined ? messages : messages.slice(1);

  const exchanges: string[][] = [
    ...(previous?.recent ? [TRANSCRIPT_LEVELS.map(level => (level === OMITTED ? '' : previous.recent))] : []),
    ...since
      .reduce<Message[][]>((groups, message) => {
        if (message.role === 'user' || groups.length === 0) groups.push([message]);
        else groups[groups.length - 1]?.push(message);
        return groups;
      }, [])
      .map(group =>
        TRANSCRIPT_LEVELS.map(level =>
          group
            .map(message => flattenMessage(message, level))
            .filter(Boolean)
            .join('\n'),
        ),
      )
      .filter(renders => renders[0]),
  ];
  if (exchanges.length === 0) return undefined;

  const lead = previous === undefined ? '' : previous.summary;
  const available = room - estimateTokens(note(exchanges.length));
  const levels = exchanges.map(() => 0);
  let total = exchanges.reduce((sum, renders) => sum + size(renders[0] ?? ''), 0);
  const newest = exchanges.length - 1;
  for (const level of TRANSCRIPT_LEVELS.slice(1)) {
    for (let index = 0; index < exchanges.length && total > available; index++) {
      const renders = exchanges[index];
      if (renders === undefined) continue;
      // The newest exchange is what the summary most needs; it is shortened but never left out.
      if (index === newest && !renders[level]) continue;
      total += size(renders[level] ?? '') - size(renders[levels[index] ?? 0] ?? '');
      levels[index] = level;
    }
  }
  if (total > available) return undefined;

  const omitted = levels.filter((level, index) => !exchanges[index]?.[level]).length;
  const text = exchanges
    .map((renders, index) => renders[levels[index] ?? 0] ?? '')
    .filter(Boolean)
    .join('\n\n');
  return { lead, transcript: note(omitted) + text, omitted };
};
