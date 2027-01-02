import type { AutomaticSource, HandoffPointer } from '@ferretry/core-mailbox/contract';
import type { TranscriptImageMarker } from '../../contract/index.ts';
import type { SessionStatus } from '@ferretry/core-ferrets/contract';
import type { LedgerBlockPlacement } from './ledger-placement.ts';
import type { SentMessage } from './peer-delivery.ts';
import type { PeerFrom } from './peer-message.ts';
import type { LedgerSendRecord } from './send-ledger.ts';
import type { SlashCommand } from '@ferretry/app';
import type { SystemBlockInfo } from './system-blocks.ts';
import type { AppRef } from '@ferretry/plugin-acp/contract';
import type { ToolResultData, ToolUseData } from './tool-extract.ts';

/**
 * One tool invocation as the transcript shows it: the use, its result when one
 * came back, and the key that keeps a live run's rows stable.
 *
 * A result whose `use` never arrived is not dropped — it is marked
 * `orphanResult` and still shown, because a run that silently loses a row reads
 * as a tool that never ran.
 */
export interface ToolCall {
  readonly rest?: string;
  readonly key: string;
  readonly use: ToolUseData;
  readonly result?: ToolResultData;
  /** ISO instant the call started; drives the running tool's elapsed label. */
  readonly ts?: string;
  readonly orphanResult?: boolean;
  /** The MCP App this call's result named (`[fy-app …]`, `wire-app-marker.ts`): mounted under the row when apps are shown. */
  readonly app?: AppRef;
  /** The ACP call id a Ferretry harness named this call by (`[fy-call …]`): what an app pairs with. */
  readonly callId?: string;
}

/**
 * How a terminal send (cancelled, or given up on) is drawn: `fresh` is the whole bubble just after it
 * settled, `slim` the one-line note it folds to, `expanded` the whole bubble because the reader opened it.
 */
export type SettledForm = 'fresh' | 'slim' | 'expanded';

/** A browser-safe, display-only transcript row. Content remains daemon-owned. */
export interface TranscriptEntry {
  readonly id: string;
  /** The log version of a real row; ledger and live-draft rows have none. */
  readonly version?: { readonly epoch: number; readonly seq: number };
  /** Which source file the offsets name, including after a harness/login change. */
  readonly sourceIdentity?: string;
  /** A bounded log message whose remaining words are fetched when drawn. */
  readonly rest?: string;
  /**
   * The ids of the log records this row stands for, in order: one for a plain row, each record a tool run draws for a tool row.
   * A search hit names a record id; the chat finds its row by it (`data-transcript-records`).
   */
  readonly records?: readonly string[];
  /**
   * The byte of the session's transcript the row's first record begins at, when the daemon said
   * (the log row’s source.offset): where a message menu's file actions point.
   */
  readonly offset?: number;
  /**
   * The other bytes this row stands for, in order: each record a tool run draws.
   */
  readonly alsoAt?: readonly number[];
  /** `system` is Ferretry speaking INTO the session (a send that did not arrive), or — with `event` — the
   *  harness's own event typed into the user channel; `notice` is daemon bookkeeping, shown only as an alert. */
  readonly kind: 'user' | 'assistant' | 'tool' | 'command' | 'notice' | 'system' | 'ledger';
  readonly text: string;
  /** On a `system` row that Ferretry typed itself: what follows its first paragraph is for the agent and stands behind Show. A note of the agent's own program has none and is read whole. */
  readonly notice?: true;
  readonly at?: number;
  readonly label?: string;
  /** Consecutive tool calls this row stands for. A `tool` row carrying calls
   *  renders as the collapsed tool group instead of a text line. */
  readonly tools?: readonly ToolCall[];
  /** The slash command a `command` row stands for: `/model opus[1m] → Set model to …`. */
  readonly command?: SlashCommand;
  /** The durable send attempt a `ledger` row stands for — an attempt the loaded
   *  transcript carries no proof row for, shown so it cannot go quiet. */
  readonly ledger?: LedgerSendRecord;
  /** Where that attempt sits relative to the loaded transcript. */
  readonly placement?: LedgerBlockPlacement;
  /** Present on a `ledger` row whose send is terminal: it sits in the timeline at its send time, not under it. */
  readonly settled?: SettledForm;
  /** The delivered send a `user` row IS, so the row can wear its chip. */
  readonly send?: LedgerSendRecord;
  /** The agent a `user` row came from, when another session sent it rather than the person. */
  readonly peer?: PeerFrom;
  /** Where a `user` row comes from when nobody typed it: a script's message, its first line taken off `text`. */
  readonly automatic?: AutomaticSource;
  /** The hand-off document a `user` row points at: the person's message is in that file, and `text`
   *  is only the pointer the agent was typed. */
  readonly handoff?: HandoffPointer;
  /** The message a ferret SENT, when this row is the `send` it ran rather than an ordinary tool group. */
  readonly sent?: SentMessage;
  /** The harness event a `system` row stands for: a background task finishing, an interrupt, a reminder.
   *  It arrived as a user record, but nobody typed it, so it is never the reader's own message. */
  readonly event?: SystemBlockInfo;
  /** The images this row shows — a pasted screenshot or a generated picture the log named by marker. A row
   *  with images and no `text` is the picture alone. */
  readonly images?: readonly TranscriptImageMarker[];
  /** A failure the reader must see. A notice without it is daemon bookkeeping and is never shown. */
  readonly alert?: boolean;
  /**
   * The row id of the growing reply draft this message replaced (`draft:<id>`, `reply-draft.ts`). Set on the message that
   * covered a draft, so Voice reads the draft and this message as ONE reply and speaks nothing twice.
   */
  readonly speechId?: string;
  /**
   * A live-draft row that only waits for its message (`reply-draft.ts`): its reply went on to the next block, or the stream dropped
   * under it. It is drawn and never offered to a slot: its text can lack its last words, and a reader would take it for finished.
   */
  readonly awaitsMessage?: true;
}

