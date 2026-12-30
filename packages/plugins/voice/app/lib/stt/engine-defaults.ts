/**
 * WHICH ENGINE A DEVICE DICTATES WITH WHEN NOBODY HAS PICKED ONE.
 *
 * Owner decision 2026-12-30: the default is TinyASR (a small model: less power, about twice the mistakes in
 * English), and it is the default ONLY FOR WHOEVER NEVER CHOSE. The choice is `settings.engine`: `null` until a
 * card was pressed (pressing Install writes nothing), so `null` is exactly "nobody picked". A device that
 * never picked but already holds today's model, Parakeet 110M, keeps it: nothing is downloaded or removed
 * behind anyone's back. Four cases, read from what the device holds (`HeldEngines`):
 *
 *   - It picked an engine: that engine, always. Whoever pressed the 110M card stays on 110M.
 *   - It never picked, and TinyASR does not speak its language: Parakeet 110M, as before.
 *   - It never picked and holds Parakeet 110M (or has not been read yet): Parakeet 110M, until TinyASR is
 *     installed (an install ends with its own test, so installed means it passed). Then TinyASR takes over.
 *   - It never picked and holds neither: TinyASR. Pressing the microphone says to install it (it is small).
 *
 * The machine's default (`voice.yaml`, chosen in setup) comes between: its "parakeet" means "an engine on this
 * device", not a model, so it follows the rule above; "browser" stays the browser's own voice.
 *
 * A default never downloads anything. "Phone" is still a coarse guess (a touch-first pointer or at most 4 GB of
 * reported memory); it no longer changes the default engine.
 */

import type { OnDeviceModelId } from './model-catalog.ts';
import type { DictationEngineId } from './stt-settings.ts';
import { isTinyPackId, tinyPackFor } from './tiny-packs.ts';

export type DeviceClass = 'phone' | 'computer';

/** Today's on-device model, the one a device that never chose keeps while it holds it. */
export const CLASSIC_ENGINE: OnDeviceModelId = 'parakeet-tdt-110m';

/** The slice of the page the guess reads. */
export interface DeviceClassGlobalLike {
  matchMedia?(query: string): { readonly matches: boolean };
  readonly navigator?: { readonly deviceMemory?: unknown };
}

/** A phone when its main pointer is a finger or it reports at most 4 GB of memory; a computer otherwise. */
export const deviceClassOf = (global: DeviceClassGlobalLike): DeviceClass => {
  const memory = global.navigator?.deviceMemory;
  const touchFirst = global.matchMedia?.('(pointer: coarse)').matches === true;
  return touchFirst || (typeof memory === 'number' && memory <= 4) ? 'phone' : 'computer';
};

/**
 * What this device already holds of the two engines the default chooses between. `null` is "not read yet"
 * (storage answers a moment after the page opens): that moment reads as "holds today's model", so nobody's
 * microphone ever starts on a model nobody asked for.
 */
export interface HeldEngines {
  /** Parakeet 110M is installed, or half downloaded, or installing: the person began it. */
  readonly classic: boolean | null;
  /** The TinyASR pack of the language in use is installed (so it passed its test). */
  readonly light: boolean | null;
}

export const NOTHING_READ: HeldEngines = { classic: null, light: null };

/** The slice of the world the default reads beyond the person's pick. */
export interface DefaultContext {
  readonly held: HeldEngines;
  /** The language dictation is heard in (`dictationLanguage`), or `null`. */
  readonly language: string | null;
}

export const UNKNOWN_CONTEXT: DefaultContext = { held: NOTHING_READ, language: null };

/** The TinyASR pack of a language, as the engine id; `null` when TinyASR does not have the language. */
export const lightEngineFor = (language: string | null): OnDeviceModelId | null => tinyPackFor(language)?.id ?? null;

/**
 * The engines a list offers: one TinyASR card, the pack of the language in use (and the pack that was chosen, if the language
 * moved since), never all three packs. Every other engine stays.
 */
export const visibleModels = <T extends { readonly id: string }>(
  models: readonly T[],
  language: string | null,
  chosen: string | null,
): readonly T[] => {
  const pack = lightEngineFor(language);
  return models.filter(model => !isTinyPackId(model.id) || model.id === pack || model.id === chosen);
};

/** The on-device engine a device that never chose dictates with. */
export const defaultOnDeviceEngine = (context: DefaultContext): OnDeviceModelId => {
  const light = lightEngineFor(context.language);
  if (light === null) return CLASSIC_ENGINE;
  if (context.held.light === true) return light;
  return context.held.classic === false ? light : CLASSIC_ENGINE;
};

/** The engine this device dictates with: its own choice, else the machine's default, else the device's. */
export const effectiveEngine = (
  chosen: DictationEngineId | null,
  machineDefault: 'parakeet' | 'browser' | null,
  context: DefaultContext = UNKNOWN_CONTEXT,
): DictationEngineId => {
  if (chosen !== null) return chosen;
  if (machineDefault === 'browser') return 'browser';
  return defaultOnDeviceEngine(context);
};

/**
 * Whether Settings offers the lighter model by a line: the device never chose, holds today's model, does not
 * hold the lighter one, and TinyASR speaks its language. The engine id the line is about, else `null`.
 */
export const lighterOffer = (chosen: DictationEngineId | null, context: DefaultContext): OnDeviceModelId | null => {
  const light = lightEngineFor(context.language);
  if (chosen !== null || light === null) return null;
  return context.held.classic === true && context.held.light === false ? light : null;
};

/** The install phases (`on-device-voice.ts`) the held-engines read looks at; `none` is a voice that is not there. */
export type HeldPhase =
  | 'none'
  | 'unsupported'
  | 'checking'
  | 'absent'
  | 'partial'
  | 'installing'
  | 'installed'
  | 'removing';

/** Today's model counts as held from the first byte: the person began it, so nothing replaces it behind their back. */
export const heldFromPhases = (classic: HeldPhase, light: HeldPhase): HeldEngines => ({
  classic:
    classic === 'none' || classic === 'checking' || classic === 'removing'
      ? null
      : !(classic === 'absent' || classic === 'unsupported'),
  light:
    light === 'none' || light === 'checking' || light === 'removing'
      ? light === 'none'
        ? false
        : null
      : light === 'installed',
});
