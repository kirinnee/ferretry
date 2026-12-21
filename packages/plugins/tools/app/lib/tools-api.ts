/**
 * What the Tools tab reads and the one thing it sends. Every read is quiet unless the person asked for it, so opening the tab
 * never raises a passkey prompt. The tab installs nothing: "asking" is a message to a ferret, which raises the ordinary
 * `fy tool need` request.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type OwningProject, ProjectListSchema } from '@ferretry/plugin-projects/contract';
import { z } from 'zod';
import {
  type ToolListAnswer,
  ToolListAnswerSchema,
  type ToolNeedRow,
  ToolNeedsAnswerSchema,
  type ToolSearchAnswer,
  ToolSearchAnswerSchema,
  isToolHeld,
  ToolHeldAnswerSchema,
  ToolMovedAnswerSchema,
  type ToolUndoRequest,
  type ToolApproval,
  ToolApprovalSchema,
  type ToolUpdateRequest,
  type ToolUpdatesAnswer,
  ToolUpdatesAnswerSchema,
} from '../../contract/index.ts';

export type ToolsClient = Pick<PluginClient, 'call'>;

/** A project with the facts the shared resolver files a folder by: the same ones the daemon's Tools reads. */
export type ToolsProject = OwningProject & { readonly name: string; readonly archivedAt?: string | undefined };

const FerretSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().optional(),
  /** Absent for a ferret on a linked machine: it is in no project here. */
  folder: z.string().optional(),
  state: z.string(),
  stateAt: z.string().optional(),
});
export type ToolsFerret = z.infer<typeof FerretSchema>;

/** Everything the tab draws, read together. */
export interface ToolsRead {
  /** Every registered project, archived ones too: a folder is filed against all of them, as the daemon files it. */
  readonly projects: readonly ToolsProject[];
  readonly tools: ToolListAnswer;
  readonly needs: readonly ToolNeedRow[];
  readonly ferrets: readonly ToolsFerret[];
}

export async function readTools(client: ToolsClient, quiet: boolean): Promise<ToolsRead> {
  const [projects, tools, needs, ferrets] = await Promise.all([
    client.call('GET /v1/projects', { quiet }),
    client.call('GET /v1/tools', { quiet }),
    client.call('GET /v1/tools/needs', { quiet }),
    client.call('GET /v1/ferrets', { quiet }),
  ]);
  return {
    projects: ProjectListSchema.parse(projects),
    tools: ToolListAnswerSchema.parse(tools),
    needs: ToolNeedsAnswerSchema.parse(needs).needs,
    ferrets: z.array(FerretSchema).parse(ferrets),
  };
}

export const searchPackages = async (client: ToolsClient, words: string): Promise<ToolSearchAnswer> =>
  ToolSearchAnswerSchema.parse(await client.call('GET /v1/tools/search', { query: { q: words } }));

/** One message to a ferret. `sendId` makes a second press of "Try again" the same message, never a second one. */
export async function sendToFerret(
  client: ToolsClient,
  ferret: string,
  message: string,
  sendId: string,
): Promise<void> {
  await client.call('POST /v1/ferrets/:ferretId/send', {
    params: { ferretId: ferret },
    body: { message, sendId },
    headers: { 'x-fy-request-id': sendId },
  });
}

/** Versions are read quietly: looking never raises a passkey prompt. */
export const readUpdates = async (client: ToolsClient, project: string): Promise<ToolUpdatesAnswer> =>
  ToolUpdatesAnswerSchema.parse(await client.call('GET /v1/tools/updates', { quiet: true, query: { project } }));

const MovedSchema = z.union([ToolHeldAnswerSchema, ToolMovedAnswerSchema]);
/** The sentence when the change was kept for the owner to confirm, else nothing. */
const heldWords = (answer: unknown): string | undefined => {
  const parsed = MovedSchema.parse(answer);
  return isToolHeld(parsed) ? parsed.sentence : undefined;
};

/** The exact old and new program of one update. The first time, Nix fetches the revision: it can take a minute. */
export const readOffer = async (client: ToolsClient, project: string, tool: string): Promise<ToolApproval> =>
  ToolApprovalSchema.parse(await client.call('GET /v1/tools/update-offer', { quiet: true, query: { project, tool } }));

export const updateTool = async (client: ToolsClient, body: ToolUpdateRequest): Promise<string | undefined> =>
  heldWords(await client.call('POST /v1/tools/update', { body }));

export const undoTool = async (client: ToolsClient, body: ToolUndoRequest): Promise<string | undefined> =>
  heldWords(await client.call('POST /v1/tools/undo', { body }));

export const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
