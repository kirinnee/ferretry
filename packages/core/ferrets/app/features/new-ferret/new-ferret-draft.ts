/**
 * THE NEW-FERRET FORM'S DRAFT AND ITS REQUEST. Pure, except `startFerret`, which makes the one call.
 *
 * The typed draft is the source of truth from end to end: the runtime picker (Runtimes' panel in the offered slot) is
 * only a faster way to type the runtime's wrapper into it. `canStartFerret` gates the button and `buildStartBody` is
 * what is sent, so a wrapper the picker never mentioned still starts, and the daemon gets to accept or refuse it.
 *
 * Today's `NewSessionDraft` / `buildStartSessionRequest` (packages/pwa lib/pages/new-session.ts), renamed: the
 * runtime is the `runtime` field and the project folder the `folder` field of `POST /v1/ferrets`, which names both.
 */

import {
  type HarnessKey,
  type ConversationSource,
  type HandedTask,
  type InitialAttachment,
  ConversationSourceSchema,
  HarnessKeySchema,
  RuntimeNameSchema,
  type StartFailure,
  StartOptionsSchema,
  START_NEVER_RAN,
} from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import type { FerretsClient } from '../../lib/client.ts';

export interface NewFerretDraft {
  /** The runtime's wrapper id: what a ferret is started with. */
  runtime: string;
  folder: string;
  /**
   * The folder a project pick or `?folder=` named, exactly as registered. While `folder` still equals it, it is sent
   * verbatim (a registered path may end in a space, and a sibling without it is another folder); typed text is trimmed.
   */
  folderExact?: string;
  model: string;
  mode: 'auto' | 'interactive';
  /** Launch in the harness's fast mode. */
  fast: boolean;
  /** Start with the Claude Code Remote Control surface published. Off unless the owner opts in. */
  remoteControl: boolean;
  /** The task name the person typed; empty leaves it to be named from the first message. */
  title: string;
  prompt: string;
  /** The task the ferret is started for (a task's page handed it over), sent as `card`: the ferret gets that task. */
  task?: HandedTask;
  /** A past conversation to resume (picked from the Continue list): the harness's own id, sent as `harnessConversation`. */
  harnessConversation?: string;
  conversationSource?: ConversationSource;
  /** The harness that conversation belongs to, sent as `harness` so the daemon refuses a runtime of another harness. */
  harness?: HarnessKey;
}

export const emptyNewFerretDraft: NewFerretDraft = {
  runtime: '',
  folder: '',
  model: '',
  mode: 'auto',
  fast: false,
  remoteControl: false,
  title: '',
  prompt: '',
};

export const canStartFerret = (draft: NewFerretDraft, submitting: boolean): boolean => {
  if (submitting || draft.runtime.trim() === '' || draft.folder.trim() === '') return false;
  return draft.mode === 'interactive' || draft.prompt.trim() !== '';
};

