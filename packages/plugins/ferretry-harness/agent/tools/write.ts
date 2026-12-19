// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/write.ts — MIT,
// Copyright (c) 2025 opencode. Changes: Effect/LSP/formatter/permission/event code removed; the path goes through the
// write fence; the diff is not computed (the host shows the tool call itself).
import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { type Tool, defineTool } from './define';
import DESCRIPTION from './descriptions/write.txt' with { type: 'text' };
import { ToolError } from './errors';
import type { Fence } from './fence';
import { existsFile, readText, withFileLock, writeWithDirs } from './files';
import { joinBom, splitBom } from './text';
import type { Spill } from './truncate';

const schema = z.object({
  content: z.string().describe('The content to write to the file'),
  filePath: z.string().describe('The absolute path to the file to write (must be absolute, not relative)'),
});

export function writeTool(fence: Fence, spill: Spill): Tool {
  return defineTool(
    {
      name: 'write',
      kind: 'edit',
      description: DESCRIPTION,
      schema,
      async run(params) {
        const { real } = await fence.resolveWrite(params.filePath);
        return withFileLock(real, async () => {
          const exists = await existsFile(real);
          if (exists && (await stat(real)).isDirectory())
            throw new ToolError(`Path is a directory, not a file: ${params.filePath}`);
          const source = exists ? await readText(real) : { bom: false, text: '' };
          const next = splitBom(params.content);
          await writeWithDirs(real, joinBom(next.text, source.bom || next.bom));
          return 'Wrote file successfully.';
        });
      },
    },
    spill,
  );
}
