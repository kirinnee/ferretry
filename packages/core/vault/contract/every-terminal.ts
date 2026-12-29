import { defineState, isFerretCredentialName } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import { z } from 'zod';
import { MAX_SECRETS_PER_DAEMON, SecretNameSchema } from './secrets.ts';

/**
 * "IN EVERY TERMINAL" (docs/secrets.md › In every terminal; design: Secrets › Scopes › Three ways in, #3).
 *
 * The owner may mark a secret so every terminal and job Terminals opens afterwards carries it in its environment, like a
 * line in a shell profile. It is OFF for every secret, it is the owner's to turn on (a passkey from a governed device: it
 * loosens), and EVERY FERRET CAN READ IT: they share the owner's user, so any of them can read any terminal's environment.
 *
 * What is kept is the NAMES that are marked, in `state/vault/every-terminal.json`. Never a value, and never inside the
 * sealed file (a mark is a fact about a name, so it survives a value's replacement).
 */
export const EveryTerminalDocumentSchema = z.strictObject({
  format: z.literal(1),
  /** The marked names, each once. */
  names: z.array(SecretNameSchema).max(MAX_SECRETS_PER_DAEMON),
});
export type EveryTerminalDocument = z.infer<typeof EveryTerminalDocumentSchema>;

export const EveryTerminalFile = defineState({
  name: 'every-terminal',
  path: 'every-terminal.json',
  store: 'json',
  format: 1,
  schema: EveryTerminalDocumentSchema,
  // 256 names of at most 64 characters is about 20 KB: a megabyte is far past anything this file can honestly hold.
  maxBytes: 1024 * 1024,
  mode: 0o600,
});

/** The warning the mark carries wherever it is shown (Settings › Secrets, `fy secret`): verbatim, the design's own words. */
export const EVERY_TERMINAL_WARNING = 'Every ferret can read these. They share your user.';

/**
 * Names a terminal's environment is never given, however a secret is marked: the kernel gives every child its own `PATH`
 * and `HOME`, the login shell picks `SHELL`, `LD_*` and `DYLD_*` change what every command loads, and `FY_*` are the
 * daemon's own names (a ferret's identity, the admin token), as is a ferret's credential under dsh's name. Terminals applies the same rule again at every open
 * (`terminalEnvironmentNameProblem`), so a mark that slips past this one still never reaches a shell.
 */
export function everyTerminalNameProblem(name: string): string | undefined {
  if (
    name === 'PATH' ||
    name === 'HOME' ||
    name === 'SHELL' ||
    name.startsWith('FY_') ||
    isFerretCredentialName(name) ||
    /^(?:DYLD|LD)_/u.test(name)
  )
    return `${name} cannot be put in every terminal: the daemon, the kernel or the login shell sets that name`;
  return undefined;
}

/**
 * A terminal is an unrestricted shell, so a secret with ANY host or program limit never goes in every terminal: turning the
 * mark ON is refused with this sentence, and a limit added to an already marked secret PAUSES the mark (the open skips it).
 */
export const everyTerminalLimitedSentence = (name: string): string =>
  `${name} has limits on which programs or sites may use it, so it can't go in every terminal; remove its limits first`;

/** What a Settings row says of a mark that is on but not in effect because the secret has limits. */
export const EVERY_TERMINAL_PAUSED = 'Paused: has limits';

/** `PUT /v1/secrets/:name/every-terminal` and `DELETE …`: what both answer (a name and the mark; never a value). */
export const EveryTerminalAnswerSchema = z.strictObject({ name: SecretNameSchema, everyTerminal: z.boolean() });
export type EveryTerminalAnswer = z.infer<typeof EveryTerminalAnswerSchema>;

/** Why the marked secrets could not be put in a new terminal's environment. Names only. */
export type EveryTerminalRefusal =
  | { readonly kind: 'missing'; readonly name: string }
  | { readonly kind: 'unreadable' };

/**
 * The marked secrets as a new terminal's environment: `NAME → value`, resolved afresh at this open and kept by nothing.
 * The Vault hands it to Terminals alone ({@link EVERY_TERMINAL_READER}).
 */
export type EveryTerminalOutcome = Result<Readonly<Record<string, string>>, EveryTerminalRefusal>;

/** The one plugin handed `VaultApi.everyTerminalEnvironment`: the one that opens terminals and jobs. */
export const EVERY_TERMINAL_READER = 'terminals';
