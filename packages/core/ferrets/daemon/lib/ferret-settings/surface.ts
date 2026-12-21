/**
 * The two doors onto ONE change: the route (`fy ferret model|effort|fast`) and the tool (`ferret_settings`, for a ferret
 * that finds it in its tool list). Both validate their input, call the same {@link SettingsChanger}, and answer the same
 * receipt; they differ only in how a refusal is worded to their caller (an HTTP status for the route, an error result for
 * the tool), so a ferret and a person reach one behaviour.
 */
import { ApiError } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import type { ToolResult } from '@ferretry/kernel/manifest';
import {
  FerretSettingsChangeSchema,
  type FerretSettingsChange,
  type FerretSettingsReceipt,
  FerretSettingsToolInputSchema,
} from '../../../contract/ferret-settings.ts';
import { type FerretId, RuntimeControlError, type RuntimeControlFailure } from '../../../contract/index.ts';

/** What both doors call: {@link FerretSettingsService.change}, narrowed to the one member they need. */
export interface SettingsChanger {
  change(
    caller: FerretId | undefined,
    target: string,
    change: FerretSettingsChange,
    requestId?: string,
  ): Promise<FerretSettingsReceipt>;
}

/**
 * The status and code each refusal answers the route with: the runtime route's own table (a settings change IS a runtime
 * control, so a caller reads one vocabulary), with a pane that is busy answering as a refusal does because by the time it
 * reaches here it could not be queued either.
 */
const REFUSALS: Readonly<Record<RuntimeControlFailure, { readonly status: number; readonly code: string }>> = {
  invalid: { status: 400, code: 'invalid_request' },
  not_found: { status: 404, code: 'not-found' },
  refused: { status: 409, code: 'runtime_control_refused' },
  busy: { status: 409, code: 'runtime_control_refused' },
  unsupported: { status: 422, code: 'runtime_control_unsupported' },
  catalog_unavailable: { status: 503, code: 'runtime_catalog_unavailable' },
  conflict: { status: 409, code: 'request_id_reused' },
  unsettled: { status: 409, code: 'runtime_control_unsettled' },
  failed: { status: 500, code: 'runtime_control_failed' },
};

/** The route's answer: the receipt, or the refusal as an `ApiError` carrying the harness's own sentence. */
export async function changeFromRoute(
  changer: SettingsChanger,
  caller: FerretId | undefined,
  target: string,
  body: unknown,
  requestId: string | undefined,
): Promise<FerretSettingsReceipt> {
  const parsed = FerretSettingsChangeSchema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(400, parsed.error.issues[0]?.message ?? 'the change is not valid', 'invalid_request');
  try {
    return await changer.change(caller, target, parsed.data, requestId);
  } catch (error) {
    if (error instanceof RuntimeControlError) {
      const refusal = REFUSALS[error.failure];
      throw new ApiError(refusal.status, error.message, refusal.code);
    }
    throw error;
  }
}

/** The tool's answer: the receipt's sentence (and the receipt), or an error result — a tool never throws a refusal. */
export async function changeFromTool(
  changer: SettingsChanger,
  caller: FerretId | undefined,
  input: unknown,
): Promise<ToolResult> {
  const parsed = FerretSettingsToolInputSchema.safeParse(input);
  if (!parsed.success)
    return { text: `The change is not valid: ${parsed.error.issues[0]?.message ?? 'bad input'}`, isError: true };
  const { ferret, ...change } = parsed.data;
  const target = ferret ?? caller;
  if (target === undefined)
    return {
      text: 'Changing settings needs the credential Ferretry gives each ferret: run it inside a ferret, or name one with `ferret`.',
      isError: true,
    };
  try {
    const receipt = await changer.change(caller, target, change);
    return { text: receipt.summary, data: receipt as unknown as JsonValue };
  } catch (error) {
    if (error instanceof RuntimeControlError || error instanceof ApiError)
      return { text: error.message, isError: true };
    throw error;
  }
}
