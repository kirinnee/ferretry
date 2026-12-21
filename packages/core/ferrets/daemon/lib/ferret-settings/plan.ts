/**
 * What a settings change means to the runtime control, and how two of them fold into one.
 *
 * Pure: a change in, the controls the runtime-control service understands out. The union is the service's own
 * (`RuntimeControlRequest`); nothing here names a harness, so a harness that cannot express a control refuses it with
 * its own words further down, not here.
 */
import type { RuntimeControlRequest } from '../../../contract/index.ts';
import type { FerretSettingsChange, FerretSettingsReceipt } from '../../../contract/ferret-settings.ts';

/** A control to apply, with the id that makes applying it twice one act. */
export interface PlannedControl {
  readonly request: Exclude<RuntimeControlRequest, { readonly action: 'compact' }>;
  readonly requestId: string;
}

/**
 * The controls a change asks for, in the order they are applied: the model (with its effort, in one picker drive), or the
 * effort alone, then fast mode — which is read against the model that is then in force.
 */
export function controlsOf(change: FerretSettingsChange, requestId: string): readonly PlannedControl[] {
  const controls: PlannedControl[] = [];
  const add = (request: PlannedControl['request']): void => {
    controls.push({ request, requestId: `${requestId}:${controls.length}` });
  };
  if (change.model !== undefined)
    add({ action: 'model', model: change.model, ...(change.effort === undefined ? {} : { effort: change.effort }) });
  else if (change.effort !== undefined) add({ action: 'effort', effort: change.effort });
  if (change.fast !== undefined) add({ action: 'fast', fast: change.fast });
  return controls;
}

/**
 * Folds a newer control into a queue: the same kind of control replaces the older one where it stood, so a ferret that
 * asks for Haiku and then for Sonnet before its turn ends switches once, to Sonnet.
 */
export function foldControl(queue: readonly PlannedControl[], next: PlannedControl): readonly PlannedControl[] {
  const at = queue.findIndex(held => held.request.action === next.request.action);
  return at < 0 ? [...queue, next] : queue.map((held, index) => (index === at ? next : held));
}

/** What a list of controls changes, as the change it came from (for a receipt and for the journal). */
export function changeOf(controls: readonly PlannedControl[]): FerretSettingsReceipt['change'] {
  let change: FerretSettingsReceipt['change'] = {};
  for (const { request } of controls) {
    if (request.action === 'model')
      change = { ...change, model: request.model, ...(request.effort === undefined ? {} : { effort: request.effort }) };
    else if (request.action === 'effort') change = { ...change, effort: request.effort };
    else change = { ...change, fast: request.fast };
  }
  return change;
}

/** `model haiku, effort low, fast on`: the change in the words a receipt and a journal row use. */
export function wordsOf(change: FerretSettingsReceipt['change']): string {
  const parts: string[] = [];
  if (change.model !== undefined) parts.push(`model ${change.model}`);
  if (change.effort !== undefined) parts.push(`effort ${change.effort}`);
  if (change.fast !== undefined) parts.push(`fast ${change.fast ? 'on' : 'off'}`);
  return parts.join(', ');
}
