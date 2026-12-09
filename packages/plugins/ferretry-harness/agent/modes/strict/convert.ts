import type { ModelMessage, UserPart, Usage } from '../../../contract/index.ts';
import { renderCheckpoint, splitPinned } from './compaction/summary.ts';
import type { Message, Part, Tokens } from './model.ts';
import { CLEARED_OUTPUT } from './prune.ts';

/** The strict mode's conversation, kept beside the contract's messages: what each model message was before it was edited. */
export type Origins = Map<string, ModelMessage>;

/** What a provider reported for one request, in the strict mode's own token shape (`input` here excludes cached tokens). */
export const tokensOf = (usage: Usage): Tokens => ({
  input: Math.max(0, usage.input - usage.cacheRead - usage.cacheWrite),
  output: usage.output,
  reasoning: 0,
  cache: { read: usage.cacheRead, write: usage.cacheWrite },
});

/** A request whose size is all that is known (no per-message usage): its whole prompt counts as input. */
export const tokensOfContext = (contextTokens: number): Tokens => ({
  input: contextTokens,
  output: 0,
  reasoning: 0,
  cache: { read: 0, write: 0 },
});

const CHECKPOINT_OPEN = '<conversation-checkpoint>';
const FRAME =
  /<summary>\n([\s\S]*?)\n<\/summary>(?:\n\n<recent-context>\n([\s\S]*)\n<\/recent-context>)?\n<\/conversation-checkpoint>/u;

/** The summary, recent text and pinned request a checkpoint message carries (the inverse of `renderCheckpoint`), or undefined. */
const parseCheckpoint = (text: string): { summary: string; recent: string; pinned?: string } | undefined => {
  if (!text.startsWith(CHECKPOINT_OPEN)) return undefined;
  // The pinned request ends the text and may hold any text itself (so may the frame): it is cut out by length.
  const split = splitPinned(text);
  const pinned = split?.pinned;
  const frame = split === undefined ? text : split.frame;
  // The recent text runs to the frame's last close tag: it may hold tags of its own (a kept message that quotes one).
  const found = FRAME.exec(frame);
  const summary = found?.[1];
  if (summary === undefined) return undefined;
  return { summary, recent: found?.[2] ?? '', ...(pinned === undefined ? {} : { pinned }) };
};

const userText = (parts: readonly UserPart[]): Part[] =>
  parts.map(part => ({ type: 'text', text: part.type === 'text' ? part.text : `[image: ${part.mediaType}]` }));

/** Adds the model messages in `tail` to the conversation: a tool message fills in the call it answers. */
export const ingest = (
  history: readonly Message[],
  tail: readonly ModelMessage[],
  newId: () => string,
  origins: Origins,
  now: number,
): readonly Message[] => {
  const out = [...history];
  for (const message of tail) {
    if (message.role === 'tool') {
      for (let index = out.length - 1; index >= 0; index -= 1) {
        const holder = out[index];
        if (holder === undefined || holder.role !== 'assistant') continue;
        if (!holder.parts.some(part => part.type === 'tool' && part.callId === message.callId)) continue;
        const state: Extract<Part, { type: 'tool' }>['state'] = message.isError
          ? { status: 'error', error: message.text }
          : message.text === CLEARED_OUTPUT
            ? { status: 'completed', output: message.text, compactedAt: now }
            : { status: 'completed', output: message.text };
        out[index] = {
          ...holder,
          parts: holder.parts.map(part =>
            part.type === 'tool' && part.callId === message.callId ? { ...part, state } : part,
          ),
        };
        break;
      }
      continue;
    }
    const id = newId();
    origins.set(id, message);
    if (message.role === 'user') {
      const parts: Part[] =
        typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : userText(message.content);
      const first = parts[0];
      const checkpoint = first?.type === 'text' ? parseCheckpoint(first.text) : undefined;
      out.push({ id, role: 'user', agent: 'build', parts, ...(checkpoint === undefined ? {} : { checkpoint }) });
      continue;
    }
    const parts: Part[] = message.parts.flatMap((part): Part[] => {
      if (part.type === 'text') return [{ type: 'text', text: part.text }];
      if (part.type === 'tool-call')
        return [{ type: 'tool', tool: part.name, callId: part.id, input: part.input, state: { status: 'pending' } }];
      return [];
    });
    out.push({ id, role: 'assistant', agent: 'build', parts });
  }
  return out;
};

const textOf = (parts: readonly Part[]): string =>
  parts.flatMap(part => (part.type === 'text' ? [part.text] : [])).join('\n');

const toolMessages = (message: Message): ModelMessage[] =>
  message.parts.flatMap((part): ModelMessage[] => {
    if (part.type !== 'tool') return [];
    if (part.state.status === 'completed')
      return [
        {
          role: 'tool',
          callId: part.callId,
          text: part.state.compactedAt === undefined ? part.state.output : CLEARED_OUTPUT,
        },
      ];
    if (part.state.status === 'error')
      return [{ role: 'tool', callId: part.callId, text: part.state.error, isError: true }];
    return [];
  });

/** The conversation as model messages: unchanged messages come back as the very objects that came in. */
export const render = (messages: readonly Message[], origins: Origins): readonly ModelMessage[] =>
  messages.flatMap((message): ModelMessage[] => {
    const origin = origins.get(message.id);
    if (message.role === 'assistant') {
      const own: ModelMessage = origin ?? { role: 'assistant', parts: [{ type: 'text', text: textOf(message.parts) }] };
      return [own, ...toolMessages(message)];
    }
    const added = message.parts.flatMap(part => (part.type === 'text' && part.synthetic === true ? [part.text] : []));
    if (message.checkpoint !== undefined) {
      const { summary, recent, pinned } = message.checkpoint;
      const checkpoint = renderCheckpoint(summary, recent, pinned);
      // Reminders joined to the checkpoint message follow the checkpoint text.
      if (added.length === 0) return [{ role: 'user', content: checkpoint }];
      return [
        {
          role: 'user',
          content: [{ type: 'text', text: checkpoint }, ...added.map((text): UserPart => ({ type: 'text', text }))],
        },
      ];
    }
    if (origin === undefined || origin.role !== 'user') return [{ role: 'user', content: textOf(message.parts) }];
    if (added.length === 0) return [origin];
    const base: readonly UserPart[] =
      typeof origin.content === 'string' ? [{ type: 'text', text: origin.content }] : origin.content;
    return [{ role: 'user', content: [...base, ...added.map((text): UserPart => ({ type: 'text', text }))] }];
  });

/** Whether `incoming` starts with exactly the messages that were handed out last time. */
export const startsWith = (incoming: readonly ModelMessage[], handedOut: readonly ModelMessage[]): boolean =>
  handedOut.length > 0 &&
  incoming.length >= handedOut.length &&
  handedOut.every((message, index) => {
    const seen = incoming[index];
    return seen === message || JSON.stringify(seen) === JSON.stringify(message);
  });
