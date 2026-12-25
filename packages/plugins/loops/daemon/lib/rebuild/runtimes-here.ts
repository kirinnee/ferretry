/**
 * WHICH OF THESE RUNTIMES DOES NOT EXIST. A start answers "no" alike for a runtime that is used up and for one nobody ever made; only the
 * second is never cured by waiting. The owner's own name for a runtime starts it too, so it counts. While Runtimes cannot say, nothing is
 * called missing: the start itself still refuses what it cannot serve.
 */
import { RuntimeIdSchema, type RuntimesApi } from '@ferretry/plugin-runtimes/contract';

export type MissingRuntimes = (names: readonly string[]) => Promise<readonly string[]>;

export const missingRuntimes =
  (runtimes: () => Pick<RuntimesApi, 'resolve' | 'catalog'> | undefined): MissingRuntimes =>
  async names => {
    const api = runtimes();
    if (api === undefined) return [];
    try {
      const missing: string[] = [];
      for (const name of new Set(names)) {
        const id = RuntimeIdSchema.safeParse(name);
        const found = id.success ? await api.resolve(id.data) : undefined;
        if (found !== undefined && (found.ok || found.refusal !== 'unknown')) continue;
        if (!(await api.catalog()).some(view => view.label === name)) missing.push(name);
      }
      return missing;
    } catch {
      return [];
    }
  };
