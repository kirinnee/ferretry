import type { EveryTerminalOutcome } from '@ferretry/core-vault/contract';
import { terminalEnvironmentNameProblem } from '../../../contract/wire.ts';

type Env = Readonly<Record<string, string>>;

/**
 * THE ENVIRONMENT A NEW TERMINAL OR JOB OPENS WITH (docs/secrets.md › In every terminal): the owner's plain
 * `terminals.yaml` environment, then the secrets the owner marked "In every terminal". A marked secret wins a name both
 * give: the owner marked THAT secret on purpose, while the file's value is a default.
 *
 * `read` is the Vault's answer for THIS open (resolved afresh, kept by nothing). Anything that stops a marked secret
 * reaching the shell REFUSES the open with a sentence that names the secret and never a value: a shell started without a
 * credential the owner asked it to have would fail later and elsewhere. `refuse` picks the error the route already
 * translates (terminal or job); `what` is "terminal" or "job". With no `read` (a Vault that offers none) nothing is marked.
 */
export async function openEnvironment(
  plain: Env,
  read: (() => Promise<EveryTerminalOutcome>) | undefined,
  what: 'terminal' | 'job',
  refuse: (message: string) => Error,
): Promise<Env> {
  if (read === undefined) return plain;
  const outcome = await read();
  if (!outcome.ok) {
    throw refuse(
      outcome.error.kind === 'missing'
        ? `The secret ${outcome.error.name} is marked "In every terminal" but the Vault no longer holds it, so this ${what} was not opened. The owner can set it again or turn it off in Settings › Secrets.`
        : `The secrets marked "In every terminal" could not be read, so this ${what} was not opened. The owner can turn the marks off in Settings › Secrets, or remove state/vault/every-terminal.json.`,
    );
  }
  for (const [name, value] of Object.entries(outcome.value)) {
    const problem =
      terminalEnvironmentNameProblem(name) ??
      (value.includes('\0') ? `${name} holds a NUL character, which no environment can carry` : undefined);
    if (problem !== undefined)
      throw refuse(
        `The secret ${name} is marked "In every terminal" but cannot be used there (${problem}), so this ${what} was not opened. The owner can turn it off in Settings › Secrets.`,
      );
  }
  return { ...plain, ...outcome.value };
}
