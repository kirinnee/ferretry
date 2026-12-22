import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import {
  byRecordedHarness,
  type FerretId,
  type FerretsApi,
  recordedFamilyOfKey,
} from '@ferretry/core-ferrets/contract';
import {
  COMMAND_SHOWN_LIMIT,
  type CommandPromptPorts,
  type CommandPromptRead,
  hasTranscriptSource,
} from './lib/index.ts';

/** The kind Ferrets gave option 1 of the recorded prompt, when it recorded options. */
function first(options: unknown): string | undefined {
  const head: unknown = Array.isArray(options) ? options[0] : undefined;
  const kind = typeof head === 'object' && head !== null ? (head as Readonly<Record<string, unknown>>).kind : undefined;
  return typeof kind === 'string' ? kind : undefined;
}

/**
 * What a ferret's recorded permission request says of a shell prompt, as the command prompt reads it.
 *
 * PROVENANCE: this reader is `pane`, and a command it reads is never approved (see {@link transcriptCommandPrompt}, which is the
 * one source that can be). A request without a command, or one so long it was cut, is read as no command at all, which the
 * rules refuse.
 */
export async function recordedCommandPrompt(
  ferrets: Pick<FerretsApi, 'prompt'>,
  sessionId: string,
): Promise<CommandPromptRead | undefined> {
  const prompt = await ferrets.prompt?.(sessionId as FerretId).catch(() => undefined);
  const request = prompt?.permissionRequest;
  if (typeof request !== 'object' || request === null || Array.isArray(request)) return undefined;
  const { id, tool, what, detail, question, selected, options, harness } = request as Readonly<Record<string, unknown>>;
  if (typeof id !== 'string' || typeof tool !== 'string' || typeof question !== 'string') return undefined;
  // The family of the harness key the record names: a request that names none has none.
  const family = typeof harness === 'string' ? recordedFamilyOfKey(harness) : undefined;
  const firstKind = first(options);
  const cut = typeof what === 'string' && (what.length >= COMMAND_SHOWN_LIMIT || what.endsWith('…'));
  return {
    id,
    // The pane is a screen reading: it can be forged by the text it shows, so it can never be approved (see judgeCommand).
    provenance: 'pane',
    tool,
    question,
    ...(family === undefined ? {} : { harness: family }),
    ...(typeof what === 'string' && !cut ? { command: what } : {}),
    ...(typeof detail === 'string' ? { detail } : {}),
    ...(typeof selected === 'number' ? { selected } : {}),
    ...(firstKind === undefined ? {} : { firstKind }),
  };
}

/**
 * The prompt of a ferret parked on a Claude shell prompt, with the command read from Claude's OWN record of the call.
 *
 * The ferret's recorded request supplies the dialog (id, question, cursor, options); Conversation's `pendingToolUse` supplies
 * the command: the `command` field of the one unanswered shell `tool_use` that is the newest call of the ferret's transcript.
 * PROVENANCE IS SET HERE, from where the command was read, and never from data: `transcript` only when that call was read and was
 * a shell call. Anything else (no Conversation port, a transcript that cannot be read, none or several waiting calls, another
 * tool) falls back to the recorded pane command, `pane`, which the rules refuse. The call's id travels with the read so the
 * engine can see it change between judging and pressing. The command is the raw tool input, never anything derived from the
 * screen: it is compared with the screen by the engine (`showsPrompt`), so a prompt that is not for this call is never answered.
 *
 * A Codex PANE ferret is read the same way: its recorded tool is `Shell` and Conversation's call is the `exec_command` of the
 * current turn (proved by turn and by this launch's own position in its rollout, see `pendingToolUseIn`). A call that is not that
 * tool, or that Conversation cannot prove, leaves the prompt `pane`, which is only ever declined.
 */
export async function transcriptCommandPrompt(
  ferrets: Pick<FerretsApi, 'prompt'>,
  conversation: Pick<ConversationApi, 'pendingToolUse'>,
  sessionId: string,
): Promise<CommandPromptRead | undefined> {
  const recorded = await recordedCommandPrompt(ferrets, sessionId);
  if (recorded === undefined || !hasTranscriptSource(recorded)) return recorded;
  // The tool the harness records its shell prompt under, and the tool of the transcript call that is that prompt.
  const [shown, called] = byRecordedHarness<readonly [string, string]>(recorded.harness ?? 'claude', {
    claude: () => ['Bash', 'Bash'],
    codex: () => ['Shell', 'exec_command'],
  });
  if (recorded.tool !== shown) return recorded;
  const pending = await conversation.pendingToolUse?.(sessionId as FerretId).catch(() => undefined);
  if (pending === undefined || pending.tool !== called) return recorded;
  const { command: _pane, ...dialog } = recorded;
  return { ...dialog, provenance: 'transcript', toolUseId: pending.toolUseId, command: pending.input.command };
}

/** The ports of the command prompt that read a ferret's record; the pane's own ports are `ferretClearPane`'s. */
export function ferretCommandPrompt(
  ferrets: Pick<FerretsApi, 'prompt'> & Partial<Pick<FerretsApi, 'handle'>>,
  conversation: Pick<ConversationApi, 'pendingToolUse'>,
): Pick<CommandPromptPorts, 'read'> {
  return {
    read: async sessionId => {
      if (ferrets.handle === undefined) return await transcriptCommandPrompt(ferrets, conversation, sessionId);
      const before = await ferrets.handle(sessionId as FerretId).catch(() => undefined);
      if (before === undefined) return undefined;
      const read = await transcriptCommandPrompt(ferrets, conversation, sessionId);
      const after = await ferrets.handle(sessionId as FerretId).catch(() => undefined);
      return read !== undefined && before === after ? { ...read, launch: before } : undefined;
    },
  };
}
