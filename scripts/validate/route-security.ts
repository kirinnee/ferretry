/**
 * `route-security`: no route, socket, member route or agent tool may LOOSEN its security descriptor against the committed
 * 5.0 snapshot, `scripts/validate/route-security.json`. It replaces `descriptor-parity`, which compared every descriptor
 * with the 4.x table; 5.0 keeps no compatibility with 4.x, so the baseline is now 5.0 itself.
 *
 * Compared fields are `COMPARED` (packages/core/kernel/testing/parity.ts): `minimum`, `caller`, `ferretDoor`,
 * `privilegedOnly`, `unlockExempt`, `principal`, `capability`, `consultsGrants`, `wardenRemedy`, `noStore`, `compress`,
 * `precedence`, `available`, `member`, `registry`. A difference is fine only when it can only REFUSE more callers
 * (`isTightening`); anything else is a finding, unless `LOOSENINGS` names that exact field on that exact route with the
 * owner's reason. A route the snapshot does not have, or one it has that is gone, is a finding until the snapshot is
 * rewritten:
 *
 *   bun scripts/validate/route-security.ts --write    rewrites the snapshot; refuses while any route is loosened
 *
 * So a new route lands with its descriptor in the PR's diff, a removed one leaves it, and a loosening can only land by a
 * reviewed `LOOSENINGS` line.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type DescriptorRow, type FieldDiff, fieldDiffs, rowsOf } from '../../packages/core/kernel/testing/parity.ts';
import { type Check, type Finding, runMain } from '../gen/lib/check.ts';

export const SNAPSHOT = 'scripts/validate/route-security.json';
const CHECK = 'route-security';

const MINIMUM_RANK: Readonly<Record<string, number>> = { none: 0, authenticated: 1, operator: 2, 'admin-token': 3 };

/**
 * A difference that can only REFUSE more callers: minimum rank up, caller any → person, a capability, `noStore`,
 * `privilegedOnly` or a `registry` resolver added. `consultsGrants` added is NOT one: it hands the handler a grant
 * standing it can act on, and a handler that fails closed without one can succeed with it.
 */
export function isTightening(diff: FieldDiff, was: DescriptorRow, now: DescriptorRow): boolean {
  switch (diff.field) {
    case 'minimum':
      return (
        (MINIMUM_RANK[String(now.minimum)] ?? -1) >
        (MINIMUM_RANK[String(was.minimum ?? 'none')] ?? Number.MAX_SAFE_INTEGER)
      );
    case 'caller':
      return (was.caller === undefined || was.caller === 'any') && now.caller === 'person';
    case 'capability':
    case 'noStore':
    case 'privilegedOnly':
    case 'registry':
      return diff.before === '∅' && diff.after !== '∅';
    default:
      return false;
  }
}

/** One loosening the owner accepted: exactly one field on exactly one route, with why. */
export interface Loosening {
  readonly table: string;
  readonly key: string;
  readonly field: string;
  readonly reason: string;
}

export const LOOSENINGS: readonly Loosening[] = [];

const keyOf = (row: DescriptorRow): string => `${row.table}\t${row.key}`;

/** Every finding of `now` against `snapshot`; `accepted` excuses one field on one route each. */
export function routeSecurityFindings(
  snapshot: readonly DescriptorRow[],
  now: readonly DescriptorRow[],
  accepted: readonly Loosening[] = LOOSENINGS,
): Finding[] {
  const out: Finding[] = [];
  const was = new Map(snapshot.map(row => [keyOf(row), row] as const));
  const next = new Map(now.map(row => [keyOf(row), row] as const));
  for (const [key, row] of next) {
    const where = `${row.table} ${row.key}`;
    const before = was.get(key);
    if (before === undefined) {
      out.push({
        check: CHECK,
        where,
        message: `not in ${SNAPSHOT}; run bun ${'scripts/validate/route-security.ts'} --write`,
      });
      continue;
    }
    const loose = fieldDiffs(before, row).filter(
      diff =>
        !isTightening(diff, before, row) &&
        !accepted.some(a => a.table === row.table && a.key === row.key && a.field === diff.field),
    );
    if (loose.length > 0)
      out.push({
        check: CHECK,
        where,
        message: `loosened: ${loose.map(d => `${d.field} ${d.before} → ${d.after}`).join('; ')} (a loosening needs a LOOSENINGS line with the owner's reason)`,
      });
  }
  for (const [key, row] of was)
    if (!next.has(key))
      out.push({
        check: CHECK,
        where: `${row.table} ${row.key}`,
        message: `gone; run bun scripts/validate/route-security.ts --write`,
      });
  return out;
}

/** Whether a finding blocks `--write`: a loosening does, a new or removed route does not. */
const blocksWrite = (finding: Finding): boolean => finding.message.startsWith('loosened:');

/** The snapshot rows in a stable order, so a rewrite only shows what moved. */
export const sorted = (rows: readonly DescriptorRow[]): DescriptorRow[] =>
  [...rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));

export const check: Check = {
  name: CHECK,
  summary: 'no route, socket, member route or tool loosens its security descriptor against the 5.0 snapshot',
  async run(ctx) {
    const model = await ctx.model();
    const now = model.loaded.flatMap(s => rowsOf(s.manifest));
    const file = join(ctx.root, SNAPSHOT);
    const snapshot = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { rows: DescriptorRow[] }).rows : [];
    const findings = routeSecurityFindings(snapshot, now);
    if (process.argv.includes('--write')) {
      const blocking = findings.filter(blocksWrite);
      if (blocking.length > 0) return blocking;
      writeFileSync(file, `${JSON.stringify({ rows: sorted(now) }, null, 2)}\n`);
      return [];
    }
    return findings;
  },
};

if (import.meta.main)
  await runMain(
    check,
    process.argv.slice(2).filter(arg => arg !== '--write'),
  );
