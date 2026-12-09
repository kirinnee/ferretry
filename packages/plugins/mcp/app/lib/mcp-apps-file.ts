/**
 * "Show MCP apps in chat" (Settings › MCP) THROUGH THE KERNEL'S CONFIG FILE SERVICE. The switch is the `mcpApps` key of
 * Conversation's own `conversation.yaml` (its owner: the file name and the key are Conversation's contract), OFF when the file says
 * nothing. The file is read and edited as TEXT so the owner's comments and key order stay; the routes are the kernel's
 * (`GET`/`PUT /v1/config/file`) and the etag travels in the body, so an edit against a file that moved is refused.
 *
 * Turning it ON loosens what a page from a third party may do in the chat, so a device that may not loosen is told the edit is
 * HELD for the owner (`held`), never that it applied.
 */
import { CONVERSATION_CONFIG_FILE, MCP_APPS_KEY } from '@ferretry/plugin-conversation/contract';
import { readConfigText, setConfigKey } from '@ferretry/std/yaml';
import { z } from 'zod';
import type { McpClient } from './client.ts';

const FileSchema = z.looseObject({ etag: z.string().min(1), text: z.string() });
const PutSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']) });

export interface McpAppsSwitch {
  readonly on: boolean;
  readonly text: string;
  readonly etag: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What the file says, or `null` when it does not parse. */
const readOn = (text: string): boolean | null => {
  const read = readConfigText(text);
  if (!read.ok) return null;
  return isRecord(read.read.value) && read.read.value[MCP_APPS_KEY] === true;
};

/** The saved switch, with the text and etag it was read at; `null` when the file does not parse. */
export async function readMcpAppsSwitch(client: McpClient): Promise<McpAppsSwitch | null> {
  const file = FileSchema.parse(
    await client.call('GET /v1/config/file', { query: { path: CONVERSATION_CONFIG_FILE } }),
  );
  const on = readOn(file.text);
  return on === null ? null : { etag: file.etag, on, text: file.text };
}

export type McpAppsSave = 'applied' | 'broken' | 'held';

/** Sets the switch against the etag the file was read at. */
export async function saveMcpAppsSwitch(client: McpClient, next: boolean): Promise<McpAppsSave> {
  const file = FileSchema.parse(
    await client.call('GET /v1/config/file', { query: { path: CONVERSATION_CONFIG_FILE } }),
  );
  if (readOn(file.text) === null) return 'broken';
  const edited = setConfigKey(file.text, MCP_APPS_KEY, next);
  if (edited === file.text) return 'applied';
  const written = PutSchema.parse(
    await client.call('PUT /v1/config/file', {
      body: { etag: file.etag, path: CONVERSATION_CONFIG_FILE, text: edited },
    }),
  );
  return written.outcome === 'pending' ? 'held' : 'applied';
}
