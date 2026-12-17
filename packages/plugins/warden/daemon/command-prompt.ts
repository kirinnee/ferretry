import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { COMMAND_SHOWN_LIMIT, type CommandPromptPorts, type CommandPromptRead } from './lib/index.ts';

/** The kind Ferrets gave option 1 of the recorded prompt, when it recorded options. */
function first(options: unknown): string | undefined {
  const head: unknown = Array.isArray(options) ? options[0] : undefined;
  const kind = typeof head === 'object' && head !== null ? (head as Readonly<Record<string, unknown>>).kind : undefined;
  return typeof kind === 'string' ? kind : undefined;
}

/**
 * What a ferret's recorded permission request says of a shell prompt, as the command prompt reads it.
 *
 * PROVENANCE: this reader is `pane` and nothing here is ever approved; a Yes needs a `transcript` source (the next slice).
 *
 * GAP(warden): the design reads the command from the ferret's own TRANSCRIPT (the `tool_use` of the call), not the screen.
 * Neither the masked transcript entries nor Ferrets' prompt carry a tool call's input, and the raw bytes are Conversation's
 * alone (a consumer-check test pins it), so this slice reads Ferrets' RECORDED permission request instead (`what`: the
 * command its turn watch took off the prompt). The port is the seam the transcript reader plugs into: nothing else changes.
 * A request without a command, or one so long it was cut, is read as no command at all, which the rules refuse.
 */
export async function recordedCommandPrompt(
  ferrets: Pick<FerretsApi, 'prompt'>,
  sessionId: string,
): Promise<CommandPromptRead | undefined> {
  const prompt = await ferrets.prompt?.(sessionId as FerretId).catch(() => undefined);
  const request = prompt?.permissionRequest;
  if (typeof request !== 'object' || request === null || Array.isArray(request)) return undefined;
  const { id, tool, what, detail, question, selected, options } = request as Readonly<Record<string, unknown>>;
  if (typeof id !== 'string' || typeof tool !== 'string' || typeof question !== 'string') return undefined;
  const firstKind = first(options);
  const cut = typeof what === 'string' && (what.length >= COMMAND_SHOWN_LIMIT || what.endsWith('…'));
  return {
    id,
    // The pane is a screen reading: it can be forged by the text it shows, so it can never be approved (see judgeCommand).
    provenance: 'pane',
    tool,
    question,
    ...(typeof what === 'string' && !cut ? { command: what } : {}),
    ...(typeof detail === 'string' ? { detail } : {}),
    ...(typeof selected === 'number' ? { selected } : {}),
    ...(firstKind === undefined ? {} : { firstKind }),
  };
}

/** The ports of the command prompt that read a ferret's record; the pane's own ports are `ferretClearPane`'s. */
export function ferretCommandPrompt(ferrets: Pick<FerretsApi, 'prompt'>): Pick<CommandPromptPorts, 'read'> {
  return { read: async sessionId => await recordedCommandPrompt(ferrets, sessionId) };
}
