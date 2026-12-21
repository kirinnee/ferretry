/**
 * The fields of a ferret's session document the runtime pickers read, and the two small pieces of the composer's
 * runtime bar they share. The session document is Ferrets' wire and the bar is the conversation app's; neither
 * has published its types through a contract yet, so these are the smallest copies the pickers need.
 */

import type { HarnessKey } from '@ferretry/core-ferrets/contract';

// GAP(ferrets): `SessionView` is not in Ferrets' contract; these are the only fields the runtime pickers read.
export interface RuntimeSessionView {
  readonly config: {
    readonly id: string;
    readonly harness: HarnessKey;
    /** The runtime it was started on, by its wrapper: the key the roster names it by. */
    readonly runtime?: string | undefined;
    readonly model?: string | undefined;
    readonly modelHint?: string | undefined;
    readonly harnessFlags?: readonly string[] | undefined;
    readonly launchReasoningEffort?: string | undefined;
    readonly launchFast?: boolean | undefined;
  };
  readonly state: {
    readonly status: string;
    readonly turnState?: string | undefined;
    readonly promptReady?: boolean | undefined;
    readonly observedModel?: string | undefined;
    /** When the harness last NAMED a model: what proves a model report is newer than a choice. */
    readonly observedModelEvidenceAt?: string | undefined;
    readonly observedReasoningEffort?: string | undefined;
    readonly observedFast?: boolean | undefined;
  };
}

// GAP(conversation): `RuntimePickerPresentation`, `RuntimeSwitchLifecycle` and `launchedModel` are the composer
// runtime bar's (components/composer-runtime.tsx); the picker bodies are handed a lifecycle by that bar.
export type RuntimePickerPresentation = 'sheet' | 'popover';

export interface RuntimeSwitchLifecycle {
  /** Whether this particular sheet is open. The shared body uses this to read its catalog only while it is visible. */
  readonly open: boolean;
  /** Which shell the body is drawn in, so a popover body can drop the prose a sheet has room for. */
  readonly presentation: RuntimePickerPresentation;
  /** The Claude effort the chip shows as in force, so the picker can check the same value the chip names. */
  readonly claudeEffort?: string;
  /** A switch was submitted: the readout goes stale-until-evidence. */
  readonly onSwitchSubmitted: () => void;
  /** The submit failed, so nothing is pending and the readout is current again. */
  readonly onSwitchFailed: () => void;
  /** Claude effort is not observable; a successful send is all there is to show. */
  readonly onClaudeEffortSent: (effort: string) => void;
  readonly onClose: () => void;
}

const present = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
};

/**
 * The model the session was LAUNCHED on. The daemon puts the resolved model on the argv and appends the operator's
 * own flags after it, so a `--model` (or Codex's `-m`) among those flags is the one the harness actually started on.
 */
export const launchedModel = (config: RuntimeSessionView['config']): string | undefined => {
  const flags: readonly string[] = config.harnessFlags ?? [];
  let flagged: string | undefined;
  flags.forEach((flag, index) => {
    if (flag === '--model' || flag === '-m') flagged = present(flags[index + 1]) ?? flagged;
    else if (flag.startsWith('--model=')) flagged = present(flag.slice('--model='.length)) ?? flagged;
  });
  return flagged ?? present(config.model) ?? present(config.modelHint);
};

/** A `[1m]`-style selector suffix, which a harness drops from the model it reports. */
const SELECTOR = /\[[^\]]*\]$/u;

/**
 * The model the ferret was launched on and the one its provider SERVED, when they are two different models: the
 * request and the observation, never a guess at either. Absent when either is unknown or they agree (a harness
 * strips the selector it was asked for, so `model[1m]` and `model` are one model).
 */
const servedMismatch = (view: RuntimeSessionView): { readonly asked: string; readonly served: string } | undefined => {
  const served = present(view.state.observedModel);
  const asked = launchedModel(view.config);
  if (served === undefined || asked === undefined) return undefined;
  return asked.replace(SELECTOR, '') === served.replace(SELECTOR, '') ? undefined : { asked, served };
};