/**
 * What a row IS on screen across draws: the message that replaced a live draft is the same row as the draft, so it is redrawn in
 * place. A new row instead would show its raw text until it is read, a blink at the end of every reply.
 */
export const screenIdOf = (entry: Pick<TranscriptEntry, 'id' | 'speechId'>): string => entry.speechId ?? entry.id;

/**
 * Is this row left out of the conversation? Every daemon notice except an alert is — "Browser
 * automation stays unavailable" is context, not conversation, and the transcript no longer keeps a
 * "Show details" fold to file it under.
 */
const hiddenFromTranscript = (entry: TranscriptEntry): boolean => entry.kind === 'notice' && entry.alert !== true;

/** One rendered transcript row and the last VISIBLE row before it, which is what its rhythm reads. */
export interface TranscriptItem {
  readonly entry: TranscriptEntry;
  readonly previous?: TranscriptEntry;
  /** An assistant row comes after this one: the agent has handled the turn this message was in. */
  readonly answered?: true;
}

/** The rows a reader sees, in order, each paired with the visible row before it. */
const cachedItems = new WeakMap<TranscriptEntry, TranscriptItem>();
export const transcriptItems = (entries: readonly TranscriptEntry[]): readonly TranscriptItem[] => {
  const items: TranscriptItem[] = [];
  const lastReply = entries.findLastIndex(entry => entry.kind === 'assistant');
  let previous: TranscriptEntry | undefined;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry === undefined || hiddenFromTranscript(entry)) continue;
    const answered = index < lastReply ? true : undefined;
    const held = cachedItems.get(entry);
    const item: TranscriptItem =
      held !== undefined && held.previous === previous && held.answered === answered
        ? held
        : {
            entry,
            ...(previous === undefined ? {} : { previous }),
            ...(answered === undefined ? {} : { answered }),
          };
    cachedItems.set(entry, item);
    items.push(item);
    previous = entry;
  }
  return items;
};

export const isTerminalSessionStatus = (status: SessionStatus): boolean =>
  status === 'completed' || status === 'failed' || status === 'stopped';

/** A pause this long between two assistant messages starts a new run, so the name returns after it. */
const RUN_GAP_MS = 10 * 60 * 1000;

/** Where an assistant text row sits in its run: the first one names the agent, the rest do not. */
export interface AgentRunMark {
  readonly role: 'start' | 'continue';
  /** The last text of its run, which is the one that carries the run's time. */
  readonly end: boolean;
  /** Nothing closed the run yet: the next text of the ferret would join it, and this one would no longer be its last. */
  readonly open?: true;
}

/**
 * Group consecutive assistant output into runs, one mark per assistant text row (`undefined` for every
 * other row). Tool rows fold into the run they sit in without opening or closing it; anything else —
 * the reader's message, a peer, a system row, a command, a send-ledger row, a message this ferret sent,
 * a sub-ferret card — closes it, and so does a gap past `RUN_GAP_MS` between two assistant texts.
 */
const START_END: AgentRunMark = Object.freeze({ role: 'start', end: true });
const START_MORE: AgentRunMark = Object.freeze({ role: 'start', end: false });
const CONTINUE_END: AgentRunMark = Object.freeze({ role: 'continue', end: true });
const CONTINUE_MORE: AgentRunMark = Object.freeze({ role: 'continue', end: false });
const START_OPEN: AgentRunMark = Object.freeze({ role: 'start', end: true, open: true });
const CONTINUE_OPEN: AgentRunMark = Object.freeze({ role: 'continue', end: true, open: true });
export const agentRuns = (items: readonly TranscriptItem[]): readonly (AgentRunMark | undefined)[] => {
  const marks: (AgentRunMark | undefined)[] = [];
  let open: number | undefined;
  let lastAt: number | undefined;
  for (const { entry } of items) {
    if (entry.kind === 'assistant' && entry.sent === undefined) {
      const gapped = lastAt !== undefined && entry.at !== undefined && entry.at - lastAt > RUN_GAP_MS;
      const previousMark = open === undefined || gapped ? undefined : marks[open];
      if (previousMark !== undefined && open !== undefined)
        marks[open] = previousMark.role === 'start' ? START_MORE : CONTINUE_MORE;
      marks.push(previousMark === undefined ? START_END : CONTINUE_END);
      open = marks.length - 1;
      lastAt = entry.at ?? lastAt;
      continue;
    }
    marks.push(undefined);
    if (entry.kind === 'tool' && entry.sent === undefined) continue;
    open = undefined;
    lastAt = undefined;
  }
  if (open !== undefined) marks[open] = marks[open]?.role === 'start' ? START_OPEN : CONTINUE_OPEN;
  return marks;
};
