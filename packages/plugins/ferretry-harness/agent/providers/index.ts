import type { ProviderAdapter, ProviderHooks, ProviderPlan } from '../../contract/index.ts';

/** The wire adapter for a login's plan; `env` holds the variables the plan names. Built by the providers PR (B). */
export function createProvider(
  _plan: ProviderPlan,
  _env: Readonly<Record<string, string>>,
  _hooks?: ProviderHooks,
): ProviderAdapter {
  throw new Error('not built yet');
}
