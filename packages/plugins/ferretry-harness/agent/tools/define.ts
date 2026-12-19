// Tool definition helper: zod input → JSON Schema for the model, validated call, one error shape, output bound.
// The "invalid arguments" sentence is OpenCode's (anomalyco/opencode@f4e363c:packages/opencode/src/tool/tool.ts,
// MIT, Copyright (c) 2025 opencode); the wrapper that bounds every result is that file's `wrap`, without Effect.
import { z } from 'zod';
import { ToolError } from './errors';
import type { Spill } from './truncate';
import type { JsonSchema, ToolOutcome, ToolSpec } from './types';

export interface ToolDefinition<S extends z.ZodType> {
  readonly name: string;
  readonly kind: ToolSpec['kind'];
  readonly description: string;
  readonly schema: S;
  /** `'self'`: `run` bounds its own output (read, bash), so the generic bound is skipped — as upstream. */
  readonly bounds?: 'self';
  run(input: z.output<S>, signal: AbortSignal): Promise<string>;
}

export interface Tool {
  readonly spec: ToolSpec;
  call(input: unknown, signal: AbortSignal): Promise<ToolOutcome>;
}

function jsonSchema(schema: z.ZodType): JsonSchema {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<
    string,
    unknown
  >;
  return rest;
}

const describeIssues = (error: z.ZodError): string =>
  error.issues.map(issue => `${issue.path.length > 0 ? issue.path.join('.') : '(input)'}: ${issue.message}`).join('; ');

export function defineTool<S extends z.ZodType>(def: ToolDefinition<S>, spill: Spill): Tool {
  return {
    spec: { name: def.name, description: def.description, kind: def.kind, input: jsonSchema(def.schema) },
    async call(input, signal) {
      const parsed = def.schema.safeParse(input);
      if (!parsed.success) {
        return {
          ok: false,
          text: spill.mask(
            `The ${def.name} tool was called with invalid arguments: ${describeIssues(parsed.error)}.\nPlease rewrite the input so it satisfies the expected schema.`,
          ),
        };
      }
      if (signal.aborted) return { ok: false, text: 'Aborted before the tool started.' };
      try {
        // every result passes here, so a secret value never leaves a tool: masked BEFORE it is bounded or spilled
        const text = spill.mask(await def.run(parsed.data, signal));
        if (def.bounds === 'self') return { ok: true, text };
        return { ok: true, text: (await spill.output(text)).content };
      } catch (cause) {
        if (cause instanceof ToolError) return { ok: false, text: spill.mask(cause.message) };
        const message = cause instanceof Error ? cause.message : String(cause);
        return { ok: false, text: spill.mask(message) };
      }
    },
  };
}
