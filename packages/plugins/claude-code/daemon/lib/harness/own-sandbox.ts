/**
 * A ferret whose Git is an account of Ferretry, in CLAUDE'S OWN SANDBOX (`pane-env.personSshKeys`). That sandbox starts Git with an ssh command of
 * its own in the place of the pane's, so neither the account's key nor Ferretry's check is asked there. Claude keeps `~/.ssh` from
 * sandboxed commands by itself since {@link HIDES_SSH_SINCE}; an older one is told the same by this launch, so both behave alike.
 */
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import { compareVersions } from '../update/recipes.ts';

export const HIDES_SSH_SINCE = '2.1.341';

const accountsGit = (parts: readonly LaunchPart[]): boolean =>
  parts.some(part => part.kind === 'pane-env' && part.personSshKeys === 'hidden-in-sandbox');

/** What the launch's own settings say. It adds to the person's lists and turns no sandbox on. A version nobody can read is told too. */
export function sandboxSettings(
  parts: readonly LaunchPart[],
  version: string | undefined,
): { readonly sandbox?: { readonly filesystem: { readonly denyRead: readonly string[] } } } {
  const order = version === undefined ? undefined : compareVersions(version, HIDES_SSH_SINCE);
  return !accountsGit(parts) || (order !== undefined && order >= 0)
    ? {}
    : { sandbox: { filesystem: { denyRead: ['~/.ssh'] } } };
}

/** What the ferret is told where its settings turn that sandbox on: inside, ssh says "Permission denied" and nothing else. */
export const SSH_IN_SANDBOX =
  'Claude Code\'s own sandbox is on for this ferret. Inside it `git push` and `git fetch` over ssh never reach this project\'s Git account, whatever the sandbox is opened for: most end with "Permission denied" or "Could not read from remote repository". Run them outside the sandbox, where Ferretry answers for this project\'s Git; if that is not allowed here, tell the person: the sandbox has to be off for this ferret.';

/** `settings`: the documents the launch hands over, the lower one first; the last that says it wins, as Claude reads them. */
export function sandboxInstruction(parts: readonly LaunchPart[], settings: readonly unknown[]): readonly string[] {
  const on = settings.reduce<unknown>(
    (said, document) => (document as { sandbox?: { enabled?: unknown } } | null | undefined)?.sandbox?.enabled ?? said,
    false,
  );
  return on === true && accountsGit(parts) ? [SSH_IN_SANDBOX] : [];
}
