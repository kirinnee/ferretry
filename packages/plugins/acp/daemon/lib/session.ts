import { createHash } from 'node:crypto';
import type { RunnerLook, RunnerPaneObservation } from '@ferretry/core-ferrets/contract';
import {
  type AcpRecord,
  type AppRef,
  MAX_TOOL_PAYLOAD,
  RESTART_CUT_OFF,
  type SessionUpdate,
} from '../../contract/index.ts';
import type { CompactionMeta } from './meta.ts';
import type { HeldRequest } from './permission.ts';
import { counted } from './count.ts';

/**
 * ONE ACP SESSION'S STATE, AS A PURE FOLD. Every fact the turn watch, the live readout and the send path read off a
 * tmux screen is here synthesized from what the agent said instead: `reduce` takes the view and one event and answers the
 * next view and the transcript records that event COMMITTED. No clock, no I/O, no hidden state.
 */
export interface SessionView {
  /** `busy`: a prompt is in flight. `exited`: the child is gone. */
  readonly phase: 'idle' | 'busy' | 'exited';
  /** The last tool's title, for the readout's status line. */
  readonly tool: string | undefined;
  /** A moving number: every event that changes what a look would see bumps it. */
  readonly generation: number;
  /** Message or thought chunks not yet committed: one record per message, written when the message ends. */
  readonly merging:
    | {
        readonly kind: 'assistant' | 'thought';
        readonly text: string;
        readonly seq: number | undefined;
        /** The `generation` this block began at: fixed while it grows (`seq` is the LAST chunk's and moves), so it names the block. */
        readonly started: number;
      }
    | undefined;
}

export const FRESH_VIEW: SessionView = { phase: 'idle', tool: undefined, generation: 0, merging: undefined };

export type SessionEvent =
  /** A prompt is on its way: the ferret is busy from here, and nothing is recorded until the agent has been handed it. */
  | { readonly t: 'prompt-begun'; readonly at: string }
  /** The prompt was written to the agent. Its `user` record is what proves the message arrived, so it is never written before. */
  | { readonly t: 'prompt-sent'; readonly text: string; readonly at: string }
  | {
      readonly t: 'update';
      readonly update: SessionUpdate;
      readonly at: string;
      /** The update's position in the agent's session (`_meta["ferretry.dev"].seq`), stamped on every record it commits. */
      readonly seq?: number;
      /** An MCP App the tool call produced: one more record, beside the tool's own. */
      readonly app?: AppRef;
    }
  | { readonly t: 'compaction'; readonly at: string; readonly seq?: number; readonly compaction: CompactionMeta }
  | {
      readonly t: 'prompt-ended';
      readonly at: string;
      readonly stopReason?: string;
      readonly cause?: 'agent-error' | 'agent-exited';
      readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number };
    }
  | { readonly t: 'asked'; readonly at: string; readonly tool: string; readonly labels: readonly string[] }
  | { readonly t: 'chose'; readonly at: string; readonly tool: string; readonly label: string; readonly auto: boolean }
  | { readonly t: 'exited'; readonly at: string }
  /** A line of the agent that makes no record of its own (a request that was refused, cancelled or only joined a line) still ends the message being merged. */
  | { readonly t: 'closed'; readonly at: string }
  | { readonly t: 'error'; readonly at: string; readonly message: string };

/** A tool's input or output as one bounded string. */
export function payload(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return text.length <= MAX_TOOL_PAYLOAD ? text : `${text.slice(0, MAX_TOOL_PAYLOAD)}…[truncated]`;
}

/** The `seq` member of a record, absent when the agent numbered nothing (so such a record is byte-for-byte what it always was). */
const stamp = (seq: number | undefined): { seq?: number } => (seq === undefined ? {} : { seq });

/**
 * The merged message as ONE record, whatever its length: it is masked whole (by the runner's scrubber and then by the Vault) and
 * only THEN cut into the records a file holds (`TranscriptFiles`), so a secret across the cut is redacted, not left in two halves.
 */
