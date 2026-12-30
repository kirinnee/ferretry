/**
 * What the setup import does with the keys it found: who may file them in the Vault, one create per name, and an honest
 * answer when a later create fails. The Vault write itself is create-only (`putNewOver`); this is the caller's side of it.
 */
import { cap, type CallerGovernance } from '@ferretry/core-gate/contract';
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { inSecretFamily } from '../account/secret-names.ts';
import { type ExecutorCaller, FleetCatalogRefusal } from './catalog-service.ts';
import type { LoginEnvPlan } from './setup-login-env.ts';

/** One key to file: its NAME and the value the daemon re-read from the host file. The value never leaves this path. */
export interface FiledSecret {
  readonly name: string;
  readonly value: string;
}

/**
 * Why this caller may not add secrets to the Vault, in words, or `undefined` when it may (or only needs a passkey the preview
 * does not ask for yet). `fleet.configure` on the route does not stand in for `secrets.configure`; no standing fails closed.
 */
function secretsRefusal(
  governance: CallerGovernance | undefined,
  stage: 'describe' | 'apply',
  /** Keys to file, or only a login that spends one that is filed already (a copy from another machine files none). */
  what: 'files' | 'binds',
): string | undefined {
  if (governance === undefined)
    return 'this daemon could not check whether this caller may add secrets, which is a daemon bug (update it: fy update)';
  const decision = governance.decide(cap('secrets', 'configure'));
  if (decision.allowed) return undefined;
  if (decision.refusal === 'step-up-required')
    return stage === 'describe'
      ? undefined
      : `${what === 'files' ? 'adding secrets' : 'making a login that uses a saved key'} from this device needs a passkey confirmation; unlock this machine and apply again`;
  if (what === 'binds')
    return 'this device may not change what uses the secret store, so a login that uses a saved key cannot be made from it';
  return 'this device may not add secrets to the secret store, so the keys found in your Claude Code or Codex settings cannot be imported from it';
}

/**
 * Throws, before anything is written, when this caller may not use the secret store for this plan: it has keys to file, or a login to make
 * that is bound to a key. The second counts for a key an earlier import filed as well: nothing is filed then, and the login would still
 * spend it.
 */
export function assertMayFileSecrets(
  { secrets, newLogins = [] }: Pick<LoginEnvPlan, 'secrets' | 'newLogins'>,
  caller: ExecutorCaller | undefined,
  stage: 'describe' | 'apply',
): void {
  const binds = newLogins.some(({ env = {} }) =>
    Object.values(env).some(value => secretReferencesIn(value).length > 0),
  );
  if (secrets.length === 0 && !binds) return;
  const why = secretsRefusal(caller?.governance, stage, secrets.length > 0 ? 'files' : 'binds');
  if (why !== undefined) throw new FleetCatalogRefusal('fleet_change_refused', `${why}; nothing was changed`);
}

/**
 * One entry per NAME: a key shared by several parts, or by a new part and an accepted update, is planned once under one name
 * (the planner hands a name out once per value), and a second create of it would answer `exists`.
 */
export const uniqueByName = <Secret extends FiledSecret>(secrets: readonly Secret[]): Secret[] => [
  ...new Map(secrets.map(secret => [secret.name, secret] as const)).values(),
];

/** Files each key, in order. A failure says exactly which names were already added (they stay) and that nothing else changed. */
export async function fileSecrets(
  put: (name: string, value: string) => Promise<void>,
  secrets: readonly FiledSecret[],
  /** Called before EACH put: throws once the request has ended, so the next key is never filed (what landed stays). */
  live?: () => void,
  /** Told each name as it is filed (the apply's ledger). */
  filed?: (name: string) => void,
): Promise<void> {
  const created: string[] = [];
  for (const secret of secrets) {
    live?.();
    try {
      await put(secret.name, secret.value);
      created.push(secret.name);
      filed?.(secret.name);
    } catch (error) {
      const why = error instanceof Error && error.message.length > 0 ? error.message : String(error);
      throw new FleetCatalogRefusal(
        'fleet_change_failed',
        created.length === 0
          ? `the secret store could not take ${secret.name}, so nothing was changed: ${why}`
          : `the secret store could not take ${secret.name}: ${why}. Already added to the secret store and kept: ${created.join(', ')}. Nothing else was changed.`,
      );
    }
  }
}

/**
 * Which held names an earlier import already filed with exactly the value this scan found again, as name -> that value. The
 * COMPARISON is the Vault's (`filedSame`: one boolean, true only for an entry this plugin's own create filed and nobody replaced
 * since); no value comes back and nothing here is a digest. `found` is a scan planned against an EMPTY store, so each name is the
 * one the import wants; the held names to ask about are that name's own family, as the planner names it (`NAME`, `NAME_2`, ...,
 * a long base shortened: `secret-names.ts`). Without `filedSame`, or when it fails, nothing is reused and the import files
 * under the next free name, as before.
 */
export async function reusableSecrets(
  found: readonly FiledSecret[],
  held: readonly string[],
  filedSame: ((name: string, value: string) => Promise<boolean>) | undefined,
): Promise<Map<string, string>> {
  const reusable = new Map<string, string>();
  if (filedSame === undefined) return reusable;
  for (const secret of found) {
    const stem = secret.name.replace(/_\d+$/u, '');
    for (const name of held) {
      if (!inSecretFamily(stem, name)) continue;
      if (await filedSame(name, secret.value).catch(() => false)) reusable.set(name, secret.value);
    }
  }
  return reusable;
}

/** What the answer says about the keys: the names it filed and the names it reused. Names only, never a value. */
export const secretSentences = (filed: readonly string[], reused: readonly string[]): string[] => [
  ...(filed.length === 0 ? [] : [`Filed in the secret store: ${filed.join(', ')}.`]),
  ...(reused.length === 0 ? [] : [`Reused from an earlier import: ${reused.join(', ')}.`]),
];
