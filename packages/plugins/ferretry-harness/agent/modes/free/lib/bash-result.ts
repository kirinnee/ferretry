// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (tool_bash) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript; the output is passed in, not read.
import { truncateMiddle } from './truncate.ts';

export const TOOL_OUTPUT_MAX_CHARS = 40_000;

export interface BashOutcome {
  /** The decoded output file without the leading `$ <command>` line. */
  readonly text: string;
  readonly exitCode: number;
  readonly killed: boolean;
  readonly timeoutS: number;
  readonly seconds: number;
  readonly outputPath: string;
}

/** The text the model sees for one bash call: output cut in the middle at the limit, then the closing exit line. */
export function formatBashResult(o: BashOutcome, limit: number = TOOL_OUTPUT_MAX_CHARS): string {
  const shown = truncateMiddle(o.text, limit || TOOL_OUTPUT_MAX_CHARS, o.outputPath);
  const tail = o.killed ? `[killed after ${o.timeoutS}s timeout]` : `[exit ${o.exitCode}, ${o.seconds.toFixed(1)}s]`;
  return (shown.trim() ? `${shown.replace(/\n+$/, '')}\n` : '') + tail;
}

/** The output file starts with the command it ran; the result does not repeat it. */
export function withoutCommandEcho(text: string, command: string): string {
  const prefix = `$ ${command}\n`;
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}