const flush = (view: SessionView, at: string): readonly AcpRecord[] =>
  view.merging === undefined || view.merging.text === ''
    ? []
    : [{ v: 1, at, kind: view.merging.kind, text: view.merging.text, ...stamp(view.merging.seq) }];

const bump = (view: SessionView, change: Partial<SessionView>): SessionView => ({
  ...view,
  ...change,
  generation: view.generation + 1,
});

/** The record of an MCP App a tool call named: the same `seq` as the tool record beside it (one update, one position). */
const appRecords = (event: Extract<SessionEvent, { t: 'update' }>, id: string): readonly AcpRecord[] =>
  event.app === undefined ? [] : [{ v: 1, at: event.at, kind: 'app', ...stamp(event.seq), id, app: event.app }];

export function reduce(view: SessionView, event: SessionEvent): { view: SessionView; records: readonly AcpRecord[] } {
  const settled = flush(view, event.at);
  const closed = view.merging === undefined ? view : { ...view, merging: undefined };
  switch (event.t) {
    case 'prompt-begun':
      return { view: bump(closed, { phase: 'busy', tool: undefined }), records: settled };
    case 'prompt-sent':
      return {
        view: bump(closed, { phase: 'busy', tool: undefined }),
        records: [
          ...settled,
          { v: 1, at: event.at, kind: 'user', text: event.text },
          { v: 1, at: event.at, kind: 'turn', state: 'started' },
        ],
      };
    case 'update': {
      const { update } = event;
      if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
        const kind = update.sessionUpdate === 'agent_message_chunk' ? 'assistant' : 'thought';
        const same = view.merging?.kind === kind;
        return {
          view: bump(same ? view : closed, {
            // A merged message is as far along as its LAST chunk: a resume re-sends nothing the record already holds.
            merging: {
              kind,
              text: (same ? view.merging?.text : '') + update.content.text,
              seq: event.seq,
              // The generation this very event produces (`bump` adds one): a continuing block keeps the one it began at.
              started: (same ? view.merging?.started : undefined) ?? view.generation + 1,
            },
          }),
          records: same ? [] : settled,
        };
      }
      if (update.sessionUpdate === 'tool_call')
        return {
          view: bump(closed, { tool: update.title ?? update.kind ?? closed.tool }),
          records: [
            ...settled,
            {
              v: 1,
              at: event.at,
              kind: 'tool',
              ...stamp(event.seq),
              id: update.toolCallId,
              ...(update.title === undefined ? {} : { title: update.title }),
              ...(update.kind === undefined ? {} : { tool: update.kind }),
              ...(update.status === undefined ? {} : { status: update.status }),
              ...(payload(update.rawInput) === undefined ? {} : { input: payload(update.rawInput) as string }),
            },
            ...appRecords(event, update.toolCallId),
          ],
        };
      if (update.sessionUpdate === 'tool_call_update')
        return {
          view: bump(closed, { tool: update.title ?? closed.tool }),
          records: [
            ...settled,
            {
              v: 1,
              at: event.at,
              kind: 'tool-update',
              ...stamp(event.seq),
              id: update.toolCallId,
              ...(update.status === undefined ? {} : { status: update.status }),
              ...(payload(update.rawOutput) === undefined ? {} : { output: payload(update.rawOutput) as string }),
            },
            ...appRecords(event, update.toolCallId),
          ],
        };
      // usage_update
      return {
        view: closed,
        records: [
          ...settled,
          {
            v: 1,
            at: event.at,
            kind: 'usage',
            ...stamp(event.seq),
            used: counted(update.used),
            size: counted(update.size),
          },
        ],
      };
    }
    case 'compaction':
      return {
        view: bump(closed, {}),
        records: [
          ...settled,
          {
            v: 1,
            at: event.at,
            kind: 'compaction',
            ...stamp(event.seq),
            trigger: event.compaction.trigger,
            ...(event.compaction.tokensBefore === undefined
              ? {}
              : { tokensBefore: counted(event.compaction.tokensBefore) }),
            ...(event.compaction.tokensAfter === undefined
              ? {}
              : { tokensAfter: counted(event.compaction.tokensAfter) }),
          },
        ],
      };
    case 'prompt-ended':
      return {
        view: bump(closed, { phase: closed.phase === 'exited' ? 'exited' : 'idle', tool: undefined }),
        records: [
          ...settled,
          ...(event.usage === undefined
            ? []
            : [{ v: 1 as const, at: event.at, kind: 'usage' as const, ...event.usage }]),
          {
            v: 1,
            at: event.at,
            kind: 'turn',
            state: event.stopReason === undefined || event.stopReason === 'cancelled' ? 'aborted' : 'completed',
            ...(event.stopReason === undefined ? {} : { stopReason: event.stopReason }),
            ...(event.cause === undefined ? {} : { cause: event.cause }),
          },
        ],
      };
    case 'asked':
      return {
        view: bump(closed, {}),
        records: [...settled, { v: 1, at: event.at, kind: 'permission', tool: event.tool, asked: [...event.labels] }],
      };
    case 'chose':
      return {
        view: bump(closed, {}),
        records: [
          ...settled,
          {
            v: 1,
            at: event.at,
            kind: 'permission',
            tool: event.tool,
            asked: [],
            chose: event.label,
            ...(event.auto ? { auto: true as const } : {}),
          },
        ],
      };
    case 'error':
      return { view: closed, records: [...settled, { v: 1, at: event.at, kind: 'error', message: event.message }] };
    case 'exited':
      return { view: bump(closed, { phase: 'exited' }), records: settled };
    case 'closed':
      return { view: closed, records: settled };
  }
}

