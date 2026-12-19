// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/grep.ts — MIT,
// Copyright (c) 2025 opencode. Changes: Effect/permission code removed; the search path goes through the read fence; a
// file path searches THAT file (upstream searched its whole folder); the engine is ./search.
import { stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { z } from 'zod';
import { type Tool, defineTool } from './define';
import DESCRIPTION from './descriptions/grep.txt' with { type: 'text' };
import { ToolError } from './errors';
import type { Fence } from './fence';
import type { Searcher } from './search';
import type { Spill } from './truncate';

const schema = z.object({
  pattern: z.string().describe('The regex pattern to search for in file contents'),
  path: z.string().optional().describe('The directory to search in. Defaults to the current working directory.'),
  include: z.string().optional().describe('File pattern to include in the search (e.g. "*.js", "*.{ts,tsx}")'),
});

const LIMIT = 100;

export function grepTool(fence: Fence, searcher: Searcher, spill: Spill): Tool {
  return defineTool(
    {
      name: 'grep',
      kind: 'search',
      description: DESCRIPTION,
      schema,
      async run(params, signal) {
        if (!params.pattern) throw new ToolError('pattern is required');
        const { display, real } = await fence.resolveRead(params.path ?? fence.cwd);
        const info = await stat(real).catch(() => undefined);
        if (!info) throw new ToolError(`Path not found: ${display}`);

        const isDirectory = info.isDirectory();
        const rows = await searcher.grep(
          isDirectory ? real : dirname(real),
          {
            pattern: params.pattern,
            include: params.include,
            file: isDirectory ? undefined : basename(real),
            limit: LIMIT,
          },
          signal,
        );
        if (rows.length === 0) return 'No files found';

        const base = isDirectory ? display : dirname(display);
        const truncated = rows.length === LIMIT;
        const output = [`Found ${rows.length} matches${truncated ? ' (more matches available)' : ''}`];
        let current = '';
        for (const row of rows) {
          const file = resolve(base, row.path);
          if (current !== file) {
            if (current !== '') output.push('');
            current = file;
            output.push(`${file}:`);
          }
          output.push(`  Line ${row.line}: ${row.text}`);
        }
        if (truncated) {
          output.push('');
          output.push('(Results truncated. Consider using a more specific path or pattern.)');
        }
        if (searcher.engine === 'fallback')
          output.push(
            '',
            '(ripgrep is not installed: a simpler search was used; JavaScript regex syntax, .gitignore not applied.)',
          );
        return output.join('\n');
      },
    },
    spill,
  );
}
