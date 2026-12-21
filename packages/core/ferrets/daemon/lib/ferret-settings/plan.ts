/**
 * What a settings change means to the runtime control: the controls it is made of, and the ids they are known by.
 *
 * Pure: a change in, the controls the runtime-control service understands out. The union is the service's own
 * (`RuntimeControlRequest`); nothing here names a harness, so a harness that cannot express a control refuses it with
 * its own words further down, not here. (The one thing a harness decides that this file needs is whether it takes a model
 * and its effort in ONE drive or one at a time: the caller says, as `combine`.)
 */
import type { NoticeInput } from '@ferretry/core-asks/contract/v2';
import type { RuntimeControlRequest } from '../../../contract/index.ts';
import type { FerretId } from '../../../contract/index.ts';
import type { FerretSettingsChange, FerretSettingsReceipt } from '../../../contract/ferret-settings.ts';

/** A control to apply, with the id that makes applying it twice one act and the caller it is applied (and audited) as. */
export interface PlannedControl {
  readonly request: Exclude<RuntimeControlRequest, { readonly action: 'compact' }>;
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
 * where the harness takes both at once, as a second control where it does not (Claude refuses the pair) — then fast mode.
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
  if (change.fast !== undefined) add({ action: 'fast', fast: change.fast });
  return controls;
}

/** An effort or a fast switch is judged against the model then in force, so while a model change waits it is not judged yet. */
export const dependsOnModel = (control: PlannedControl): boolean => control.request.action !== 'model';

/**
 * Fast mode is checked against the model in force, and a model change in the same request has not happened yet, so the
 * pair is refused up front rather than judged against the wrong model.
 */
export function bundleRefusal(change: FerretSettingsChange): string | undefined {
  return change.model !== undefined && change.fast !== undefined
    ? 'change the model first, then fast mode in a second request: fast mode is checked against the model then in force'
    : undefined;
}

/**
 * What a ferret may do on its own and what is the owner's: turning fast mode ON spends more, and the harness keeps the
 * setting in the login's own file, so a ferret started later on the same login inherits it. A ferret's ask for it is split
 * off as `held`; turning it OFF, and anything a person asks, is not.
 */
export function heldSpend(
  change: FerretSettingsChange,
  caller: FerretId | undefined,
): { readonly change: FerretSettingsChange; readonly held?: { readonly fast: true } } {
  if (caller === undefined || change.fast !== true) return { change };
  const { fast: _fast, ...rest } = change;
  return { change: rest, held: { fast: true } };
}

/** The notice the owner reads when a ferret's ask was held: who, what it costs, and the one command that allows it. */
export function heldNotice(target: FerretId, caller: FerretId | undefined, binary: string): NoticeInput {
  const asker = caller ?? 'a person';
  return {
    title:
      caller === target
        ? `${asker} asked to turn its own fast mode on`
        : `${asker} asked to turn fast mode on for ${target}`,
    why: 'Fast mode costs more, and the harness keeps it in the login’s own settings, so later ferrets on the same login start with it too. A ferret may turn it off by itself, but turning it on is yours to allow. It was not turned on.',
    howToResolve: `To allow it, run: ${binary} ferret fast on --ferret ${target}`,
    about: { kind: 'ferret', ref: target },
    raisedBy: 'daemon',
  };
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
