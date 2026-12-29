/**
 * THE CONFIGURATION FILES OVER THE KERNEL'S ROUTES (docs/config-files.md), as Settings › Files needs them: what every
 * declared file stands at (`GET /v1/config/status`), one file (`GET /v1/config/file`), an edit against the etag it was
 * read at (`PUT /v1/config/file`) and the owner's confirmation of an edit held for them (`POST /v1/config/confirm`).
 * Gate answers per file who may read, write or confirm it. The shell client carries no headers, so the etag travels in
 * the body. A file names secrets only as `${secret:NAME}`: the kernel refuses a raw value and never returns one.
 */
import { z } from 'zod';
import { callFailure, type KernelClient, reasonOf } from '../lib/client.ts';

export { reasonOf };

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

/** An edit held for the owner: the tighter version stays in effect until it is confirmed. */
const ConfigPendingSchema = z.looseObject({
  path: NonEmpty,
  etag: NonEmpty,
  changes: z.array(NonEmpty).min(1),
  /** Whether it is the file's removal. Older daemons do not say: the card then words it "A change to". */
  removal: z.boolean().optional(),
  /** The Request the daemon raised for it, and one sentence on who made the edit (the ferret by callsign), when it knows them. */
  ask: NonEmpty.optional(),
  madeByLine: NonEmpty.optional(),
  /** The person's own save, no ferret's: the Requests window opens at once on the device they pressed on. */
  ownSave: z.boolean().optional(),
  /** The ferret that made it, by callsign (or short id). */
  ferretName: NonEmpty.optional(),
  /** The session id of that ferret, so its chat can draw the card where it asked. */
  ferret: NonEmpty.optional(),
  alsoOwnSave: z.boolean().optional(),
  alsoOutside: z.boolean().optional(),
  alone: z.boolean().optional(),
  /** The maker whose held files are asked about together with this one (one item, one passkey touch); absent: it stands alone. */
  set: NonEmpty.optional(),
});
export type ConfigPending = z.infer<typeof ConfigPendingSchema>;

const CONFIG_FILE_STATES = ['ok', 'invalid', 'pending'] as const;
export type ConfigFileState = (typeof CONFIG_FILE_STATES)[number];

const ConfigFileSummarySchema = z.looseObject({
  path: NonEmpty,
  /** The plugin that declared the file. */
  kind: NonEmpty,
  state: z.enum(CONFIG_FILE_STATES),
});

/** `GET /v1/config/status`. */
const ConfigStatusViewSchema = z.looseObject({
  directory: NonEmpty,
  files: z.array(ConfigFileSummarySchema),
  issues: z.array(ConfigIssueSchema),
  pending: z.array(ConfigPendingSchema),
});
export type ConfigStatusView = z.infer<typeof ConfigStatusViewSchema>;

/** One file as it is on disk, with the etag to edit it against. */
const ConfigFileViewSchema = z.looseObject({
  path: NonEmpty,
  absolutePath: NonEmpty.optional(),
  exists: z.boolean(),
  text: z.string(),
  etag: NonEmpty,
  issues: z.array(ConfigIssueSchema).optional(),
});
export type ConfigFileView = z.infer<typeof ConfigFileViewSchema>;

/** What a write did: `applied` (in effect now), or `pending` (written, held for the owner's confirmation). */
const ConfigFilePutResultSchema = z.looseObject({
  path: NonEmpty,
  etag: NonEmpty,
  outcome: z.enum(['applied', 'pending']),
  pending: ConfigPendingSchema.optional(),
});
export type ConfigFilePutResult = z.infer<typeof ConfigFilePutResultSchema>;

const ConfigConfirmResultSchema = z.looseObject({
  path: NonEmpty,
  confirmed: z.boolean(),
  reason: z.string().optional(),
});
const ConfigDiscardResultSchema = z.looseObject({ path: NonEmpty, discarded: z.boolean() });

/** The body of a `422 config_invalid` refusal: its sentence and the located issues. */
const ConfigInvalidBodySchema = z.looseObject({ error: NonEmpty, issues: z.array(ConfigIssueSchema) });
type ConfigInvalidBody = z.infer<typeof ConfigInvalidBodySchema>;

/**
 * `pressed`: the read is a person's own press (a "Try again" after a refused read), so it asks for the passkey at once,
 * even after a Cancel; every other read is the page's and never opens the prompt by itself (A555 r7).
 */
export async function readConfigStatus(client: KernelClient, pressed = false): Promise<ConfigStatusView> {
  return ConfigStatusViewSchema.parse(await client.call('GET /v1/config/status', pressed ? { quiet: false } : {}));
}

export async function readConfigFile(client: KernelClient, path: string, pressed = false): Promise<ConfigFileView> {
  return ConfigFileViewSchema.parse(
    await client.call('GET /v1/config/file', { query: { path }, ...(pressed ? { quiet: false } : {}) }),
  );
}

/** Writes one file against the etag it was edited from; the daemon refuses a file that moved since. */
export async function writeConfigFile(
  client: KernelClient,
  path: string,
  text: string,
  etag: string,
): Promise<ConfigFilePutResult> {
  return ConfigFilePutResultSchema.parse(await client.call('PUT /v1/config/file', { body: { path, text, etag } }));
}

/** What a confirm says when the edit it named is no longer the one waiting. */
const STALE_CONFIRM =
  'That edit is no longer the one waiting — the file changed since. Review it again before confirming.';

/**
 * Confirms one held edit and says what happened, never throwing: `null` is "confirmed", a sentence is why it was not.
 * A passkey, when the daemon asks for one, is raised by the shell around the call.
 */
