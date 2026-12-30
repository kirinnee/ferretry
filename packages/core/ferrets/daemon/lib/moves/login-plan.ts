import { loginMoveEffort } from '../../../contract/move-effort.ts';
import { windowOf } from '../../../contract/context-window.ts';
import type { RuntimeModelCatalog } from '../../../contract/view/runtime-control.ts';
import type { SessionConfig, SessionState } from '../protocol/session.ts';
import { served, type ServedChoice } from './served.ts';
import {
  currentLaunchEffort,
  currentLaunchModel,
  type LaunchModelSource,
  movedModel,
  movedModelSource,
} from '../session/launch/index.ts';

/**
 * WHAT A MOVE ONTO ANOTHER LOGIN OF THE SAME HARNESS RUNS ON — decided from reads alone, and pure.
 *
 * The one place that answers "which model does the ferret land on, in which window, at which effort, or why not". It is the
 * 5.0 successor of v4's `SessionPlanner` subset a move used, over what Runtimes publishes (`runtime.start`'s `catalog?`)
 * instead of the fleet manifest's accounts:
 *
 *   * A model the request names is served by the target or the move is refused (`unservable_model`), never quietly landed
 *     on the target's default: that would move a live conversation into another model and window while the answer named
 *     the one asked for.
 *   * A request that names none KEEPS the model the ferret is on when the target serves it, and only when a person picked it
 *     (`movedModel`): a model that was only the source runtime's default must not follow the ferret onto a runtime with its
 *     own. Where the target cannot serve it, the target's default decides, as a start would.
 *   * A smaller window is refused unless the caller accepted it (`context_downgrade`), with both windows as data. So is a
 *     model change whose target window is UNKNOWN while the ferret's own is known: the move could cut the conversation off and
 *     nobody can say it will not, so it needs the same acceptance (the reason says the target's window is unknown). A SOURCE
 *     window that is unknown stays planned: nothing is cut off on a guess.
 *   * The effort goes with the ferret when the target's model takes it; otherwise it starts on its login's own setting
 *     (effort vocabularies differ between models and harnesses), which a launch with no effort is.
 *
 * Nothing here reads the host, a document or a plugin: the caller hands over the two catalogues.
 */

type Choice = ServedChoice;

/** The model a runtime launches with when none is named, when it is servable. */
const defaultChoice = (catalog: RuntimeModelCatalog | undefined): Choice | undefined =>
  catalog?.choices.find(entry => entry.isDefault === true);

/**
 * The model and effort a move that changes neither has to land on (`MoveOptions.keep`): the ones on record or reported since. A ferret
 * started with no model named, whose first turn has not been answered (its login may have been full), has neither: it runs on the one its
 * runtime launches with. `undefined`: not known.
 */
export function launchToKeep(
  config: SessionConfig,
  state: SessionState,
  source: RuntimeModelCatalog | undefined,
): { readonly model: string; readonly effort?: string } | undefined {
  const model =
    currentLaunchModel(config, state, () => true) ??
    (state.observedModel === undefined ? defaultChoice(source)?.value : undefined);
  if (model === undefined) return undefined;
  const effort = currentLaunchEffort(config, state);
  return { model, ...(effort === undefined ? {} : { effort }) };
}

export interface LoginPlanRequest {
  readonly config: SessionConfig;
  readonly state: SessionState;
  /** The model the request named, if any. */
  readonly requestedModel: string | undefined;
  /** The effort the caller asked for (a model change that names one): it replaces the one the ferret carries, and is still dropped where the target's model takes no such level. */
  readonly requestedEffort?: string;
  /**
   * The request is a person's choice of model in a running chat (Ferrets' own runtime control), a relaunch on the runtime the ferret is
   * already on. Then a window nobody can name does not block the change (the agent holds its own context), and a smaller one blocks only
   * when the chat's real use is not known to fit. Absent for every other move: those rules are unchanged.
   */
  readonly retuned?: boolean;
  /** The caller accepts a smaller window (part of the conversation may be cut off). */
  readonly allowContextDowngrade: boolean;
  /** What the runtime the ferret is on serves; `undefined` when it cannot say (its window then comes from the state alone). */
  readonly source: RuntimeModelCatalog | undefined;
  readonly target: RuntimeModelCatalog;
}

/** What a move onto another login came to. A refusal is a planning outcome, not an exception. */
export type LoginPlan =
  | {
      readonly kind: 'planned';
      /** The model the relaunch runs; absent leaves the choice to the target's own default (a runtime that names none). */
      readonly model: string | undefined;
      /** Who chose it, as the session document records it. */
      readonly modelSource: LaunchModelSource;
      /** The effort the relaunch runs on; absent is the target login's own setting. */
      readonly effort: string | undefined;
      /** Whether the ferret's own model was kept (rather than the target's default or the one named). */
      readonly kept: boolean;
    }
  | { readonly kind: 'unservable_model'; readonly reason: string }
  | {
      readonly kind: 'context_downgrade';
      readonly reason: string;
      /** The two windows as data; absent when the target's window is UNKNOWN (there is no number to put beside the current one). */
      readonly downgrade?: { readonly model: string; readonly targetWindow: number; readonly currentWindow: number };
    };

