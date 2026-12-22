/**
 * Reads the endpoint tables (`endpoints({ … })`, `@ferretry/kernel/contract`) a contract exports, for the generator and
 * the checks: a half that calls `api.list()` names no route key, so what it calls is read from the table.
 */
import { contractPath, type WorkspacePackage } from './workspace.ts';

/** One exported table: the identifier it is exported under, and each row's route key. */
export interface EndpointRows {
  readonly table: string;
  readonly rows: ReadonlyMap<string, string>;
}

export const isEndpointTable = (value: unknown): value is Readonly<Record<string, { readonly key: string }>> => {
  if (typeof value !== 'object' || value === null) return false;
  const rows = Object.values(value);
  return rows.length > 0 && rows.every(row => (row as { kind?: unknown } | null)?.kind === 'endpoint');
};

export async function endpointTables(pkg: WorkspacePackage): Promise<readonly EndpointRows[]> {
  const entry = contractPath(pkg);
  if (entry === undefined) return [];
  return Object.entries((await import(entry)) as Record<string, unknown>).flatMap(([table, value]) =>
    isEndpointTable(value)
      ? [{ table, rows: new Map(Object.entries(value).map(([name, row]) => [name, row.key])) }]
      : [],
  );
}
