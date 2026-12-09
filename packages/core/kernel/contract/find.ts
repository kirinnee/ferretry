import type { Instant } from '@ferretry/std';
import type { CapabilityDemand, CredentialMinimum, RouteCaller } from './route.ts';

/**
 * Find (CORE-9): one query shape, one page shape and one declaration for every kind of thing a person or an agent lists
 * (`ferret`, `task`, `lesson`, …). TYPES ONLY here: nothing reads them until CORE-9 lands, so every field a later PR
 * enforces is optional or absent from a caller's way until then. One noun per kind, the code's own word, no aliases.
 * Limits CORE-9 enforces: 50 rows by default, 200 at most, and a page's encoded answer is at most 256 KiB.
 */

/** What one filter column holds; a `where` clause is checked against it. */
export type FindColumnType = 'text' | 'integer' | 'instant' | 'boolean';

export interface FindColumn {
  readonly name: string;
  readonly type: FindColumnType;
}

/**
 * The keyset position of a page: the index epoch (a rebuild changes it, so a stale cursor is refused with a sentence,
 * never read as a position) and the sort key of the last row served. Opaque to a client, which passes it back as given.
 */
export interface FindCursor {
  readonly epoch: number;
  readonly key: string;
}

/** `where`: one column compared to one value, all clauses ANDed. */
export interface FindClause {
  readonly column: string;
  readonly op: 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge';
  readonly value: string | number | boolean;
}

/** What a caller asks (`GET /v1/find/<kind>`, `fy <kind> ls`, the MCP `find` tool): the same fields on all three. */
export interface FindQuery {
  readonly kind: string;
  /** A sub-type of the kind, when the kind has one (a card's lane category). A wrong one answers the valid list. */
  readonly type?: string;
  readonly state?: string;
  readonly where?: readonly FindClause[];
  /** Matched against the row's MASKED search text only; a text that matches a current secret is refused. */
  readonly search?: string;
  /** Default 50, at most 200. */
  readonly limit?: number;
  readonly cursor?: FindCursor;
}

/** One row of a page: the id, the kind's own columns, and nothing a caller's standing may not read. */
export interface FindRow {
  readonly id: string;
  readonly columns: Readonly<Record<string, string | number | boolean | null>>;
}

/**
 * How current a page is: `asOf` is when the index last agreed with its store; `late` is true while a background pass
 * (a re-mask after a vault change, a pending write) is still behind, so a page is honest about being incomplete.
 */
export interface FindFreshness {
  readonly asOf: Instant;
  readonly late: boolean;
}

/** One page: one indexed query, never a store load. `next` is absent on the last page. */
export interface FindPage {
  readonly kind: string;
  readonly rows: readonly FindRow[];
  readonly next?: FindCursor;
  readonly freshness: FindFreshness;
}

/** The two-phase state of one index row: `pending` before its store write, `final` after (boot re-checks only `pending`). */
export type FindRowPhase = 'pending' | 'final';

/**
 * The backing index a kind MUST name to register: one sqlite table per kind. `maskGeneration` is the redaction
 * generation the search text was masked under, so a vault change finds rows to re-mask without walking the store.
 * `scopeColumn` is the row-scope column (lineage or owner), so scoping is a WHERE clause.
 */
export interface FindIndexSpec {
  /** The sqlite table, created by the kernel's `findIndex` helper. */
  readonly table: string;
  /** The column the keyset cursor sorts by (its name; the id breaks ties). */
  readonly sortKey: string;
  readonly columns: readonly FindColumn[];
  readonly scopeColumn?: string;
}

/**
 * A kind's declaration. It carries the route descriptor fields (`minimum`, `caller`, `capability`, `privilegedOnly`,
 * the row scope) so every generated route, verb and tool copies them and descriptor-parity covers the generated surfaces.
 * `index` is required: a kind with no backing index does not type-check, so a page can never be a store load.
 */
export interface FindableDecl {
  readonly kind: string;
  /** The words a person says, singular and plural (`ferret` / `ferrets`). One noun per kind. */
  readonly noun: { readonly singular: string; readonly plural: string };
  readonly types?: readonly string[];
  readonly states?: readonly string[];
  /** REQUIRED: the index that serves every page of this kind. */
  readonly index: FindIndexSpec;
  readonly minimum: CredentialMinimum;
  readonly caller: RouteCaller;
  readonly capability?: CapabilityDemand;
  readonly privilegedOnly?: true;
  /** Who may see a row: `lineage` (a ferret sees its own subtree), `owner` (rows it owns) or `all`. */
  readonly rowScope: 'lineage' | 'owner' | 'all';
}
