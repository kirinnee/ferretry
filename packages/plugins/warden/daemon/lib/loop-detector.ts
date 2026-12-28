/** Equality of structured, already masked events. A clipped value is no evidence. */
import { createHash } from 'node:crypto';
import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import type { LoopNote } from '../../contract/loop-state.ts';

interface LoopEvidence {
  readonly firstId: string;
  readonly firstCallId: string;
  readonly cursor: string;
  readonly hash: string;
  readonly step: string;
  readonly count: number;
  readonly since: string;
}
export type LoopReading =
  | { readonly kind: 'unknown' }
  | { readonly kind: 'clear' }
  | { readonly kind: 'loop'; readonly latest: LoopEvidence; readonly continued: boolean; readonly added: number };
interface Call {
  id: string;
  messageId: string;
  name: string;
  input: unknown;
  timestamp: string;
  at: number;
  boundary: number;
  result?: { hash: string; failed: boolean; at: number };
}

export function inspectToolLoop(
  events: readonly TranscriptEvent[],
  sinceMs: number,
  nowMs: number,
  previous?: Pick<LoopNote, 'cursor' | 'hash'>,
): LoopReading {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(nowMs)) return { kind: 'unknown' };
  const calls: Call[] = [];
  const byId = new Map<string, Call>();
  let boundary = 0;
  /** Calls older than `sinceMs` are skipped, and so are their results (a look that begins in the middle of a call): the result is no orphan. */
  const skipped = new Set<string>();
  for (const event of events) {
    if (event.kind === 'message') {
      if (event.role === 'user') boundary++;
      continue;
    }
    const stamp = Date.parse(event.timestamp ?? '');
    if (!Number.isFinite(stamp) || stamp > nowMs) return { kind: 'unknown' };
    if (stamp < sinceMs) {
      if (event.kind === 'tool-call') skipped.add(event.call.id);
      continue;
    }
    if (event.kind === 'tool-result' && skipped.has(event.result.callId)) continue;
    if (clipped(event.kind === 'tool-call' ? event.call.input : [event.result.text, event.result.content]))
      return { kind: 'unknown' };
    if (event.kind === 'tool-call') {
      if (event.role !== 'assistant' || !validId(event.call.id) || !validId(event.messageId) || byId.has(event.call.id))
        return { kind: 'unknown' };
      const call: Call = {
        id: event.call.id,
        messageId: event.messageId!,
        name: event.call.name,
        input: event.call.input,
        timestamp: event.timestamp!,
        at: stamp,
        boundary,
      };
      calls.push(call);
      byId.set(call.id, call);
    } else {
      const call = byId.get(event.result.callId);
      if (event.role !== 'tool' || call === undefined || call.result !== undefined || stamp < call.at)
        return { kind: 'unknown' };
      call.result = {
        hash: createHash('sha256')
          .update(
            JSON.stringify({
              tool: call.name,
              input: call.input,
              text: event.result.text,
              content: event.result.content,
            }),
          )
          .digest('hex'),
        failed: event.result.isError,
        at: stamp,
      };
    }
  }
  if (calls.some(call => call.result === undefined)) return { kind: 'unknown' };
  const cursor = previous === undefined ? undefined : calls.findIndex(call => call.id === previous.cursor);
  if (cursor === -1) return { kind: 'unknown' };
  const last = calls.at(-1);
  if (last === undefined) return previous === undefined ? { kind: 'clear' } : { kind: 'unknown' };
  if (nowMs - last.result!.at > 60000) return { kind: 'unknown' };
  if (!last.result!.failed || last.boundary !== boundary) return { kind: 'clear' };
  let start = calls.length - 1;
  while (start > 0) {
    const before = calls[start - 1]!;
    if (!before.result!.failed || before.result!.hash !== last.result!.hash || before.boundary !== boundary) break;
    start--;
  }
  const count = calls.length - start;
  const continued = cursor !== undefined && cursor >= start && previous!.hash === last.result!.hash;
  if (count < 5 && !continued) return { kind: 'clear' };
  const first = calls[start]!;
  return {
    kind: 'loop',
    continued,
    added: continued ? calls.length - cursor! - 1 : count,
    latest: {
      firstId: first.messageId,
      firstCallId: first.id,
      cursor: last.id,
      hash: last.result!.hash,
      step: `${last.name} ${JSON.stringify(last.input)}`.replace(/\s+/gu, ' ').slice(0, 64),
      count,
      since: first.timestamp,
    },
  };
}
function validId(value: string | undefined): boolean {
  return value !== undefined && value.length > 0 && value.length <= 256;
}
function clipped(value: unknown): boolean {
  return /\[truncated: \d+ more characters\]|\[base64 data: \d+ bytes at byte \d+ of the transcript\]|Warning: truncated output|\d+ (?:characters|tokens) truncated|\[(?:output |input |error )?(?:truncated|clipped)\]/i.test(
    JSON.stringify(value),
  );
}
