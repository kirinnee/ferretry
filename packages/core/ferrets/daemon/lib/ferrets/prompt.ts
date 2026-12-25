import type { JsonValue } from '@ferretry/std';
import type { FerretFailedTurn, FerretPrompt } from '../../../contract/index.ts';
import type { SessionState } from '../protocol/session.ts';
import type { TranscriptEvent } from '../session/peers/transcript.ts';
import { transcriptLoginEnded, transcriptUsageLimit } from '../session/peers/turn.ts';

/**
 * What the transcript's NEWEST turn failed on: the login's usage limit or its ended sign-in, read from the end by the two
 * readers that set Ferrets' own status (one source), or `undefined`. A turn that ended any other way, one that has not ended,
 * a later turn, message or call, and a limit of one model are all `undefined`. `at` is the failure record's own time. Pure.
 */
export function failedTurnOf(events: readonly TranscriptEvent[]): FerretFailedTurn | undefined {
  const limit = transcriptUsageLimit(events);
  const kind = transcriptLoginEnded(events)
    ? ('login-ended' as const)
    : limit !== undefined && limit.scope !== 'model'
      ? ('limit' as const)
      : undefined;
  if (kind === undefined) return undefined;
  const stamp = events.findLast(event => event.kind === 'error')?.timestamp;
  const at = stamp === undefined ? Number.NaN : Date.parse(stamp);
  return { kind, ...(Number.isFinite(at) ? { at } : {}) };
}

/** Every string in a JSON value passed through `mask`, keys included; the shape is kept. Pure and total. */
export function maskedStrings(value: JsonValue, mask: (text: string) => string): JsonValue {
  if (typeof value === 'string') return mask(value);
  if (Array.isArray(value)) return value.map(item => maskedStrings(item, mask));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [mask(key), maskedStrings(item as JsonValue, mask)]),
    );
  return value;
}

/**
 * The usage limit a session is parked on: only while its status is `rate_limited`, in the harness's own words (the
 * quota's notice, else the first line of the usage-limit dialog it is parked on). No words, no limit.
 */
function limitOf(
  state: Pick<SessionState, 'harnessDialog'> & Partial<Pick<SessionState, 'status' | 'quota'>>,
  mask: (text: string) => string,
): FerretPrompt['limit'] {
  if (state.status !== 'rate_limited') return undefined;
  const dialog = state.harnessDialog;
  // At its limit with no notice is a limit of ONE model (`limitedQuota`): the login is not spent, whatever a dialog says.
  const oneModel = state.quota?.atLimit === true && state.quota.limitNotice === undefined;
  const words =
    state.quota?.limitNotice ??
    (dialog?.kind === 'usage-limit' && !oneModel ? dialog.body?.split('\n')[0]?.trim() || dialog.title : undefined);
  if (words === undefined || words === '') return undefined;
  const retryAt = state.quota?.retryAt;
  return {
    notice: mask(words),
    spend: state.quota?.unavailableReason === 'spend_limit',
    ...(retryAt === undefined ? {} : { retryAt }),
  };
}

/**
 * What a ferret's state document says its pane is asking (`FerretsApi.prompt`): the recorded turn, the dialog words,
 * the permission request and the harness dialog, every string passed through `mask` (one `Redaction.read`'s
 * `scope.text`). Nothing recorded is `{}`. Pure.
 */
export function promptOf(
  state: Pick<SessionState, 'turnState' | 'turnPrompt' | 'permissionRequest' | 'harnessDialog'> &
    Partial<Pick<SessionState, 'turnStateAt'>> &
    Partial<Pick<SessionState, 'status' | 'quota'>>,
  mask: (text: string) => string,
): FerretPrompt {
  const limit = limitOf(state, mask);
  return {
    ...(limit === undefined ? {} : { limit }),
    ...(state.turnState === undefined ? {} : { turnState: state.turnState }),
    ...(state.turnStateAt === undefined ? {} : { turnStateAt: state.turnStateAt }),
    ...(state.turnPrompt === undefined ? {} : { prompt: mask(state.turnPrompt) }),
    ...(state.permissionRequest === undefined
      ? {}
      : { permissionRequest: maskedStrings(state.permissionRequest as unknown as JsonValue, mask) }),
    ...(state.harnessDialog === undefined
      ? {}
      : { dialog: maskedStrings(state.harnessDialog as unknown as JsonValue, mask) }),
  };
}
