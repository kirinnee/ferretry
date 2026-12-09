// The strict tool set (PLAN §2 row D): OpenCode v1.19.6's tools, ported — read, write, edit (9 replacers), apply_patch,
// grep, glob, bash, todowrite, webfetch, skill — behind one `ToolHost`. Paths are fenced to the work folder; output is
// bounded to 2 000 lines / 50 KiB with the full text spilled to `<FY_AGENT_HOME>/tool-output`.
import { applyPatchTool } from './apply-patch';
import { bashTool } from './bash';
import type { Tool } from './define';
import { editTool } from './edit';
import { createFence } from './fence';
import { createMasker } from './mask';
import { globTool } from './glob';
import { grepTool } from './grep';
import { readTool } from './read';
import { createSearcher } from './search';
import { skillTool } from './skill';
import { todoWriteTool } from './todo';
import { createSpill } from './truncate';
import type { StrictToolContext, ToolHost } from './types';
import { webFetchTool } from './webfetch';
import { writeTool } from './write';

export type { StrictToolContext, TodoItem, ToolContext, ToolHost, ToolOutcome, ToolSpec } from './types';
export { listSkills } from './skill';

/**
 * Which edit surface a model gets — upstream's rule (`tool/registry.ts`): GPT models (not `oss`, not `gpt-4`) get
 * `apply_patch`; every other model gets `edit` + `write`. The strict mode filters the host's list with it.
 */
export function usesApplyPatch(modelId: string): boolean {
  return modelId.includes('gpt-') && !modelId.includes('oss') && !modelId.includes('gpt-4');
}

export function strictTools(ctx: StrictToolContext): ToolHost {
  const fence = createFence(ctx);
  const masker = createMasker(ctx);
  const spill = createSpill(ctx.home, ctx.note, masker);
  const searcher = createSearcher(ctx.ripgrep);

  const tools: readonly Tool[] = [
    readTool(fence, spill),
    writeTool(fence, spill),
    editTool(fence, spill),
    applyPatchTool(fence, spill),
    grepTool(fence, searcher, spill),
    globTool(fence, searcher, spill),
    bashTool(ctx, fence, spill, masker),
    todoWriteTool(ctx, spill),
    webFetchTool(ctx, spill),
    skillTool(ctx, fence, spill),
  ];
  const byName = new Map(tools.map(tool => [tool.spec.name, tool]));

  return {
    list: () => tools.map(tool => tool.spec),
    async call(name, input, signal) {
      const tool = byName.get(name);
      if (!tool) {
        return {
          ok: false,
          text: `Unknown tool "${name}". Available tools: ${tools.map(t => t.spec.name).join(', ')}`,
        };
      }
      return tool.call(input, AbortSignal.any([signal, ctx.signal]));
    },
  };
}
