/**
 * `PATCH /v1/warden/config` when the save also names logins to mark: the order of the steps of the route, kept out of
 * `routes.ts`. It checks the logins exist, opens ONE loosening act when a mark is GIVEN (the passkey window names the logins and
 * what the settings loosen), and runs the save.
 */
import { ApiError, jsonResponse, type CallContext, type PlainApiResponse } from '@ferretry/kernel/contract';
import { openLooseningAct } from '@ferretry/core-gate/contract';
import { listWords } from '../../contract/held-words.ts';
import type { WardenAutoMoveLogins } from '../../contract/one-press.ts';
import type { WardenConfigView } from '../../contract/wire.ts';
import { WardenConfigHeld, WardenConfigMoved, WardenConfigRefused } from '../adapters/index.ts';
import { NotWritten } from './one-press.ts';
import type { WardenOnePress } from './one-press-wiring.ts';

export interface OnePressSaveInput {
  readonly call: CallContext;
  readonly onePress: WardenOnePress | undefined;
  readonly marks: WardenAutoMoveLogins;
  readonly patch: Record<string, unknown>;
  readonly nameJevKey: boolean;
  readonly updateConfig: (patch: never, options: { nameJevKey: boolean }) => Promise<WardenConfigView>;
  readonly config: () => Promise<WardenConfigView>;
}

/** The sentence the passkey window shows: which logins, and what else this save loosens. */
export function actWords(allow: readonly string[], loosened: readonly string[]): string {
  const names = listWords(allow.map(id => `“${id}”`));
  return loosened.length === 0
    ? `allow automatic moves for ${names}`
    : `allow automatic moves for ${names}; this save also loosens: ${loosened.join('; ')}`;
}

export async function savePressed(input: OnePressSaveInput): Promise<PlainApiResponse> {
  const { onePress, marks, patch, nameJevKey } = input;
  if (onePress === undefined || !onePress.available())
    throw new ApiError(
      503,
      'logins are not available here, so no login can be marked; nothing was saved',
      'plugin_unavailable',
    );
  const effect = await onePress.effectOf(marks);
  const hasSettings = nameJevKey || Object.values(patch).some(value => value !== undefined);
  // Only a mark GIVEN loosens by itself; marks taken away and a settings write that loosens are judged as ever.
  const act =
    effect.allow.length > 0
      ? openLooseningAct(input.call, actWords(effect.allow, hasSettings ? onePress.loosens(patch) : []))
      : undefined;
  if (act !== undefined && 'refused' in act) return act.refused;
  try {
    let view: WardenConfigView | undefined;
    const done = await onePress.run(
      effect,
      hasSettings
        ? async () => {
            try {
              view = await input.updateConfig(patch as never, { nameJevKey });
            } catch (error) {
              // Refused, moved or held BEFORE a byte was written: this file reads "not saved", never "may be in effect".
              if (
                error instanceof WardenConfigRefused ||
                error instanceof WardenConfigMoved ||
                error instanceof WardenConfigHeld
              )
                throw new NotWritten(error.message);
              throw error;
            }
            return view.held ?? [];
          }
        : undefined,
    );
    const base = view ?? (await input.config());
    return jsonResponse({
      ...base,
      ...(done.held.length > 0 ? { held: [...done.held] } : {}),
      onePress: done.report,
    });
  } finally {
    act?.end();
  }
}
