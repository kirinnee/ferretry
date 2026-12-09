import { ApiError, type ApiRequest } from '@ferretry/kernel/contract';
import type { z } from 'zod';

/** Every body of this plugin's routes is a few hundred bytes; the largest is a pasted address. */
const MAX_BODY_BYTES = 16 * 1024;

/** The body, bounded, parsed against the schema. A refusal never quotes the body (a pasted address carries a code). */
export async function parseBody<Schema extends z.ZodType>(
  request: ApiRequest,
  schema: Schema,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<z.output<Schema>> {
  let text: string;
  try {
    text = await request.text(maxBytes);
  } catch (error) {
    if (error instanceof Error && error.name === 'BodyTooLargeError')
      throw new ApiError(413, error.message, 'body_too_large');
    throw error;
  }
  let value: unknown;
  try {
    value = text.trim() === '' ? {} : JSON.parse(text);
  } catch {
    throw new ApiError(400, 'the request body is not valid JSON', 'invalid_json');
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError(400, 'the request body does not have the expected fields', 'invalid_body');
  return parsed.data;
}
