// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/todo.ts — MIT,
// Copyright (c) 2025 opencode. Changes: Effect/session database removed; the list goes to `StrictToolContext.onTodos`.
import { z } from 'zod';
import { type Tool, defineTool } from './define';
import DESCRIPTION from './descriptions/todowrite.txt' with { type: 'text' };
import type { Spill } from './truncate';
import type { StrictToolContext } from './types';

const todo = z.object({
  content: z.string().describe('Brief description of the task'),
  status: z.string().describe('Current status of the task: pending, in_progress, completed, cancelled'),
  priority: z.string().describe('Priority level of the task: high, medium, low'),
});

const schema = z.object({ todos: z.array(todo).describe('The updated todo list') });

export function todoWriteTool(ctx: Pick<StrictToolContext, 'onTodos'>, spill: Spill): Tool {
  return defineTool(
    {
      name: 'todowrite',
      kind: 'other',
      description: DESCRIPTION,
      schema,
      async run(params) {
        ctx.onTodos?.(params.todos);
        return JSON.stringify(params.todos, null, 2);
      },
    },
    spill,
  );
}
