/** Five consecutive failing calls in ONE turn. Compare bytes as read; never normalise numbers, times, spacing or key order. */
import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';

export const LOOP_REPEATS = 5;
export interface ToolLoop {
  readonly tool: string;
  /** Exact JSON of the tool name and its already-masked input, preserving object order. */
  readonly call: string;
  readonly error: string;
  /** Human-readable error; equality uses the complete structured payload above. */
  readonly errorText: string;
  readonly lastCallId: string;
  readonly atMs: number;
  readonly repeats: number;
  readonly calls: readonly { readonly id: string; readonly atMs: number }[];
}
export interface LoopReading {
  readonly kind: 'unknown' | 'clear' | 'collecting' | 'loop';
  readonly latest?: ToolLoop;
  readonly trace?: readonly string[];
}
export interface LoopExpectation {
  readonly call: string;
  readonly error: string;
  readonly cursor: string;
}
interface Call {
  id: string;
  tool: string;
  call: string;
  atMs: number;
  result?: { error: string; text: string; isError: boolean; atMs: number };
}

/** A fresh, readable tail only. A user input, including a new queued turn, resets the run. */
export function inspectToolLoop(
  events: readonly TranscriptEvent[],
  sinceMs: number,
  nowMs: number,
  afterMs = -Infinity,
  expected?: LoopExpectation,
): LoopReading {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(nowMs)) return { kind: 'unknown' };
  let calls: Call[] = [];
  const pending = new Map<string, Call>();
  const trace: string[] = [];
  let reached = expected === undefined;
  for (const event of events) {
    if (event.kind === 'message') {
      if (event.role === 'user') {
        calls = [];
        pending.clear();
      }
      continue;
    }
    const stamp = event.timestamp === undefined ? NaN : Date.parse(event.timestamp);
    if (!Number.isFinite(stamp) || stamp > nowMs) return { kind: 'unknown' };
    if (stamp < sinceMs) continue;
    if (clipped(event.kind === 'tool-call' ? event.call.input : [event.result.text, event.result.content]))
      return { kind: 'unknown' };
    if (event.kind === 'tool-call') {
      if (event.role !== 'assistant' || pending.has(event.call.id)) return { kind: 'unknown' };
      const call: Call = {
        id: event.call.id,
        tool: event.call.name,
        call: JSON.stringify([event.call.name, event.call.input]),
        atMs: stamp,
      };
      if (event.call.id === expected?.cursor) reached = true;
      if (expected !== undefined && reached && call.call !== expected.call) return { kind: 'clear' };
      trace.push(call.id);
      calls.push(call);
      pending.set(call.id, call);
    } else {
      if (event.role !== 'tool') return { kind: 'unknown' };
      const call = pending.get(event.result.callId);
      // The tail may begin with the result of an older call. It contributes no call to the run.
      if (call === undefined) continue;
      if (call.result !== undefined || stamp < call.atMs) return { kind: 'unknown' };
      if (
        expected !== undefined &&
        reached &&
        (!event.result.isError || JSON.stringify([event.result.text, event.result.content]) !== expected.error)
      )
        return { kind: 'clear' };
      call.result = {
        error: JSON.stringify([event.result.text, event.result.content]),
        text: event.result.text ?? JSON.stringify(event.result.content),
        isError: event.result.isError,
        atMs: stamp,
      };
    }
  }
  if (!reached) return { kind: 'unknown' };
  calls = calls.filter(call => call.atMs > afterMs && (call.result === undefined || call.result.atMs > afterMs));
  const last = calls.at(-1);
  if (last === undefined) return { kind: 'collecting', trace };
  if (last.result === undefined) return { kind: 'collecting', trace };
  if (nowMs - last.result.atMs > 60000) return { kind: 'unknown' };
  if (!last.result.isError) return { kind: 'clear' };
  let repeats = 0;
  for (let i = calls.length - 1; i >= 0; i--) {
    const call = calls[i]!;
    if (call.call !== last.call || call.result?.isError !== true || call.result.error !== last.result.error) break;
    repeats++;
  }
  const latest: ToolLoop = {
    tool: last.tool,
    call: last.call,
    error: last.result.error,
    errorText: last.result.text,
    lastCallId: last.id,
    atMs: last.result.atMs,
    repeats,
    calls: calls.slice(calls.length - repeats).map(call => ({ id: call.id, atMs: call.atMs })),
  };
  return { kind: repeats >= LOOP_REPEATS ? 'loop' : 'collecting', latest, trace };
}

/** Known whole-value omission markers: a shared prefix cannot prove equality of the original value. */
function clipped(value: unknown): boolean {
  return /\[truncated: \d+ more characters\]|\[base64 data: \d+ bytes at byte \d+ of the transcript\]|Warning: truncated output|\d+ (?:characters|tokens) truncated|\[(?:output |input |error )?(?:truncated|clipped)\]/i.test(
    JSON.stringify(value),
  );
}