/** The model this ferret is running now: what it observed, else what it was configured with, else its runtime's default. */
const currentModel = ({ config, state, source }: LoginPlanRequest): string | undefined =>
  state.observedModel ?? config.model ?? defaultChoice(source)?.value;

/**
 * The window this ferret is running in now, by `windowOf`'s order: the OWNER's own number for its model, else what the
 * harness reported, else what the runtime it is on declares. Unknown stays unknown: nothing is cut off on a guess.
 */
function currentWindow(request: LoginPlanRequest): number | undefined {
  const { state, source } = request;
  const model = currentModel(request);
  const choice = served(source, model);
  const owner = choice?.contextSource === 'owner' ? choice.context : undefined;
  const window = windowOf({
    harness: source?.harness ?? '',
    ...(owner === undefined ? {} : { owner }),
    ...(state.contextWindow === undefined ? {} : { reported: state.contextWindow }),
  });
  return window?.usable ?? choice?.context;
}

export function planLoginMove(request: LoginPlanRequest): LoginPlan {
  const { config, state, requestedModel, target } = request;
  const customIds = target.catalog?.customIds === true;
  const offered = target.choices.map(entry => entry.value).join(', ');

  if (requestedModel !== undefined && served(target, requestedModel) === undefined && !customIds)
    return {
      kind: 'unservable_model',
      reason:
        target.choices.length === 0
          ? `this runtime names no models of its own, so ${requestedModel} cannot be asked of it. Move without --model to run on its default.`
          : `this runtime does not serve ${requestedModel}. It serves: ${offered}. Nothing was changed.`,
    };

  const sourceDefault = defaultChoice(request.source)?.value;
  const keep =
    requestedModel === undefined
      ? movedModel({
          config,
          state,
          sourceDefault,
          crossing: { sameRuntime: false },
          servable: model => served(target, model) !== undefined,
        })
      : undefined;
  // A model kept only when the target serves it: the target's default decides otherwise, as a start does.
  const kept = keep !== undefined && served(target, keep) !== undefined ? keep : undefined;
  const model = requestedModel ?? kept ?? defaultChoice(target)?.value;
  const modelSource: LaunchModelSource =
    model === undefined
      ? 'account-default'
      : movedModelSource({
          config,
          sourceDefault,
          named: requestedModel !== undefined,
          kept: kept !== undefined,
          model,
        });

  const chosen = served(target, model) ?? defaultChoice(target);
  // The window is the NAMED model's own. A custom id the target lists nowhere has none: it never borrows the default's.
  const targetWindow = model === undefined ? defaultChoice(target)?.context : served(target, model)?.context;
  const window = currentWindow(request);
  // What the chat really holds, where it is known: a model smaller than the present one still takes a chat that fits it.
  const used = request.retuned === true ? state.contextTokens : undefined;
  if (window !== undefined && !request.allowContextDowngrade) {
    if (targetWindow !== undefined && targetWindow < window && (used === undefined || used > targetWindow))
      return {
        kind: 'context_downgrade',
        reason:
          `the target serves ${model ?? 'its default model'} with a ${targetWindow}-token window and this ferret is ` +
          `running in ${window}, so part of this conversation would be cut off. ` +
          'Re-run with --allow-context-downgrade to accept that.',
        downgrade: { model: model ?? chosen?.value ?? '', targetWindow, currentWindow: window },
      };
    // A model that stays the model keeps its window; a CHANGED, NAMED one with no stated window might be smaller, and the
    // daemon cannot say. A runtime that names no model (the harness's own default) was never checked, and still is not.
    if (
      targetWindow === undefined &&
      request.retuned !== true &&
      model !== undefined &&
      model !== currentModel(request)
    )
      return {
        kind: 'context_downgrade',
        reason:
          `the target's window is unknown for ${model} and this ferret is running in ${window}, so part ` +
          'of this conversation might be cut off. Re-run with --allow-context-downgrade to accept that.',
      };
  }

  // An effort goes only where the target's model is known to take it; a catalogue that lists none for the model says it takes none.
  const carried = request.requestedEffort ?? currentLaunchEffort(config, state);
  const effort = loginMoveEffort(
    carried,
    chosen === undefined
      ? undefined
      : {
          catalog: target.catalog !== undefined,
          efforts: chosen.reasoningEfforts.map(entry => entry.value),
        },
  );
  return { kind: 'planned', model, modelSource, effort, kept: kept !== undefined };
}
