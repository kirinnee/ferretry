import type { EndpointTable } from '@ferretry/kernel/contract';

/** The rows of one mount: Terminals' table is one, and each mount serves the rows it answers. */
export function rowsOf<const Table extends EndpointTable, const Name extends keyof Table & string>(
  table: Table,
  ...names: readonly Name[]
): Pick<Table, Name> {
  return Object.fromEntries(names.map(name => [name, table[name]])) as Pick<Table, Name>;
}
