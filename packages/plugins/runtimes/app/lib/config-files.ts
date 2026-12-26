/**
 * ONE CONFIGURATION FILE OVER THE KERNEL'S ROUTES (docs/config-files.md, D2 #3), as "Edit as YAML" needs it: read
 * (`GET /v1/config/file`), write against the etag it was read at (`PUT /v1/config/file`) and confirm an edit held for
 * the owner (`POST /v1/config/confirm`). The routes are the kernel's (`@ferretry/kernel/plugin`); Runtimes declares
 * none of them, and Gate answers per file who may read, write or confirm it. The shell client carries no headers, so
 * the etag travels in the body. A file names secrets only as `${secret:NAME}`: the kernel refuses a raw value.
 */
import { z } from 'zod';
import { callFailure, type RuntimesClient } from './client.ts';

const NonEmpty = z.string().min(1);

const ConfigIssueSchema = z.looseObject({
  path: NonEmpty,
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
  severity: z.enum(['error', 'warning']),
  message: NonEmpty,
  fix: z.string().optional(),
});
export type ConfigIssue = z.infer<typeof ConfigIssueSchema>;

/** One file as it is on disk, with the etag to edit it against. */
const ConfigFileViewSchema = z.looseObject({
  path: NonEmpty,
  absolutePath: NonEmpty.optional(),
  exists: z.boolean(),
  text: z.string(),
  etag: NonEmpty,
  /** `pending` while an edit of the file waits for the owner: what is on disk is then not what is in effect. */
  state: z.string().optional(),
  issues: z.array(ConfigIssueSchema).optional(),
});
export type ConfigFileView = z.infer<typeof ConfigFileViewSchema>;

/** An edit held for the owner: the tighter version stays in effect until it is confirmed. */
const ConfigPendingSchema = z.looseObject({ path: NonEmpty, etag: NonEmpty, changes: z.array(NonEmpty).min(1) });
export type ConfigPending = z.infer<typeof ConfigPendingSchema>;

/** What a write did: `applied` (in effect now), or `pending` (written, held for the owner's confirmation). */
const ConfigFilePutResultSchema = z.looseObject({
  path: NonEmpty,
  etag: NonEmpty,
  outcome: z.enum(['applied', 'pending']),
  pending: ConfigPendingSchema.optional(),
});
export type ConfigFilePutResult = z.infer<typeof ConfigFilePutResultSchema>;

/** What a removal did: `removed` (gone now), or `pending` (still in effect, held for the owner's confirmation). */
const ConfigFileRemoveResultSchema = z.looseObject({ path: NonEmpty, outcome: z.enum(['removed', 'pending']) });
export type ConfigFileRemoveResult = z.infer<typeof ConfigFileRemoveResultSchema>;

const ConfigConfirmResultSchema = z.looseObject({ path: NonEmpty, confirmed: z.boolean() });

/** The body of a `422 config_invalid` refusal: its sentence and the located issues. */
const ConfigInvalidBodySchema = z.looseObject({ error: NonEmpty, issues: z.array(ConfigIssueSchema) });
type ConfigInvalidBody = z.infer<typeof ConfigInvalidBodySchema>;

export async function readConfigFile(client: RuntimesClient, path: string): Promise<ConfigFileView> {
  return ConfigFileViewSchema.parse(await client.call('GET /v1/config/file', { query: { path } }));
}

/**
 * Whether the machine says that nothing is there: no file on disk AND nothing of it in effect. A removal that waits, and a
 * file that cannot be read, are off the disk too, while the last good version stays in effect (`pending`, `invalid`).
 */
export const nothingThere = (file: Pick<ConfigFileView, 'exists' | 'state'>): boolean =>
  !file.exists && file.state === 'ok';

/**
 * What a save comes to when the text on disk already says what was asked, so nothing is written: in effect only when the
 * file is the version in effect. One that waits holds a waiting text, and one that does not check is not in effect at all.
 */
export const alreadySaid = (file: Pick<ConfigFileView, 'state'>): 'applied' | 'broken' | 'held' =>
  file.state === 'pending' ? 'held' : file.state === 'invalid' ? 'broken' : 'applied';

/** Writes one file against the etag it was edited from; the daemon refuses a file that moved since. */
export async function writeConfigFile(
  client: RuntimesClient,
  path: string,
  text: string,
  etag: string,
): Promise<ConfigFilePutResult> {
  return ConfigFilePutResultSchema.parse(await client.call('PUT /v1/config/file', { body: { path, text, etag } }));
}

/** Removes one file at the version it was read at; the daemon refuses one that moved since, and a removal that loosens is held. */
export async function removeConfigFile(
  client: RuntimesClient,
  path: string,
  etag: string,
): Promise<ConfigFileRemoveResult> {
  return ConfigFileRemoveResultSchema.parse(await client.call('DELETE /v1/config/file', { query: { path, etag } }));
}

/** What an error says, as one sentence — or that the machine did not answer. */
export const reasonOf = (cause: unknown): string => {
  const message = cause instanceof Error ? cause.message.trim() : '';
  return message === '' ? 'This machine did not answer.' : message;
};

/** What a confirm says when the edit it named is no longer the one waiting. */
const STALE_CONFIRM =
  'That edit is no longer the one waiting — the file changed since. Review it again before confirming.';

/**
 * Confirms one held edit and says what happened, never throwing: `null` is "confirmed", a sentence is why it was
 * not. A passkey, when the daemon asks for one, is raised by the shell around the call.
 */
export async function confirmHeld(
  client: RuntimesClient,
  pending: Pick<ConfigPending, 'path' | 'etag'>,
): Promise<string | null> {
  try {
    const result = ConfigConfirmResultSchema.parse(
      await client.call('POST /v1/config/confirm', { body: { path: pending.path, etag: pending.etag } }),
    );
    return result.confirmed ? null : STALE_CONFIRM;
  } catch (cause) {
    return reasonOf(cause);
  }
}

/** The located issues a `422 config_invalid` refusal carries; `undefined` for any other error. */
export const configInvalidBody = (error: unknown): ConfigInvalidBody | undefined => {
  const parsed = ConfigInvalidBodySchema.safeParse((error as { readonly body?: unknown } | null)?.body);
  return parsed.success ? parsed.data : undefined;
};

/** Whether a read was refused because no plugin that is on has such a file (the kernel's 400 for an undeclared path). */
export const noSuchFile = (error: unknown): boolean =>
  callFailure(error)?.status === 400 && configErrorCode(error) === 'bad_request';

/** The daemon's refusal code on an error, when it gave one. */
export const configErrorCode = (error: unknown): string | undefined => {
  const code = callFailure(error)?.code;
  return typeof code === 'string' ? code : undefined;
};

/** Which configuration files this machine has, and how each stands (`GET /v1/config/status`): names and states only. */
const ConfigStatusViewSchema = z.looseObject({
  files: z.array(z.looseObject({ path: NonEmpty, state: z.string() })),
  /** The located problems of the files that do not check, when the daemon lists them (a line and a sentence, never a value). */
  issues: z.array(ConfigIssueSchema).optional(),
  /** Edits held for the owner; `removal` when the held edit is the file's removal. */
  pending: z.array(z.looseObject({ path: NonEmpty, removal: z.boolean().optional() })).optional(),
});
export type ConfigStatusView = z.infer<typeof ConfigStatusViewSchema>;

export async function readConfigStatus(client: RuntimesClient): Promise<ConfigStatusView> {
  return ConfigStatusViewSchema.parse(await client.call('GET /v1/config/status'));
}
