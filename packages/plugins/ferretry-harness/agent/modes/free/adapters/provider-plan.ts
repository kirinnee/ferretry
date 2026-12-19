// Written for Ferretry: the names (never the values) of the variables a login's provider is reached through (contract `ProviderPlan`), so a bash command's environment can leave them out.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROVIDER_PLAN_FILE, ProviderPlanSchema } from '../../../../contract/index.ts';

/** `keyVar` and `baseUrlVar` of `<home>/provider-plan.json`; none when the file is absent or is not a plan. */
export function readPlanVars(home: string): readonly string[] {
  try {
    const plan = ProviderPlanSchema.safeParse(JSON.parse(readFileSync(join(home, PROVIDER_PLAN_FILE), 'utf8')));
    return plan.success ? [plan.data.keyVar, ...(plan.data.baseUrlVar ? [plan.data.baseUrlVar] : [])] : [];
  } catch {
    return [];
  }
}
