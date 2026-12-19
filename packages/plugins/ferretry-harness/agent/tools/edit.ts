// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/edit.ts (the tool,
// lines 1-220) — MIT, Copyright (c) 2025 opencode. Changes: Effect/LSP/formatter/permission/event code removed; the path
// goes through the write fence; no diff is computed. The 9-replacer chain lives in ./edit-replacers.
import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { type Tool, defineTool } from './define';
import DESCRIPTION from './descriptions/edit.txt' with { type: 'text' };
import { replace } from './edit-replacers';
import { ToolError } from './errors';
import type { Fence } from './fence';
import { existsFile, readText, withFileLock, writeWithDirs } from './files';
import { convertToLineEnding, detectLineEnding, joinBom, normalizeLineEndings, splitBom } from './text';
import type { Spill } from './truncate';

const schema = z.object({
  filePath: z.string().describe('The absolute path to the file to modify'),
  oldString: z.string().describe('The text to replace'),
  newString: z.string().describe('The text to replace it with (must be different from oldString)'),
  replaceAll: z.boolean().optional().describe('Replace all occurrences of oldString (default false)'),
});

export function editTool(fence: Fence, spill: Spill): Tool {
  return defineTool(
    {
      name: 'edit',
      kind: 'edit',
      description: DESCRIPTION,
      schema,
      async run(params) {
        if (!params.filePath) throw new ToolError('filePath is required');
        if (params.oldString === params.newString) {
          throw new ToolError('No changes to apply: oldString and newString are identical.');
        }
        const { display, real } = await fence.resolveWrite(params.filePath);

        return withFileLock(real, async () => {
          if (params.oldString === '') {
            if (await existsFile(real)) {
              throw new ToolError(
                'oldString cannot be empty when editing an existing file. Provide the exact text to replace, or use write for an intentional full-file replacement.',
              );
            }
            const next = splitBom(params.newString);
            await writeWithDirs(real, joinBom(next.text, next.bom));
            return 'Edit applied successfully.';
          }

          const info = await stat(real).catch(() => undefined);
          if (!info) throw new ToolError(`File ${display} not found`);
          if (info.isDirectory()) throw new ToolError(`Path is a directory, not a file: ${display}`);
          const source = await readText(real);

          const ending = detectLineEnding(source.text);
          const old = convertToLineEnding(normalizeLineEndings(params.oldString), ending);
          const replacement = convertToLineEnding(normalizeLineEndings(params.newString), ending);
          const next = splitBom(replace(source.text, old, replacement, params.replaceAll));
          await writeWithDirs(real, joinBom(next.text, source.bom || next.bom));
          return 'Edit applied successfully.';
        });
      },
    },
    spill,
  );
}
