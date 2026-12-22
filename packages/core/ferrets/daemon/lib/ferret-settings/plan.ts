/**
 * What a settings change means to the runtime control: the controls it is made of, and the ids they are known by.
 *
 * Pure: a change in, the controls the runtime-control service understands out. The union is the service's own
 * (`RuntimeControlRequest`); nothing here names a harness, so a harness that cannot express a control refuses it with
 * its own words further down, not here. (The one thing a harness decides that this file needs is whether it takes a model
 * and its effort in ONE drive or one at a time: the caller says, as `combine`.)
 */
import type { RuntimeControlRequest } from '../../../contract/index.ts';
import type { FerretId } from '../../../contract/index.ts';
import type { FerretSettingsChange, FerretSettingsReceipt } from '../../../contract/ferret-settings.ts';

/** A control to apply, with the id that makes applying it twice one act and the caller it is applied (and audited) as. */
export interface PlannedControl {
  readonly request: Extract<RuntimeControlRequest, { readonly action: 'model' | 'effort' }>;
  readonly requestId: string;
  /** The ferret that asked for THIS control, or nobody for a person: never another ask's caller. */
  readonly caller: FerretId | undefined;
}

export interface ControlOptions {
  /** The harness takes a model and its effort in one drive (Codex), not as two controls (Claude). */
  readonly combine: boolean;
  readonly caller: FerretId | undefined;
}

/** The id one control of a request is known by in the runtime ledger: the request's id and the control's place in it. */
export const controlId = (requestId: string, index: number): string => `${requestId}:${index}`;

/**
 * The control id that stands for the WHOLE request. Every request that did anything types its first control first, so the
 * ledger holding it is the ledger saying the request id was used, whatever the request in hand would ask for.
 */
export const requestMark = (requestId: string): string => controlId(requestId, 0);

/**
 * The controls a change asks for, in the order they are applied: the model first, then the effort — in the same control
 * where the harness takes both at once, as a second control where it does not (Claude refuses the pair).
 */
export function controlsOf(
  change: FerretSettingsChange,
  requestId: string,
  { combine, caller }: ControlOptions,
): readonly PlannedControl[] {
  const controls: PlannedControl[] = [];
  const add = (request: PlannedControl['request']): void => {
    controls.push({ request, requestId: controlId(requestId, controls.length), caller });
  };
  if (change.model !== undefined) {
    const together = combine && change.effort !== undefined;
    add({ action: 'model', model: change.model, ...(together ? { effort: change.effort } : {}) });
    if (!combine && change.effort !== undefined) add({ action: 'effort', effort: change.effort });
  } else if (change.effort !== undefined) add({ action: 'effort', effort: change.effort });
  return controls;
}

/** An effort is judged against the model then in force, so while a model change waits it is not judged yet. */
export const dependsOnModel = (control: PlannedControl): boolean => control.request.action !== 'model';

/** What a list of controls changes, as the change it came from (for a receipt and for the journal). */
export function changeOf(controls: readonly PlannedControl[]): FerretSettingsReceipt['change'] {
  let change: FerretSettingsReceipt['change'] = {};
  for (const { request } of controls) {
    if (request.action === 'model')
      change = { ...change, model: request.model, ...(request.effort === undefined ? {} : { effort: request.effort }) };
    else change = { ...change, effort: request.effort };
  }
  return change;
}

/** `model haiku, effort low`: the change in the words a receipt and a journal row use. */
export function wordsOf(change: FerretSettingsReceipt['change']): string {
  const parts: string[] = [];
  if (change.model !== undefined) parts.push(`model ${change.model}`);
  if (change.effort !== undefined) parts.push(`effort ${change.effort}`);
  return parts.join(', ');
}
