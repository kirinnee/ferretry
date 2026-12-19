/**
 * THE HOME PROFILE AS DATA (no React, no calls): which browser profiles the picker offers, what a typed name must be, and the
 * one line a folded section says about itself. Projects does not depend on Browsers: the profile list is its route called by
 * key (`browser-profiles-api.ts`), and only the fields drawn here are read, so a daemon with Browsers off answers a refusal the
 * section states and the person can still type a name.
 */
import { z } from 'zod';

/** The picker's value for "no profile of its own": a ferret started here signs in from the machine's default profile. */
const MACHINE_DEFAULT_PROFILE = '';

/** The machine's default profile, as Browsers names the built-in one. Said beside "Machine default" so the person sees what it is. */
export const DEFAULT_PROFILE_NAME = 'agent';

/** Said under the picker, in the person's words. */
export const HOME_PROFILE_SENTENCE = 'Ferrets in this project sign in from this profile.';

/** The longest name the settings file keeps (the contract's own limit). */
export const MAX_PROFILE_NAME = 128;

/** The profiles a machine has: the part of `GET /v1/browser/identities` this section reads. */
export const ProfileListSchema = z.looseObject({
  identities: z.array(z.looseObject({ identity: z.string().min(1), builtIn: z.boolean().optional() })),
});

export interface ProfileChoice {
  readonly value: string;
  readonly label: string;
  readonly hint?: string;
  readonly disabled?: boolean;
}

/**
 * The picker's rows: "Machine default (agent)" first, then every other profile the machine has. A saved profile the machine no
 * longer has stays in the list, greyed, so the box never claims a choice it is not showing.
 */
export const profileChoices = (names: readonly string[], saved: string): readonly ProfileChoice[] => {
  const first: ProfileChoice = {
    value: MACHINE_DEFAULT_PROFILE,
    label: `Machine default (${DEFAULT_PROFILE_NAME})`,
  };
  const own = names
    .filter(name => name !== DEFAULT_PROFILE_NAME)
    .map((name): ProfileChoice => ({ value: name, label: name }));
  const missing =
    saved !== MACHINE_DEFAULT_PROFILE && saved !== DEFAULT_PROFILE_NAME && !names.includes(saved)
      ? [{ value: saved, label: saved, hint: 'Not on this machine', disabled: true } satisfies ProfileChoice]
      : [];
  return [first, ...own, ...missing];
};

/** What a typed name must be to be saved: a sentence when it cannot be, `null` when it can (empty is the machine's default). */
export const profileProblem = (typed: string): string | null => {
  const name = typed.trim();
  if (name.length > MAX_PROFILE_NAME) return `A profile name is at most ${MAX_PROFILE_NAME} characters.`;
  if (/\p{Cc}/u.test(name)) return 'A profile name has no control character.';
  return null;
};

/** The profile a settings file names, or the machine's; `undefined` is "not read yet", which says nothing about either. */
export const homeProfileSummary = (profile: string | undefined): string =>
  profile === undefined
    ? 'Browser profile'
    : profile === MACHINE_DEFAULT_PROFILE
      ? 'Profile: machine default'
      : `Profile: ${profile}`;
