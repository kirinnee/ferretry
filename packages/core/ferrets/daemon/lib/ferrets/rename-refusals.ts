import type { NameAllocationErrorCode } from '../names/types.ts';

/** Why a rename was refused: the route answers each with its own status (today's `SessionRenameFailure`). */
export type RenameFailure = 'invalid' | 'not_found' | 'taken' | 'unavailable' | 'failed';

export interface RenameRefusal {
  readonly failure: RenameFailure;
  readonly message: string;
}

/** How each allocation refusal reads as a rename refusal (today's table): a requested name never falls back. */
export const RENAME_REFUSALS: Readonly<Record<NameAllocationErrorCode, RenameFailure>> = {
  invalid_callsign: 'invalid',
  callsign_taken: 'taken',
  pool_exhausted: 'failed',
  claim_store_failed: 'unavailable',
  random_source_failed: 'failed',
};

/** The HTTP status and code each rename refusal answers with (today's `REFUSALS` table). */
export const RENAME_HTTP: Readonly<Record<RenameFailure, { readonly status: number; readonly code: string }>> = {
  invalid: { status: 400, code: 'invalid_request' },
  not_found: { status: 404, code: 'not-found' },
  taken: { status: 409, code: 'name_taken' },
  unavailable: { status: 503, code: 'name_unavailable' },
  failed: { status: 500, code: 'session_rename_failed' },
};
