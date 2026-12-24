/**
 * The compaction trigger a launch carries: v4's `currentLaunchCompactAt -> resolveCompactAt`, in the one launch path.
 *
 * - The ferret's OWN value wins over its login's default, and an own `auto` suppresses a numeric default.
 * - A value the selected model cannot honour (larger than its usable window) is not passed to the harness at all: the
 *   launch falls back to Auto, because a lower trigger beats a ferret that will not start. The own value is dropped
 *   to Auto; it never falls through to the login's default.
 * - The window is `windowOf` (contract/context-window.ts), the one function every reader asks: the owner's number, else a
 *   `[1m]` selector's 1M, else the model's declared `context` (usable part). A model that states none has NO window: the
 *   launch carries no compact-at override (Auto), never a guessed 200,000. Codex alone is given the number all the same
 *   ({@link codexCompactAt}).
 */
import { type ContextWindow, EXTENDED_CONTEXT_WINDOW, windowOf } from '@ferretry/core-ferrets/contract';

const EXTENDED_MARKER = '[1m]';
const SELECTOR = /\[[^\]]*\]$/u;

/** The model facts a window needs: the account's default model and the window its catalog declares per model. */
export interface ModelWindows {
  readonly defaultModel?: string;
  readonly models: readonly {
    readonly id: string;
    readonly context?: number;
    /** `context` is the owner's own number for this model (`ownContext` in the model list), not the list's. */
    readonly contextOwn?: true;
  }[];
}

/**
 * The window of the model a launch is on (the one it names, else the login's default) on `harness`, or `undefined` when
 * nothing states it. Nothing is guessed.
 */
export function launchWindow(
  harness: string,
  model: string | undefined,
  facts: ModelWindows,
  reported?: number,
): ContextWindow | undefined {
  const selected = model ?? facts.defaultModel;
  const extended = selected?.includes(EXTENDED_MARKER) === true;
  const bare = selected?.replace(SELECTOR, '');
  const entry =
    selected === undefined
      ? undefined
      : (facts.models.find(item => item.id === selected) ?? facts.models.find(item => item.id === bare));
  const own = entry?.contextOwn === true ? entry.context : undefined;
  return windowOf({
    harness,
    ...(own === undefined ? {} : { owner: own }),
    ...(reported === undefined ? {} : { reported }),
    ...(entry?.context === undefined || own !== undefined ? {} : { listed: entry.context }),
    ...(extended ? { extended } : {}),
  });
}

/** The usable window of a launch's model, or `undefined` when it is unknown. */
export const launchContextWindow = (
  harness: string,
  model: string | undefined,
  facts: ModelWindows,
): number | undefined => launchWindow(harness, model, facts)?.usable;

/**
 * The number of tokens the harness is to compact at, or `undefined` for Auto (nothing is written).
 * `own` and `accountDefault` are as configured: a token count or `'auto'`; absent is "not set". A `window` of
 * `undefined` is an UNKNOWN window: a number cannot be shown to fit it, so none is written (Auto).
 */
export function resolveLaunchCompactAt(input: {
  readonly own: 'auto' | number | undefined;
  readonly accountDefault: number | undefined;
  readonly window: number | undefined;
}): number | undefined {
  const wanted = input.own ?? input.accountDefault ?? 'auto';
  return wanted === 'auto' || input.window === undefined || wanted > input.window ? undefined : wanted;
}

/**
 * What a Codex launch passes as `model_auto_compact_token_limit`. A window nobody states does not hold the number back:
 * Codex keeps compacting near the window it knows itself, whatever larger number it is given (measured on 0.170.0, for a model
 * it knows and one it does not), so a number that is too large does nothing and one that fits is honoured.
 */
export const codexCompactAt = (input: Parameters<typeof resolveLaunchCompactAt>[0]): number | undefined =>
  resolveLaunchCompactAt({ ...input, window: input.window ?? Number.POSITIVE_INFINITY });

/**
 * What a Claude launch writes as `autoCompactWindow`: the resolved trigger ({@link resolveLaunchCompactAt}), else, on Auto, 1M
 * for a model whose window is KNOWN to be 1M or more, else nothing.
 *
 * Claude Code 2.1.353 shows "Autocompact now defaults to 400k tokens · Apply / Keep 1M" to a model on auto that holds 1M, and the
 * screen has no key of its own: writing the 1M window (what its own "Keep 1M" row writes) is what keeps it away. A model whose
 * window is below 1M or not stated is NOT given a window: Claude may not know what a non-Anthropic model behind a proxy
 * holds, and a window larger than the model can hold would let a conversation outgrow it. That leaves such a model on Auto (the
 * screen is declared as possibly still shown there, docs/launch-settings.md); it is never given a guessed 200k either.
 */
export function launchCompactAt(input: {
  readonly own: 'auto' | number | undefined;
  readonly accountDefault: number | undefined;
  readonly window: number | undefined;
}): number | undefined {
  return (
    resolveLaunchCompactAt(input) ??
    (input.window !== undefined && input.window >= EXTENDED_CONTEXT_WINDOW ? EXTENDED_CONTEXT_WINDOW : undefined)
  );
}
