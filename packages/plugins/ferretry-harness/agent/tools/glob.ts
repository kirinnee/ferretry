// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/glob.ts — MIT,
// Copyright (c) 2025 opencode. Changes: Effect/permission code removed; the search folder goes through the read fence;
// the engine is ./search (ripgrep, or a declared fallback).
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { type Tool, defineTool } from './define';
import DESCRIPTION from './descriptions/glob.txt' with { type: 'text' };
import { ToolError } from './errors';
import type { Fence } from './fence';
import type { Searcher } from './search';
import type { Spill } from './truncate';

const schema = z.object({
  pattern: z.string().describe('The glob pattern to match files against'),
  path: z
    .string()
    .optional()
    .describe(
      `The directory to search in. If not specified, the current working directory will be used. IMPORTANT: Omit this field to use the default directory. DO NOT enter "undefined" or "null" - simply omit it for the default behavior. Must be a valid directory path if provided.`,
    ),
});

const LIMIT = 100;

export function globTool(fence: Fence, searcher: Searcher, spill: Spill): Tool {
  return defineTool(
    {
      name: 'glob',
      kind: 'search',
      description: DESCRIPTION,
      schema,
      async run(params, signal) {
        const { display, real } = await fence.resolveRead(params.path ?? fence.cwd);
        const info = await stat(real).catch(() => undefined);
        if (info && !info.isDirectory()) throw new ToolError(`glob path must be a directory: ${display}`);
        if (!info) throw new ToolError(`Directory not found: ${display}`);

        const files = await searcher.glob(real, params.pattern, LIMIT, signal);
        const truncated = files.length === LIMIT;
        const output: string[] = [];
        if (files.length === 0) output.push('No files found');
        if (files.length > 0) {
          output.push(...files.map(file => resolve(display, file)));
          if (truncated) {
            output.push('');
            output.push(
              `(Results are truncated: showing first ${LIMIT} results. Consider using a more specific path or pattern.)`,
            );
          }
        }
        if (searcher.engine === 'fallback')
          output.push('', '(ripgrep is not installed: a simpler matcher was used and .gitignore was not applied.)');
        return output.join('\n');
      },
    },
    spill,
  );
}
