import type { BrowserStepField, BrowserStepReading, BrowserStepUnknown } from '@ferretry/plugin-browsers/contract';
import { consentExceeds, type RecipeStepKind } from '../../contract/routes/index.ts';

/**
 * WHAT THE MACHINE MAY DO AT THE STEP A PAGE IS AT (W1-16). Pure: Browsers read the page ({@link BrowserStepReading}); this
 * says whether the account may fill it. The rule has one shape: the machine acts only when the reading is CONFIDENT and the
 * account HOLDS what that step asks for. Anything else is a stop, with the step and a fixed sentence, never page text.
 */
export interface StepHolds {
  readonly username: boolean;
  readonly password: boolean;
  /** A one-time code the machine can make, or the owner can be asked for in the modal. */
  readonly code: boolean;
}

export type StepDecision =
  | { readonly do: 'fill'; readonly fields: readonly BrowserStepField[] }
  /** Press the entry for the account the owner cleared (never another). */
  | { readonly do: 'choose'; readonly selector: string }
  /** The consent screen asks for nothing the recipe has not recorded. */
  | { readonly do: 'consent' }
  | { readonly do: 'stop'; readonly step: RecipeStepKind | 'unknown'; readonly why: string };

const UNKNOWN: Readonly<Record<BrowserStepUnknown, string>> = {
  verify: 'the page asks for a passkey or to verify it is you: that is yours to do',
  signup: 'the page asks to create a password, not to sign in',
  'unclear-box': 'a box on the page is not one this sign-in can tell the purpose of',
  mixed: 'the page asks for a mix of things that no sign-in step is',
  'no-step': 'the page shows nothing this sign-in can read as a step',
  'consent-unread': 'the page asks for permission and the machine could not list what for',
};

const MISSING: Readonly<Record<BrowserStepField['role'], string>> = {
  username: 'the account holds no username for this step',
  password: 'the account holds no password for this step',
  code: 'the account holds no way to make a code for this step',
};

const stop = (step: RecipeStepKind | 'unknown', why: string): StepDecision => ({ do: 'stop', step, why });

/** The decision for one reading; `recorded` is the consent lines the owner approved for this screen (none: nothing). */
export function decideStep(reading: BrowserStepReading, holds: StepHolds, recorded?: readonly string[]): StepDecision {
  switch (reading.kind) {
    case 'unknown':
      return stop('unknown', UNKNOWN[reading.why]);
    case 'picker':
      return reading.choose === undefined
        ? stop('picker', 'the account the owner cleared is not offered, or more than one entry is it')
        : { do: 'choose', selector: reading.choose };
    case 'consent':
      return consentExceeds(recorded, reading.asks).length > 0
        ? stop('consent', 'the page asks for more than this recipe recorded')
        : { do: 'consent' };
    default: {
      const missing = reading.fields.find(field => !holds[field.role]);
      return missing === undefined ? { do: 'fill', fields: reading.fields } : stop(reading.kind, MISSING[missing.role]);
    }
  }
}
