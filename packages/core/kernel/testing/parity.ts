import type { Manifest } from '../manifest/types.ts';

/**
 * A manifest's routes, sockets, member routes and tools as security-descriptor rows, and the field comparison the
 * `route-security` check (scripts/validate/route-security.ts) runs against its committed 5.0 snapshot.
 */
export type Table = 'route' | 'socket' | 'member' | 'tool';

export interface DescriptorRow {
  readonly table: Table;
  readonly key: string;
  readonly [field: string]: unknown;
}

export const COMPARED = [
  'minimum',
  'caller',
  'ferretDoor',
  'privilegedOnly',
  'unlockExempt',
  'principal',
  'capability',
  'consultsGrants',
  'wardenRemedy',
  'noStore',
  'compress',
  'precedence',
  'available',
  'member',
  'registry',
] as const;

/** One manifest's descriptors in the fixture's row shape. */
export function rowsOf(manifest: Manifest): DescriptorRow[] {
  const rows: DescriptorRow[] = [];
  const common = (d: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const field of COMPARED) {
      const value = d[field];
      if (value === undefined || value === false) continue;
      if (field === 'ferretDoor' || field === 'available') out[field] = true;
      else if (field === 'capability') {
        const c = value as { capability: string; axis: string; narrowing?: true };
        out[field] = { capability: c.capability, axis: c.axis, ...(c.narrowing === true ? { narrowing: true } : {}) };
      } else out[field] = value;
    }
    return out;
  };
  for (const r of manifest.actions?.routes ?? []) rows.push({ table: 'route', key: r.key, ...common(r as never) });
  for (const s of manifest.actions?.sockets ?? []) rows.push({ table: 'socket', key: s.key, ...common(s as never) });
  for (const m of manifest.actions?.memberRoutes ?? [])
    rows.push({ table: 'member', key: m.key, ...common(m as never) });
  for (const t of manifest.actions?.agentTools ?? []) rows.push({ table: 'tool', key: t.name, ...common(t as never) });
  return rows;
}

const canonical = (value: unknown): string =>
  value === undefined || value === false
    ? '∅'
    : typeof value === 'object' && value !== null
      ? JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))))
      : String(value);

export interface FieldDiff {
  readonly field: (typeof COMPARED)[number];
  readonly before: string;
  readonly after: string;
}

/** Every compared field that differs between the snapshot row and the current one. */
export function fieldDiffs(was: DescriptorRow, now: DescriptorRow): FieldDiff[] {
  const out: FieldDiff[] = [];
  for (const field of COMPARED) {
    const before = was[field];
    if (canonical(before) !== canonical(now[field]))
      out.push({ field, before: canonical(before), after: canonical(now[field]) });
  }
  return out;
}