const digest = (parts: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);

/** What one look at a live session shows: the same facts a tmux screen gave, from the protocol. */
export function lookOf(
  view: SessionView,
  held: HeldRequest | undefined,
  mask: (text: string) => string,
  /** Why the conversation log is not being written, when it is not: said in the status, ahead of the tool's title. */
  logFailure?: string,
): RunnerLook {
  return {
    frame: digest([view.phase, view.generation, held?.requestId, logFailure]),
    working: view.phase === 'busy' && held === undefined,
    atPrompt: view.phase === 'idle' && held === undefined,
    permission: held !== undefined,
    ...(held === undefined ? {} : { request: held.view }),
    ...(logFailure !== undefined
      ? { status: `conversation log not written: ${logFailure}` }
      : view.tool === undefined
        ? {}
        : { status: mask(view.tool) }),
  };
}

/** What one observation of a session shows to a send. There is no composer: no draft, no typing, no form. */
export function observationOf(
  view: SessionView,
  held: HeldRequest | undefined,
  mask: (text: string) => string,
): RunnerPaneObservation {
  const alive = view.phase !== 'exited';
  return {
    alive,
    dead: !alive,
    promptReady: view.phase === 'idle' && held === undefined,
    activeWork: view.phase === 'busy',
    ...(held === undefined ? {} : { blockingPrompt: mask(`Allow ${held.toolTitle}?`) }),
  };
}

/**
 * Whether the transcript ENDS with a turn a daemon restart cut off: that turn's `aborted` record, with nothing of a later turn (a
 * prompt, or a turn that started or ended) written since. Answers the one sentence that is said for it; a transcript with no such
 * tail, or one whose cut-off turn a later turn followed, says nothing.
 */
export const interruptedIn = (records: readonly AcpRecord[]): string | undefined => {
  for (let at = records.length - 1; at >= 0; at -= 1) {
    const record = records[at] as AcpRecord;
    if (record.kind === 'turn' && record.state === 'aborted' && record.cause === 'daemon-restart')
      return RESTART_CUT_OFF;
    if (record.kind === 'user' || record.kind === 'turn') return undefined;
  }
  return undefined;
};
