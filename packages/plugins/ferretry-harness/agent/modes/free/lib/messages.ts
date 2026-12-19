// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/providers.py (user, note, tool_result, open_calls) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript; the transcript holds Ferretry's neutral ModelMessage (one shape for every wire), so there is no per-wire item and a note is always user text.
import { z } from 'zod';
import { type AssistantPart, type ModelMessage, WireSchema } from '../../../../contract/index.ts';

const UserPartSchema = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image'), mediaType: z.string().min(1), data: z.string() }),
]);

const AssistantPartSchema = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('tool-call'),
    id: z.string().min(1),
    name: z.string().min(1),
    input: z.custom<unknown>(() => true),
    native: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({ type: z.literal('native'), wire: WireSchema, value: z.custom<unknown>(() => true) }),
]);

/** What `transcript.json` may hold, one message each: the neutral shape of the contract. */
const ModelMessageSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), content: z.union([z.string(), z.array(UserPartSchema)]) }),
  z.object({ role: z.literal('assistant'), parts: z.array(AssistantPartSchema) }),
  z.object({
    role: z.literal('tool'),
    callId: z.string().min(1),
    text: z.string(),
    isError: z.boolean().optional(),
  }),
]);

/** Whether one value is a message of the contract. The cast is the schema's own `unknown` keys, which TypeScript reads as optional. */
export function asMessage(value: unknown): ModelMessage | null {
  const parsed = ModelMessageSchema.safeParse(value);
  return parsed.success ? (parsed.data as ModelMessage) : null;
}

/** The person's words. */
export const userMessage = (text: string): ModelMessage => ({ role: 'user', content: text });

/** A harness note to the model: user text, appended and never edited in place. */
export const noteMessage = (text: string): ModelMessage => ({ role: 'user', content: text });

/** The first user message with `prefix` in front of its first text (a string, or the first text part; a part is added when there is none). */
export function withPrefix(message: ModelMessage, prefix: string): ModelMessage {
  if (message.role !== 'user') return message;
  if (typeof message.content === 'string') return { role: 'user', content: prefix + message.content };
  const at = message.content.findIndex(p => p.type === 'text');
  if (at < 0) return { role: 'user', content: [{ type: 'text', text: prefix }, ...message.content] };
  return {
    role: 'user',
    content: message.content.map((p, i) =>
      i === at && p.type === 'text' ? { type: 'text', text: prefix + p.text } : p,
    ),
  };
}

const toolCalls = (message: ModelMessage): readonly Extract<AssistantPart, { type: 'tool-call' }>[] =>
  message.role === 'assistant'
    ? message.parts.filter((p): p is Extract<AssistantPart, { type: 'tool-call' }> => p.type === 'tool-call')
    : [];

/** The tool-call ids a message makes and the one it answers: a cut of the history must never separate the two. */
export function toolRefs(message: ModelMessage): {
  readonly calls: readonly string[];
  readonly results: readonly string[];
} {
  return {
    calls: toolCalls(message).map(c => c.id),
    results: message.role === 'tool' ? [message.callId] : [],
  };
}

/** What a model-written bash call looks like in the history, for the emergency summary. */
export function bashCallsOf(
  message: ModelMessage,
): readonly { readonly command: string; readonly description: string }[] {
  return toolCalls(message)
    .filter(c => c.name === 'bash')
    .flatMap(c => {
      const input = c.input;
      if (typeof input !== 'object' || input === null || Array.isArray(input)) return [];
      const record = input as Record<string, unknown>;
      return [{ command: String(record.command ?? ''), description: String(record.description ?? '') }];
    });
}