export async function confirmHeld(
  client: KernelClient,
  pending: Pick<ConfigPending, 'path' | 'etag'>,
): Promise<string | null> {
  try {
    const result = ConfigConfirmResultSchema.parse(
      await client.call('POST /v1/config/confirm', { body: { path: pending.path, etag: pending.etag } }),
    );
    // A hold that says you cannot allow it here says so itself; any other `false` is a stale request.
    return result.confirmed ? null : (result.reason ?? STALE_CONFIRM);
  } catch (cause) {
    return reasonOf(cause);
  }
}

/** What the first try of an Allow came to: it went through, it was refused for a reason, or the machine wants the passkey first (no minute is running, or this act always asks). */
export type HeldAnswer =
  | { readonly kind: 'done' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | { readonly kind: 'step-up' };

/**
 * Tries to confirm one held edit and says which of the three it came to, never throwing. The machine itself decides whether the passkey minute covers this
 * act: only a refusal that wants the passkey is a `step-up`; the caller then asks for it once and sends the same confirm once more.
 */
export async function tryConfirmHeld(
  client: KernelClient,
  pending: Pick<ConfigPending, 'path' | 'etag'>,
): Promise<HeldAnswer> {
  try {
    const result = ConfigConfirmResultSchema.parse(
      await client.call('POST /v1/config/confirm', { body: { path: pending.path, etag: pending.etag } }),
    );
    return result.confirmed ? { kind: 'done' } : { kind: 'failed', sentence: result.reason ?? STALE_CONFIRM };
  } catch (cause) {
    return StepUpBodySchema.safeParse((cause as { readonly body?: unknown } | null)?.body).success
      ? { kind: 'step-up' }
      : { kind: 'failed', sentence: reasonOf(cause) };
  }
}

/** What a refusal says when the change it named is no longer the one waiting. */
const STALE_DISCARD =
  'That change is no longer the one waiting — the file changed since. It was read again; review it before deciding.';

/**
 * Drops one held edit (the file goes back to the version in effect) and says what happened, never throwing: `null` is
 * "dropped", a sentence is why it was not. It only tightens, so the daemon asks for no passkey of its own.
 */
export async function discardHeld(
  client: KernelClient,
  pending: Pick<ConfigPending, 'path' | 'etag'>,
): Promise<string | null> {
  try {
    const result = ConfigDiscardResultSchema.parse(
      await client.call('POST /v1/config/discard', { body: { path: pending.path, etag: pending.etag } }),
    );
    return result.discarded ? null : STALE_DISCARD;
  } catch (cause) {
    return reasonOf(cause);
  }
}

/** What happened to one file of a list (`POST /v1/config/confirm-set`, `discard-set`): the daemon's own word per file. */
const SET_OUTCOMES = ['confirmed', 'discarded', 'changed', 'gone', 'alone', 'cannot', 'refused'] as const;
type SetOutcome = (typeof SET_OUTCOMES)[number];
const ConfigSetResultSchema = z.looseObject({
  results: z.array(z.looseObject({ path: NonEmpty, outcome: z.enum(SET_OUTCOMES) })),
});
export interface SetFileResult {
  readonly path: string;
  readonly outcome: SetOutcome;
}
/** The answer of a list: what became of each file; or the passkey the list needs (bound to the list); or why nothing was sent. */
export type SetAnswer =
  | { readonly kind: 'answered'; readonly results: readonly SetFileResult[] }
  | { readonly kind: 'step-up'; readonly subject: string }
  | { readonly kind: 'failed'; readonly sentence: string };

const StepUpBodySchema = z.looseObject({
  code: z.literal('grant_step_up_required'),
  demand: z.looseObject({ subject: NonEmpty.optional() }),
});

/** The subject a step-up demand names, when the refusal is one. */
const stepUpSubject = (error: unknown): string | undefined => {
  const parsed = StepUpBodySchema.safeParse((error as { readonly body?: unknown } | null)?.body);
  return parsed.success ? parsed.data.demand.subject : undefined;
};

async function sendSet(
  client: KernelClient,
  route: 'POST /v1/config/confirm-set' | 'POST /v1/config/discard-set',
  items: readonly Pick<ConfigPending, 'path' | 'etag'>[],
): Promise<SetAnswer> {
  try {
    const answer = ConfigSetResultSchema.parse(
      await client.call(route, { body: { items: items.map(item => ({ path: item.path, etag: item.etag })) } }),
    );
    return { kind: 'answered', results: answer.results };
  } catch (cause) {
    const subject = stepUpSubject(cause);
    return subject === undefined ? { kind: 'failed', sentence: reasonOf(cause) } : { kind: 'step-up', subject };
  }
}

/**
 * Puts a LIST of held edits into effect with ONE passkey: each file is named with the etag it was drawn with. A first answer of
 * `step-up` names the subject the passkey must be proved for (the daemon makes it from this very list); prove it and send the
 * same list again.
 */
export const confirmSetHeld = (client: KernelClient, items: readonly Pick<ConfigPending, 'path' | 'etag'>[]) =>
  sendSet(client, 'POST /v1/config/confirm-set', items);

/** Drops a list of held edits (it only tightens: no passkey). */
export const discardSetHeld = (client: KernelClient, items: readonly Pick<ConfigPending, 'path' | 'etag'>[]) =>
  sendSet(client, 'POST /v1/config/discard-set', items);

/** The located issues a `422 config_invalid` refusal carries; `undefined` for any other error. */
export const configInvalidBody = (error: unknown): ConfigInvalidBody | undefined => {
  const parsed = ConfigInvalidBodySchema.safeParse((error as { readonly body?: unknown } | null)?.body);
  return parsed.success ? parsed.data : undefined;
};

/** The daemon's refusal code on an error, when it gave one. */
export const configErrorCode = (error: unknown): string | undefined => {
  const code = callFailure(error)?.code;
  return typeof code === 'string' ? code : undefined;
};
