/**
 * THE CONFIGURATION FILES OVER THE DAEMON'S CLIENT (docs/config-files.md), as the budget editor needs them.
 *
 * ASSUMED, NOT DECLARED HERE: the config service's `GET /v1/config/file?path=` keeps today's key, and the client reaches it by
 * key like any route. This is the ONE file to change when the kernel's routes are declared.
 */
import { z } from 'zod';
import { callRefusal, type UsageClient } from '../shell.ts';

const NonEmpty = z.string().min(1);

const ConfigIssueSchema = z.looseObject({
  path: NonEmpty,
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
  severity: z.enum(['error', 'warning']),
  message: NonEmpty,
});

/** One file as it is on disk, with its digest to edit against. */
const ConfigFileViewSchema = z.looseObject({
  path: NonEmpty,
  exists: z.boolean(),
  text: z.string(),
  etag: NonEmpty,
  /** `pending`: an edit waits for the owner (the text is then the waiting one); `invalid`: the file does not check; `ok`. */
  state: z.string().optional(),
  issues: z.array(ConfigIssueSchema).optional(),
});
export type ConfigFileView = z.infer<typeof ConfigFileViewSchema>;

/** One file as it is on disk. */
export async function readConfigFile(
  client: UsageClient,
  path: string,
  call: { readonly quiet?: true; readonly signal?: AbortSignal } = {},
): Promise<ConfigFileView> {
  return ConfigFileViewSchema.parse(await client.call('GET /v1/config/file', { query: { path }, ...call }));
}

/** What an error says, as one sentence — or that the machine did not answer. */
export const reasonOf = (cause: unknown): string => {
  const message = cause instanceof Error ? cause.message.trim() : '';
  return message === '' ? 'This machine did not answer.' : message;
};

/** The daemon's refusal code on an error, when it gave one. */
export const configErrorCode = (error: unknown): string | undefined => callRefusal(error)?.code;
