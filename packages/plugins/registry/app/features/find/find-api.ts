/**
 * The browser's half of `GET /v1/registry-find` and `GET /v1/registry-find/:id`: one page of an answer, and one row with
 * the sheet it opens. Every answer is parsed by the contract's own schema before anything is shown; a page that does not
 * parse is a failure, never a half-drawn list.
 */

import { DaemonCallError } from '@ferretry/app';
import { z } from 'zod';
import { type RegistryFindAnswer, RegistryFindAnswerSchema, RegistryFindItemSchema } from '../../../contract/index.ts';
import type { RegistryClient } from '../../lib/registry-client.ts';
import { type FailureKind, type FindFilter, findQueryString } from './find-model.ts';

export async function readFindPage(
  client: RegistryClient,
  filter: FindFilter,
  cursor?: string,
): Promise<RegistryFindAnswer> {
  return await client.request(findQueryString(filter, cursor), RegistryFindAnswerSchema);
}

/** What the engine's refusal means to the screen. */
export type FindRefusal =
  /** The index is not ready (503 `find_unavailable`): the screen says it is indexing and asks again. */
  | { readonly kind: 'indexing' }
  /** The cursor is no longer good (400 `invalid_cursor`): the screen starts again from the first page. */
  | { readonly kind: 'cursor' }
  | { readonly kind: FailureKind };

const isOffline = (): boolean => globalThis.navigator?.onLine === false;

export function refusalOf(error: unknown): FindRefusal {
  if (error instanceof DaemonCallError) {
    if (error.code === 'find_unavailable') return { kind: 'indexing' };
    if (error.code === 'invalid_cursor') return { kind: 'cursor' };
    if (error.carrier === true) return { kind: isOffline() ? 'offline' : 'unreachable' };
    return { kind: 'failed' };
  }
  return { kind: isOffline() ? 'offline' : 'failed' };
}

// ── Opening a row ────────────────────────────────────────────────────────────────────────────────

/**
 * Which EXISTING review sheet a row opens, and with which references. The engine says so; the app never works it out from
 * a list's name or an item's text. A target this app does not know is not guessed at: the row says it cannot be reviewed
 * from here.
 */
export const FindOpenTargetSchema = z.discriminatedUnion('sheet', [
  /** An item of a registry this browser is a member of: the same sheet "Add skills" opens. */
  z.strictObject({
    sheet: z.literal('shared-item'),
    publisher: z.string().min(1),
    registryId: z.string().min(1),
    itemId: z.string().min(1),
  }),
]);
export type FindOpenTarget = z.infer<typeof FindOpenTargetSchema>;

export const FindOpenedSchema = z.object({
  item: RegistryFindItemSchema,
  /** Absent, or a target this app does not know, means there is nothing to open from here. */
  open: z.unknown().optional(),
});

/** `GET /v1/registry-find/:id`. A route this machine does not declare yet throws, and the caller says so in one line. */
export async function readFindOpening(client: RegistryClient, id: string): Promise<FindOpenTarget | undefined> {
  const opened = await client.request(`/v1/registry-find/${encodeURIComponent(id)}`, FindOpenedSchema);
  const target = FindOpenTargetSchema.safeParse(opened.open);
  return target.success ? target.data : undefined;
}
