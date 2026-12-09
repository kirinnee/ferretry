import type { ToolContext, ToolHost } from '../../contract/index.ts';

/** Strict mode's tools (read, write, edit, apply_patch, grep, glob, bash, todowrite, webfetch, skill). Built by the strict-tools PR (D). */
export function strictTools(_ctx: ToolContext): ToolHost {
  throw new Error('not built yet');
}
