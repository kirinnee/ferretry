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
/** A Codex shell failure as the rollout writes it: no assistant message id, no error flag, and a chunk id and wall time that differ per call. */
export function codexShell(code: number, output: string, n: number): string {
  return `Chunk ID: ${(0xa1b2c0 + n).toString(16)}\nWall time: 0.0${n}00 seconds\nProcess exited with code ${code}\nOriginal token count: 4\nOutput:\n${output}\n`;
}
export function codexFailures(
  count = 5,
  prefix = 'c',
  command = 'false',
  output = 'boom',
  code = 1,
): TranscriptEvent[] {
  return Array.from({ length: count }, (_, i) => [
    {
      kind: 'tool-call' as const,
      role: 'assistant' as const,
      timestamp: loopIso(LOOP_NOW - 1000 + i),
      call: { id: `${prefix}${i}`, name: 'exec_command', input: { cmd: command } },
    },
    {
      kind: 'tool-result' as const,
      role: 'tool' as const,
      timestamp: loopIso(LOOP_NOW - 999 + i),
      result: {
        callId: `${prefix}${i}`,
        isError: false,
        text: codexShell(code, output, i),
        content: codexShell(code, output, i),
      },
    },
  ]).flat();
}
