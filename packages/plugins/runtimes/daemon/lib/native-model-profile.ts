/**
 * "Start it on this model" for a runtime of a tool of its own (OpenCode, Copilot): such a tool's profile holds only model sets,
 * so the runtime gets a model set with the one model and a profile that ends with it. A model the tool does not offer is
 * refused by a sentence; one the profile already starts on needs nothing.
 *
 * Pure.
 */
import { slugName } from './account/document.ts';
import { freeName } from './account/import.ts';

/** What the plan reads: the chosen profile, what the tool offers, and the names already taken. */
export interface NativeModelInput {
  readonly runtime: string;
  readonly profile: string;
  /** The profile is made in this same change (`createPlainProfile`), under the name the caller gave. */
  readonly plain: boolean;
  readonly model: string;
  /** The tool's own name, for the sentence. */
  readonly tool: string;
  readonly offered: readonly string[];
  /** What the profile starts the runtime on now; for a profile made here, what the tool starts on. */
  readonly startsOn: string | undefined;
  /** The layers of the chosen profile (model sets), oldest first; empty for a profile made here. */
  readonly contents: readonly string[];
  readonly hasProfile: (name: string) => boolean;
  readonly hasModelSet: (name: string) => boolean;
}

/** The profile and model set to write, or the sentence that refuses the model. */
export type NativeModelPlan =
  | { readonly refusal: string }
  | { readonly profile: string; readonly set: string; readonly contents: readonly string[] };

/** How many of the models a tool offers a refusal lists. */
const LISTED = 8;

export function nativeModelPlan(input: NativeModelInput): NativeModelPlan | undefined {
  if (!input.offered.includes(input.model)) {
    const shown = input.offered.slice(0, LISTED).join(', ');
    return {
      refusal: `${input.model} is not a model ${input.tool} offers here. It offers: ${shown}${input.offered.length > LISTED ? ', and more' : ''}.`,
    };
  }
  if (input.startsOn === input.model) return undefined;
  const profile = input.plain
    ? input.profile
    : freeName(slugName(input.runtime, 'runtime'), name => input.hasProfile(name) || input.hasModelSet(name));
  const set = freeName(profile, name => input.hasModelSet(name));
  return { profile, set, contents: [...input.contents, `modelSets/${set}`] };
}