/** What a ferret's runtime is, one fact each; a fact it has not got is absent, never guessed. */
export interface RuntimeParts {
  readonly model?: string;
  readonly effort?: string;
  /** Fast mode on; `false` when the harness or the launch said it is off, absent when neither did. */
  readonly fast?: boolean;
}

/** The model in force (the harness's own report, else the one it launched on), its thinking level and its speed. */
export const runtimeParts = (view: RuntimeSessionView): RuntimeParts => {
  const model = present(view.state.observedModel) ?? launchedModel(view.config);
  const effort = present(view.state.observedReasoningEffort) ?? present(view.config.launchReasoningEffort);
  const fast = view.state.observedFast ?? view.config.launchFast;
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(fast === undefined ? {} : { fast }),
  };
};

/**
 * What the composer's status line says about the ferret's runtime, as one phrase (the chips' accessible name): the model in
 * force (else the one it was launched on, else a plain word), then its thinking level and — only when it is on — `fast`,
 * joined by ` · `. One the ferret has not got is left out, never drawn as a guess.
 */
export const runtimeReadout = (view: RuntimeSessionView, modelName: (id: string) => string = id => id): string => {
  const { model, effort, fast } = runtimeParts(view);
  return [model === undefined ? 'Default model' : modelName(model), effort, fast === true ? 'fast' : undefined]
    .filter(part => part !== undefined)
    .join(' · ');
};

/**
 * A model this browser chose. `baseline` and `baselineAt` are what the harness had reported, and when it last NAMED a model,
 * at the moment of the choice: only a report made AFTER `baselineAt` is the harness answering for it — whether or not it
 * names a different model. `settled` is the model that first answered; once set the choice is over, and the chip follows
 * the observed model (naming the pair only while the harness still reports the model it settled on).
 */
export interface ChosenModel {
  readonly model: string;
  readonly baseline: string | undefined;
  readonly baselineAt?: string | undefined;
  readonly settled?: string | undefined;
}

/** Whether the harness has named a model since the choice was made. */
export const answersChoice = (view: RuntimeSessionView, chosen: ChosenModel): boolean => {
  const at = view.state.observedModelEvidenceAt;
  if (present(view.state.observedModel) === undefined || at === undefined) return false;
  return chosen.baselineAt === undefined || Date.parse(at) > Date.parse(chosen.baselineAt);
};

/** The model chip's one fact: which model it names, whether that is still only a choice, and any disagreement to explain. */
export interface ModelReadout {
  readonly model: string | undefined;
  /** The chip names the model that was CHOSEN; the harness has not reported one since. */
  readonly pending: boolean;
  /** What was asked for and what the harness reports running, when they are two models. */
  readonly mismatch?: { readonly asked: string; readonly served: string };
}

/** The same model, a `[1m]`-style selector aside. */
export const sameModel = (a: string, b: string): boolean => a.replace(SELECTOR, '') === b.replace(SELECTOR, '');

/**
 * What the model chip names. With no choice of this browser's it is the harness's own report (else the launch's), with
 * the launch-versus-served disagreement `servedMismatch` finds. After a choice it is the CHOSEN model at once, pending,
 * until the harness reports a model; then the OBSERVED one, and when that is not the one chosen the pair is named.
 */
export const modelReadout = (view: RuntimeSessionView, chosen: ChosenModel | undefined): ModelReadout => {
  const served = present(view.state.observedModel);
  if (chosen === undefined) {
    const mismatch = servedMismatch(view);
    return {
      model: served ?? launchedModel(view.config),
      pending: false,
      ...(mismatch === undefined ? {} : { mismatch }),
    };
  }
  if (served === undefined || !answersChoice(view, chosen)) return { model: chosen.model, pending: true };
  // A choice settles once: after the model that answered it changes, the choice is history and the chip follows what runs.
  const explains = chosen.settled === undefined || sameModel(chosen.settled, served);
  return {
    model: served,
    pending: false,
    ...(explains && !sameModel(chosen.model, served) ? { mismatch: { asked: chosen.model, served } } : {}),
  };
};
