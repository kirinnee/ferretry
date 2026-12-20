import { z } from 'zod';

const Text = z.string().trim().min(1).max(500);

/** Data-only command declarations shared by the process host and CLI; no author code is evaluated for discovery. */
export const AddedCommandSchema = z.looseObject({
  verb: z.string().min(1).max(120),
  summary: Text,
  args: z
    .array(
      z.looseObject({
        name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u),
        help: Text,
        optional: z.boolean().optional(),
        variadic: z.boolean().optional(),
      }),
    )
    .max(30)
    .default([]),
  options: z
    .array(
      z.looseObject({
        flag: z.string().min(3).max(120),
        help: Text,
        required: z.boolean().optional(),
        hidden: z.boolean().optional(),
      }),
    )
    .max(50)
    .default([]),
});

/** Added tool discovery carries JSON Schema, never a function or executable validator. */
export const AddedToolSchema = z.looseObject({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,99}$/u),
  summary: Text,
  inputSchema: z.record(z.string(), z.json()).default({ type: 'object', properties: {} }),
});

/** A job belongs to a live approved version. The host schedules the next tick only after the previous one settles. */
export const AddedJobSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u),
  everyMs: z.number().int().min(1000).max(86_400_000),
});
export const AddedCommandListSchema = z.strictObject({
  plugins: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u),
        commands: z.array(AddedCommandSchema).max(100),
      }),
    )
    .max(1000),
});
export const CommandAnswerSchema = z.strictObject({
  code: z.number().int().min(0).max(255),
  out: z.string().max(1_000_000),
  err: z.string().max(1_000_000),
});
