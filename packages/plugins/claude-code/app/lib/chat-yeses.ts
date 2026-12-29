/** The projects a person let a running ferret write in for its chat: read, and taken back. */
import { z } from 'zod';
import type { ClaudeCodeClient } from './client.ts';

const ChatYesesSchema = z.object({ yeses: z.array(z.object({ id: z.string(), folder: z.string() })) });
export type ShownYes = z.infer<typeof ChatYesesSchema>['yeses'][number];

/** Read as none when it cannot be read: an older daemon has no such route. */
export const readChatYeses = async (client: ClaudeCodeClient, ferret: string): Promise<readonly ShownYes[]> => {
  const answer = await client
    .call('GET /v1/ferrets/:ferretId/chat-yeses', { params: { ferretId: ferret } })
    .catch(() => undefined);
  const read = ChatYesesSchema.safeParse(answer);
  return read.success ? read.data.yeses : [];
};

export const takeBackYes = async (client: ClaudeCodeClient, ferret: string, id: string): Promise<void> => {
  await client.call('DELETE /v1/ferrets/:ferretId/chat-yeses/:yesId', { params: { ferretId: ferret, yesId: id } });
};

/** The folder's own name; the whole path stands in the title. */
export const nameOf = (folder: string): string => folder.slice(folder.lastIndexOf('/') + 1) || folder;
