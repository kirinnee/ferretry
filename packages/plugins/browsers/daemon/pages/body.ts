import { ApiError } from '@ferretry/kernel/contract';
import type { z } from 'zod';

/**
 * An already-decoded value (a tool's input), parsed. The refusal names the failing paths and never echoes a submitted
 * value. (A route's own body is parsed by the kernel, from its row in `BrowsersEndpoints`.)
 */
export function parseValue<Schema extends z.ZodType>(schema: Schema, value: unknown, where: string): z.output<Schema> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const detail = result.error.issues
    .map(issue => `${issue.path.join('.') === '' ? where : issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new ApiError(400, `the request ${where} is invalid — ${detail}`, 'invalid_request', result.error.issues);
}
