/**
 * What the built-in agent (`ferretry-free` / `ferretry-strict`) is told about the login it spends: the wire it speaks and the
 * NAMES of the variables that hold its key and base URL. Never a value: the values reach its process through the Vault's
 * child environment.
 *
 * The shape is the harness plugin's `ProviderPlan` (`ferretry-harness/contract/provider.ts`, `ProviderPlanSchema`). It is spelled here, not imported,
 * because `ferretry-harness` depends on Logins and a plugin may not depend back on its dependent; the two are kept field-for-field the same.
 */
export type ProviderWire = 'anthropic-messages' | 'openai-chat' | 'openai-responses';

export interface ProviderPlan {
  readonly wire: ProviderWire;
  /** The variable that holds the key (its NAME). */
  readonly keyVar: string;
  /** The variable that holds the base URL, when the provider's address is carried as one (its NAME). */
  readonly baseUrlVar?: string;
  /** The provider's address, when it is fixed by the login's provider table and not carried as a variable. */
  readonly baseUrl?: string;
  /** The model a runtime on this login starts on, unless its profile names one. */
  readonly defaultModel?: string;
}
