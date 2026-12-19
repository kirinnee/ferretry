// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/apply_patch.ts —
// MIT, Copyright (c) 2025 opencode. Changes: Effect/LSP/formatter/permission/event code removed; every path (and every
// move target) goes through the write fence BEFORE anything is written; no diff is computed.
import { rm, stat } from 'node:fs/promises';
import { relative } from 'node:path';
import { z } from 'zod';
import { type Tool, defineTool } from './define';
import DESCRIPTION from './descriptions/apply_patch.txt' with { type: 'text' };
import { ToolError } from './errors';
import type { Fence } from './fence';
import { readText, withFileLock, writeWithDirs } from './files';
import { type Hunk, deriveNewContentsFromChunks, parsePatch } from './patch';
import { joinBom, splitBom } from './text';
import type { Spill } from './truncate';

const schema = z.object({
  patchText: z.string().describe('The full patch text that describes all changes to be made'),
});

type Change =
  | {
      readonly type: 'add';
      readonly real: string;
      readonly display: string;
      readonly content: string;
      readonly bom: boolean;
    }
  | {
      readonly type: 'update';
      readonly real: string;
      readonly display: string;
      readonly content: string;
      readonly bom: boolean;
    }
  | {
      readonly type: 'move';
      readonly real: string;
      readonly display: string;
      readonly toReal: string;
      readonly toDisplay: string;
      readonly content: string;
      readonly bom: boolean;
    }
  | { readonly type: 'delete'; readonly real: string; readonly display: string };

async function plan(hunks: readonly Hunk[], fence: Fence): Promise<Change[]> {
  const changes: Change[] = [];
  for (const hunk of hunks) {
    const target = await fence.resolveWrite(hunk.path);
    switch (hunk.type) {
      case 'add': {
        const body = hunk.contents.length === 0 || hunk.contents.endsWith('\n') ? hunk.contents : `${hunk.contents}\n`;
        const next = splitBom(body);
        changes.push({ type: 'add', ...target, content: next.text, bom: next.bom });
        break;
      }
      case 'update': {
        const info = await stat(target.real).catch(() => undefined);
        if (!info || info.isDirectory()) {
          throw new ToolError(`apply_patch verification failed: Failed to read file to update: ${target.display}`);
        }
        const source = await readText(target.real);
        let derived: { readonly content: string; readonly bom: boolean };
        try {
          derived = deriveNewContentsFromChunks(target.display, hunk.chunks, joinBom(source.text, source.bom));
        } catch (error) {
          throw new ToolError(`apply_patch verification failed: ${error}`);
        }
        if (hunk.move_path) {
          const to = await fence.resolveWrite(hunk.move_path);
          changes.push({ type: 'move', ...target, toReal: to.real, toDisplay: to.display, ...derived });
        } else {
          changes.push({ type: 'update', ...target, ...derived });
        }
        break;
      }
      case 'delete': {
        const info = await stat(target.real).catch(() => undefined);
        if (!info || info.isDirectory()) {
          throw new ToolError(`apply_patch verification failed: Failed to read file to delete: ${target.display}`);
        }
        changes.push({ type: 'delete', ...target });
        break;
      }
    }
  }
  return changes;
}

export function applyPatchTool(fence: Fence, spill: Spill): Tool {
  return defineTool(
    {
      name: 'apply_patch',
      kind: 'edit',
      description: DESCRIPTION,
      schema,
      async run(params) {
        if (!params.patchText) throw new ToolError('patchText is required');

        let hunks: Hunk[];
        try {
          hunks = parsePatch(params.patchText).hunks;
        } catch (error) {
          throw new ToolError(`apply_patch verification failed: ${error}`);
        }
        if (hunks.length === 0) {
          const normalized = params.patchText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
          if (normalized === '*** Begin Patch\n*** End Patch') throw new ToolError('patch rejected: empty patch');
          throw new ToolError('apply_patch verification failed: no hunks found');
        }

        const changes = await plan(hunks, fence); // every path is fenced and every update derived before the first write

        for (const change of changes) {
          switch (change.type) {
            case 'add':
            case 'update':
              await withFileLock(change.real, () => writeWithDirs(change.real, joinBom(change.content, change.bom)));
              break;
            case 'move':
              await withFileLock(change.toReal, () =>
                writeWithDirs(change.toReal, joinBom(change.content, change.bom)),
              );
              if (change.toReal !== change.real) await rm(change.real);
              break;
            case 'delete':
              await rm(change.real);
              break;
          }
        }

        const rel = (path: string) => relative(fence.cwd, path).replaceAll('\\', '/');
        const summary = changes.map(change => {
          if (change.type === 'add') return `A ${rel(change.display)}`;
          if (change.type === 'delete') return `D ${rel(change.display)}`;
          return `M ${rel(change.type === 'move' ? change.toDisplay : change.display)}`;
        });
        return `Success. Updated the following files:\n${summary.join('\n')}`;
      },
    },
    spill,
  );
}
