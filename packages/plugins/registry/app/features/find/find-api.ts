/**
 * The browser's half of `GET /v1/registry-find` and `GET /v1/registry-find/:id`: one page of an answer, and one row with
 * the sheet it opens. Every answer is parsed by the contract's own schema before anything is shown; a page that does not
 * parse is a failure, never a half-drawn list.
 */

import { DaemonCallError } from '@ferretry/app';
import {
  type RegistryFindAnswer,
  RegistryFindAnswerSchema,
  type RegistryFindOpen,
  RegistryFindOpenedSchema,
} from '../../../contract/index.ts';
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
 * `GET /v1/registry-find/:id`: which EXISTING review sheet a row opens, and with which references. The engine says so; the
 * app never works it out from a list's name or an item's text. A row with no target, or one this app does not draw
 * (`public-item`), is not guessed at: it says it cannot be reviewed from here.
 */
export async function readFindOpening(client: RegistryClient, id: string): Promise<RegistryFindOpen | undefined> {
  const opened = await client.request(`/v1/registry-find/${encodeURIComponent(id)}`, RegistryFindOpenedSchema);
  return opened.open;
}
