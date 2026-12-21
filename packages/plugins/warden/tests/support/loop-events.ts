import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import type { Instant } from '@ferretry/std';
export const LOOP_NOW = Date.parse('2026-12-20T01:00:00Z');
export const loopIso = (n: number) => new Date(n).toISOString() as Instant;
export function failures(count = 5, prefix = 'c', command = 'false', error = 'exit 1'): TranscriptEvent[] {
  return Array.from({ length: count }, (_, i) => [
    {
      kind: 'tool-call' as const,
      role: 'assistant' as const,
      messageId: `message-${prefix}${i}`,
      timestamp: loopIso(LOOP_NOW - 1000 + i),
      call: { id: `${prefix}${i}`, name: 'Bash', input: { command } },
    },
    {
      kind: 'tool-result' as const,
      role: 'tool' as const,
      timestamp: loopIso(LOOP_NOW - 999 + i),
      result: { callId: `${prefix}${i}`, isError: true, text: error, content: error },
    },
  ]).flat();
}
