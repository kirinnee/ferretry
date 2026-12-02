import { createHash } from 'node:crypto';
import type { RunnerLook, RunnerPaneObservation } from '@ferretry/core-ferrets/contract';
import { type AcpRecord, MAX_TOOL_PAYLOAD, RESTART_CUT_OFF, type SessionUpdate } from '../../contract/index.ts';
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
  readonly merging: { readonly kind: 'assistant' | 'thought'; readonly text: string } | undefined;
}

export const FRESH_VIEW: SessionView = { phase: 'idle', tool: undefined, generation: 0, merging: undefined };

export type SessionEvent =
  | { readonly t: 'prompt-sent'; readonly text: string; readonly at: string }
  | { readonly t: 'update'; readonly update: SessionUpdate; readonly at: string }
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
  | { readonly t: 'error'; readonly at: string; readonly message: string };

/** A tool's input or output as one bounded string. */
export function payload(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return text.length <= MAX_TOOL_PAYLOAD ? text : `${text.slice(0, MAX_TOOL_PAYLOAD)}…[truncated]`;
}

const flush = (view: SessionView, at: string): readonly AcpRecord[] =>
  view.merging === undefined || view.merging.text === ''
    ? []
    : [{ v: 1, at, kind: view.merging.kind, text: view.merging.text }];

const bump = (view: SessionView, change: Partial<SessionView>): SessionView => ({
  ...view,
  ...change,
  generation: view.generation + 1,
});

export function reduce(view: SessionView, event: SessionEvent): { view: SessionView; records: readonly AcpRecord[] } {
  const settled = flush(view, event.at);
  const closed = view.merging === undefined ? view : { ...view, merging: undefined };
  switch (event.t) {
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
            merging: { kind, text: (same ? view.merging?.text : '') + update.content.text },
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
              id: update.toolCallId,
              ...(update.title === undefined ? {} : { title: update.title }),
              ...(update.kind === undefined ? {} : { tool: update.kind }),
              ...(update.status === undefined ? {} : { status: update.status }),
              ...(payload(update.rawInput) === undefined ? {} : { input: payload(update.rawInput) as string }),
            },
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
              id: update.toolCallId,
              ...(update.status === undefined ? {} : { status: update.status }),
              ...(payload(update.rawOutput) === undefined ? {} : { output: payload(update.rawOutput) as string }),
            },
          ],
        };
      // usage_update
      return {
        view: closed,
        records: [
          ...settled,
          { v: 1, at: event.at, kind: 'usage', used: counted(update.used), size: counted(update.size) },
        ],
      };
    }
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
  }
}

const digest = (parts: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);

/** What one look at a live session shows: the same facts a tmux screen gave, from the protocol. */
export function lookOf(view: SessionView, held: HeldRequest | undefined, mask: (text: string) => string): RunnerLook {
  return {
    frame: digest([view.phase, view.generation, held?.requestId]),
    working: view.phase === 'busy' && held === undefined,
    atPrompt: view.phase === 'idle' && held === undefined,
    permission: held !== undefined,
    ...(held === undefined ? {} : { request: held.view }),
    ...(view.tool === undefined ? {} : { status: mask(view.tool) }),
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
