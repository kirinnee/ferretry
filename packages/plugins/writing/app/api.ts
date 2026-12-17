import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type WritingDocument,
  WritingDocumentSchema,
  type WritingSaved,
  WritingSavedSchema,
} from '../contract/index.ts';

/** The client bound to the daemon on screen. */
export interface WritingConnection {
  /** A stable identity for the daemon on screen: a switch of daemon starts a view from nothing. */
  readonly key: string;
  readonly client: Pick<PluginClient, 'call'>;
}

/** The prompt in effect, whether it is the built-in one, the etag a save names and what is wrong with the file. */
export const fetchWriting = async (connection: WritingConnection): Promise<WritingDocument> =>
  WritingDocumentSchema.parse(await connection.client.call('GET /v1/writing'));

/** Saves the whole prompt against the etag just read (`409` if the file moved); blank text restores the default. */
export const putWriting = async (connection: WritingConnection, text: string, etag: string): Promise<WritingSaved> =>
  WritingSavedSchema.parse(await connection.client.call('PUT /v1/writing', { body: { text, etag } }));

export const writingErrorMessage = (reason: unknown): string =>
  reason instanceof Error ? reason.message : 'The writing prompt is unavailable on this daemon.';
