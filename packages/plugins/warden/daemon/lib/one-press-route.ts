/**
 * `PATCH /v1/warden/config` when the save also names logins to mark: the order of the steps of the route, kept out of
 * `routes.ts`. It checks the logins exist, opens ONE loosening act when a mark is GIVEN (the passkey window names the logins and
 * what the settings loosen), and runs the save.
 */
import { ApiError, jsonResponse, type CallContext, type PlainApiResponse } from '@ferretry/kernel/contract';
import { isFerretCall, openLooseningAct } from '@ferretry/core-gate/contract';
import { listWords } from '../../contract/held-words.ts';
import type { WardenAutoMoveLogins } from '../../contract/one-press.ts';
import type { WardenConfigView } from '../../contract/wire.ts';
import type { WardenOnePress } from './one-press-wiring.ts';

export interface OnePressSaveInput {
  readonly call: CallContext;
  readonly onePress: WardenOnePress | undefined;
  readonly marks: WardenAutoMoveLogins;
  readonly patch: Record<string, unknown>;
  readonly nameJevKey: boolean;
  /** The settings write. A refusal that says nothing was written must come out as `NotWritten` (the route wraps it). */
  readonly updateConfig: (patch: never, options: { nameJevKey: boolean }) => Promise<WardenConfigView>;
  readonly config: () => Promise<WardenConfigView>;
}

/**
 * The sentence the passkey window shows: which logins, what else this save loosens, and (when the same save names the Jev key)
 * that the key can spend money.
 */
function actWords(allow: readonly string[], loosened: readonly string[], nameJevKey: boolean): string {
  const parts: string[] = [];
  if (allow.length > 0) parts.push(`allow automatic moves for ${listWords(allow.map(id => `“${id}”`))}`);
  if (nameJevKey) parts.push('name the Jev key, which can spend money');
  if (loosened.length > 0) parts.push(`this save also loosens: ${loosened.join('; ')}`);
  return parts.join('; ');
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
  // A mark GIVEN loosens by itself, and so does naming the Jev key (a ferret names nothing: its save stays held); marks taken
  // away and a settings write that loosens are judged as ever.
  const act =
    effect.allow.length > 0 || (nameJevKey && !isFerretCall(input.call))
      ? openLooseningAct(input.call, actWords(effect.allow, hasSettings ? onePress.loosens(patch) : [], nameJevKey))
      : undefined;
  if (act !== undefined && 'refused' in act) return act.refused;
  try {
    let view: WardenConfigView | undefined;
    const done = await onePress.run(
      effect,
      hasSettings
        ? async () => {
            view = await input.updateConfig(patch as never, { nameJevKey });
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