const optionalText = (value: string): string | undefined => {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

/** The body of `POST /v1/ferrets`: who and where, then the start options flat, as the daemon parses them. */
const StartBodySchema = z.strictObject({
  ...StartOptionsSchema.shape,
  runtime: RuntimeNameSchema,
  folder: z.string().min(1).max(4_096),
  prompt: z.string().max(200_000).optional(),
  harnessConversation: z.string().min(1).max(256).optional(),
  conversationSource: ConversationSourceSchema.optional(),
  harness: HarnessKeySchema.optional(),
});
export type StartBody = z.infer<typeof StartBodySchema>;

export function buildStartBody(draft: NewFerretDraft, files: readonly InitialAttachment[] = []): StartBody {
  const exact = draft.folderExact !== undefined && draft.folderExact === draft.folder && draft.folder.trim() !== '';
  const folder = exact ? draft.folder : optionalText(draft.folder);
  const model = optionalText(draft.model);
  const title = optionalText(draft.title);
  const prompt = optionalText(draft.prompt);
  return StartBodySchema.parse({
    runtime: draft.runtime.trim(),
    // Required by the daemon: a ferret works in a folder. An empty one is refused here with the daemon's own wording.
    folder: folder ?? '',
    ...(model === undefined ? {} : { model }),
    mode: draft.mode,
    ...(draft.fast ? { fast: true } : {}),
    ...(draft.remoteControl ? { remoteControl: true } : {}),
    ...(title === undefined ? {} : { title }),
    ...(prompt === undefined ? {} : { prompt }),
    ...(draft.task === undefined ? {} : { card: draft.task.id }),
    ...(draft.harnessConversation === undefined ? {} : { harnessConversation: draft.harnessConversation }),
    ...(draft.conversationSource === undefined ? {} : { conversationSource: draft.conversationSource }),
    ...(draft.harness === undefined ? {} : { harness: draft.harness }),
    // The files held in the box travel INLINE as base64 in the start body (the daemon bounds them: sixteen files, 32 MiB decoded).
    ...(files.length === 0 ? {} : { initialAttachments: files.map(file => ({ ...file })) }),
  });
}

const StartedSchema = z.object({ id: z.string().min(1), notice: z.string().min(1).optional() });

/** A started ferret: its id, and the daemon's one sentence when it went on without something the start asked for. */
export interface StartedFerret {
  readonly id: string;
  readonly notice?: string;
}

const startedOf = (answer: unknown): StartedFerret => {
  const { id, notice } = StartedSchema.parse(answer);
  return notice === undefined ? { id } : { id, notice };
};

/**
 * ONE ATTEMPT AT A START: the request id and the exact body text it was sent with. A start is idempotent on its request id
 * AND body, so an attempt whose answer was lost must be repeated with the SAME id and body (the daemon then answers the
 * ferret it already started), never with a new id, which would start a second ferret.
 */
export interface StartAttempt {
  readonly requestId: string;
  /** The body as sent: what the recovery read's digest is taken of. Empty for a start restored after a reload that carried files (only the digest was kept). */
  readonly payload: string;
  /** The SHA-256 of the body, when it is known: always for a start with files (see {@link keepableAttempt}). */
  readonly digest?: string;
  /** The body carried files: the attempt is kept as a digest, never as the body. */
  readonly withFiles?: true;
  /** The SHA-256 of the words (prompt and title) this start was SENT with: what a reload compares the words now with. Absent counts as changed. */
  readonly words?: string;
}

/** The digest of the words a draft is sent with. */
export const wordsDigest = async (draft: {
  readonly prompt: string;
  readonly title: string;
}): Promise<string | undefined> => await sha256Hex(JSON.stringify([draft.prompt, draft.title])).catch(() => undefined);

/** The attempt with its digest worked out (a start with files is kept by it). Without WebCrypto the attempt is returned as it was. */
export async function sealedAttempt(attempt: StartAttempt): Promise<StartAttempt> {
  if (attempt.withFiles !== true || attempt.digest !== undefined) return attempt;
  const digest = await sha256Hex(attempt.payload).catch(() => undefined);
  return digest === undefined ? attempt : { ...attempt, digest };
}

/** A kept attempt read back: a body kept whole, or (a start that carried files) only its id and digest. */
export function restoredAttempt(kept: {
  readonly requestId: string;
  readonly payload?: string | undefined;
  readonly digest?: string | undefined;
  readonly words?: string | undefined;
}): StartAttempt {
  return {
    requestId: kept.requestId,
    payload: kept.payload ?? '',
    ...(kept.digest === undefined ? {} : { digest: kept.digest }),
    ...(kept.payload === undefined ? { withFiles: true as const } : {}),
    ...(kept.words === undefined ? {} : { words: kept.words }),
  };
}

/** A start restored after a reload that carried files: only its digest is left. */
export const isRestoredWithFiles = (attempt: StartAttempt | undefined): attempt is StartAttempt =>
  attempt !== undefined && attempt.withFiles === true && attempt.payload === '' && attempt.digest !== undefined;

/**
 * A start with files whose body is the held start's (the same digest): it takes the HELD request id, so the daemon answers the ferret it
 * already has instead of starting a second one. Any other body keeps its own id.
 */
export function adoptHeld(sealed: StartAttempt, held: StartAttempt | undefined): StartAttempt {
  if (!isRestoredWithFiles(held)) return sealed;
  return sealed.digest !== undefined && sealed.digest === held.digest
    ? { ...sealed, requestId: held.requestId }
    : sealed;
}

/** What may stand in the browser's store: a start with files is only its id and digest (never the files). Without a digest it is not kept at all. */
export function keepableAttempt(
  attempt: StartAttempt,
):
  | { readonly requestId: string; readonly payload?: string; readonly digest?: string; readonly words?: string }
  | undefined {
  const words = attempt.words === undefined ? {} : { words: attempt.words };
  if (attempt.withFiles !== true) return { requestId: attempt.requestId, payload: attempt.payload, ...words };
  return attempt.digest === undefined ? undefined : { requestId: attempt.requestId, digest: attempt.digest, ...words };
}

/**
 * The attempt a submit of `draft` is. A resubmit of the same draft (the body is the same) is the held attempt, id and all;
 * a draft that changed is a genuinely new start and gets a fresh id. `held` is the last attempt that has not succeeded.
 */
export function startAttemptFor(
  draft: NewFerretDraft,
  held?: StartAttempt,
  files: readonly InitialAttachment[] = [],
): StartAttempt {
  const payload = JSON.stringify(buildStartBody(draft, files));
  if (held !== undefined && held.payload === payload) return held;
  return { requestId: crypto.randomUUID(), payload, ...(files.length === 0 ? {} : { withFiles: true as const }) };
}

/** Whether the daemon answered that this attempt's ferret failed at its start and is stopped, so its id can never start one. */
export const startIsOver = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === START_NEVER_RAN;

/** The daemon's own reasons for not starting a ferret (`StartFailure`): with one of these, none came of the request. */
const START_REFUSALS: ReadonlySet<unknown> = new Set<StartFailure['code'] | typeof START_NEVER_RAN>([
  'refused',
  'folder',
  'unservable_model',
  'harness_not_installed',
  'state_home',
  'state_home_unresolved',
  'login_unavailable',
  START_NEVER_RAN,
]);

/**
 * Whether the START itself was refused. A 401, 403 or 429 is not that: it is answered before the start is looked at, and the
 * same request sent a moment before, whose answer was lost, may have started the ferret.
 */
export const startWasRefused = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && START_REFUSALS.has(error.code);

/** Whether a call died without an answer from the daemon (a dropped carrier, a network error, a deadline): the start may still have happened. */
function lostAnswer(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ((error as { carrier?: unknown }).carrier === true) return true;
  return error instanceof Error && !('status' in error);
}

const sha256Hex = async (text: string): Promise<string | undefined> => {
  if (globalThis.crypto?.subtle === undefined) return undefined;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
};

/** The daemon's record of the start that carried this attempt, or `undefined` when it knows none (or did not answer). */
async function recordOfAttempt(client: FerretsClient, attempt: StartAttempt): Promise<unknown> {
  const digest = attempt.digest ?? (await sha256Hex(attempt.payload).catch(() => undefined));
  if (digest === undefined) return undefined;
  return await client
    .call('GET /v1/ferrets/by-request/:requestId', {
      params: { requestId: attempt.requestId },
      query: { payload: digest },
    })
    .catch(() => undefined);
}

/** A ferret that is up. One still `starting` may yet fail, and a `stopped` one may never have run: neither confirms a start. */
const UpSchema = z.object({
  id: z.string().min(1),
  state: z.string().refine(at => at !== 'starting' && at !== 'stopped'),
});

/** The ferret this attempt started, in ANY state (also one still starting). A question only: it never starts one. */
export async function knownByAttempt(client: FerretsClient, attempt: StartAttempt): Promise<string | undefined> {
  const known = z.object({ id: z.string().min(1) }).safeParse(await recordOfAttempt(client, attempt));
  return known.success ? known.data.id : undefined;
}

/** The ferret this attempt started, once it is up. A question only: it never starts one. */
export async function startedByAttempt(client: FerretsClient, attempt: StartAttempt): Promise<string | undefined> {
  const up = UpSchema.safeParse(await recordOfAttempt(client, attempt));
  return up.success ? up.data.id : undefined;
}

/**
 * Starts the ferret the draft describes and answers its id (and the daemon's notice, when it started without Fast).
 * A refusal throws with the daemon's sentence.
 *
 * A start is idempotent on its request id (the daemon answers 400 `missing_request_id` to one with none), so the call carries
 * one: the attempt's, or a fresh one. If the answer was lost the start may well have succeeded, so the same POST is sent
 * once more and then the daemon is asked which ferret that request id started (the CLI's recovery, `by-request`); only if
 * that finds nothing is the original failure thrown, and the person's resubmit reuses the same attempt.
 */
export async function startFerret(
  client: FerretsClient,
  draft: NewFerretDraft,
  attempt: StartAttempt | string = crypto.randomUUID(),
  files: readonly InitialAttachment[] = [],
): Promise<StartedFerret> {
  const payload = typeof attempt === 'string' ? JSON.stringify(buildStartBody(draft, files)) : attempt.payload;
  const requestId = typeof attempt === 'string' ? attempt : attempt.requestId;
  // One body snapshot for both POSTs and the digest: the bytes the daemon hashes are the bytes sent.
  const init = { body: JSON.parse(payload) as unknown, headers: { 'x-fy-request-id': requestId } };
  let original: unknown;
  try {
    return startedOf(await client.call('POST /v1/ferrets', init));
  } catch (error) {
    if (!lostAnswer(error)) throw error;
    original = error;
  }
  try {
    return startedOf(await client.call('POST /v1/ferrets', init));
  } catch (error) {
    if (!lostAnswer(error)) throw error;
  }
  const record = StartedSchema.safeParse(await recordOfAttempt(client, { requestId, payload }));
  if (!record.success) throw original;
  return startedOf(record.data);
}
