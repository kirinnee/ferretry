/**
 * `route-security`: no route, socket, member route or agent tool may LOOSEN its security descriptor against the committed
 * 5.0 snapshot, `scripts/validate/route-security.json`. It replaces `descriptor-parity`, which compared every descriptor
 * with the 4.x table; 5.0 keeps no compatibility with 4.x, so the baseline is now 5.0 itself.
 *
 * Compared fields are `COMPARED` (packages/core/kernel/testing/parity.ts) plus `guard` (the dispatcher's output guard)
 * and `demand` (the whole capability demand: `narrowing`, `promptsAsUse`, `boundProof`, `act`). A difference is fine only
 * when it can only REFUSE more callers (`isTightening`); anything else is a finding, unless `LOOSENINGS` names that exact
 * field on that exact route with the owner's reason. Rows are compared with the committed snapshot AND with the BASE's
 * committed snapshot (`--base`, CI's `FY_CHECK_BASE`, else origin/rebuild/5.0-after), so a diff that loosens a route and
 * rewrites the snapshot together still fails. A route the snapshot does not have, or one it has that is gone, is a
 * finding until the snapshot is rewritten:
 *
 *   bun scripts/validate/route-security.ts --write    rewrites the snapshot; refuses while any route is loosened
 *
 * So a new route lands with its descriptor in the PR's diff, a removed one leaves it, and a loosening can only land by a
 * reviewed `LOOSENINGS` line.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Manifest } from '../../packages/core/kernel/manifest/types.ts';
import { COMPARED, type DescriptorRow, rowsOf } from '../../packages/core/kernel/testing/parity.ts';
import { type Check, type Finding, runMain } from '../gen/lib/check.ts';

export const SNAPSHOT = 'scripts/validate/route-security.json';
/** The snapshot's shape: format 2 adds `guard` and the full capability demand (`demand`) to every row. */
export const SNAPSHOT_FORMAT = 2;
const CHECK = 'route-security';

/** Every compared field: the descriptor's, plus the output guard and the whole capability demand (its proof fields too). */
export const FIELDS = [...COMPARED, 'guard', 'demand'] as const;
export type Field = (typeof FIELDS)[number];

export interface FieldDiff {
  readonly field: Field;
  readonly before: string;
  readonly after: string;
}

const canonical = (value: unknown): string =>
  value === undefined || value === false
    ? '∅'
    : typeof value === 'object' && value !== null
      ? JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))))
      : String(value);

/** Every compared field that differs between the snapshot row and the current one. */
export function fieldDiffs(was: DescriptorRow, now: DescriptorRow, fields: readonly Field[] = FIELDS): FieldDiff[] {
  const out: FieldDiff[] = [];
  for (const field of fields)
    if (canonical(was[field]) !== canonical(now[field]))
      out.push({ field, before: canonical(was[field]), after: canonical(now[field]) });
  return out;
}

/**
 * One manifest's rows: `rowsOf`, plus `guard` (`secrets`, or `none` whatever its reason) and `demand`, the capability
 * demand as declared (`narrowing`, `promptsAsUse`, `boundProof` and `act` decide which proof Gate asks for).
 */
export function securityRowsOf(manifest: Manifest): DescriptorRow[] {
  const actions = manifest.actions;
  const raw = [
    ...(actions?.routes ?? []),
    ...(actions?.sockets ?? []),
    ...(actions?.memberRoutes ?? []),
    ...(actions?.agentTools ?? []),
  ] as unknown as readonly Record<string, unknown>[];
  return rowsOf(manifest).map((row, index) => {
    const declared = raw[index] ?? {};
    const extra: Record<string, unknown> = {};
    if (declared.guard !== undefined) extra.guard = declared.guard === 'secrets' ? 'secrets' : 'none';
    if (declared.capability !== undefined) extra.demand = declared.capability;
    return { ...row, ...extra };
  });
}

const MINIMUM_RANK: Readonly<Record<string, number>> = { none: 0, authenticated: 1, operator: 2, 'admin-token': 3 };

/**
 * The same passkey demand, now bound to ONE named act: a `configure` demand that held nothing but its capability and axis, and holds
 * the same two and an `act` now. The rule that decides (`decideCapability`) reads an act only to refuse a connector, so this can only
 * refuse more. THE ACT IN A MANIFEST IS NO PROTECTION BY ITSELF: that only a proof given for this act is taken is the handler's work
 * (`claimOwnerOnly` with the same act), which this check does not see. An act removed or swapped, any other proof field, another
 * capability or axis, and a `use` (which the owner's switches may leave without a passkey) are NOT this.
 */
function nowNamesItsAct(was: unknown, now: unknown): boolean {
  if (typeof was !== 'object' || was === null || typeof now !== 'object' || now === null) return false;
  const before = was as Readonly<Record<string, unknown>>;
  const { act, ...rest } = now as Readonly<Record<string, unknown>>;
  return (
    typeof act === 'string' &&
    act !== '' &&
    before.axis === 'configure' &&
    Object.keys(before).sort().join() === 'axis,capability' &&
    canonical(before) === canonical(rest)
  );
}

/**
 * A difference that can only REFUSE more callers: minimum rank up, caller any → person, a capability, `noStore`,
 * `privilegedOnly` or a `registry` resolver added, a guard from `none` to `secrets`. `consultsGrants` added is NOT one:
 * it hands the handler a grant standing it can act on. A demand that CHANGES (any proof field) is never one: it needs
 * a reviewed `LOOSENINGS` line. The one exception is {@link nowNamesItsAct}.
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
    case 'guard':
      return diff.before === 'none' && diff.after === 'secrets';
    case 'demand':
      return (diff.before === '∅' && diff.after !== '∅') || nowNamesItsAct(was.demand, now.demand);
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

/** "Update now" asks for the grant alone. The rows that hold what it lets in: `packages/core/gate/tests/unit/daemon/update-press.test.ts`. */
const UPDATE_PRESS =
  'The owner on the update of the app: "the update process is still pretty broken. and it require passkey unlock -- very annoying." (2026-12-26). The press carries nothing and puts in only the newest official build.';

export const LOOSENINGS: readonly Loosening[] = [
  {
    table: 'route',
    key: 'GET /v1/board/projects',
    field: 'noStore',
    reason:
      'Asked: "May your phone and browser remember the NAMES of your projects, so the board shows them while a computer is off? No folders. Gone when you remove the device." The owner gave this question no words of its own and wrote on the whole list: "everything i didn\'t answer means == approve" (2026-12-24).',
  },
  { table: 'route', key: 'POST /v1/update-door', field: 'capability', reason: UPDATE_PRESS },
  { table: 'route', key: 'POST /v1/update-door', field: 'demand', reason: UPDATE_PRESS },
  { table: 'route', key: 'POST /v1/update-door', field: 'unlockExempt', reason: UPDATE_PRESS },
];

/**
 * A row's identity: its table and key with every named path segment reduced to its kind, a parameter (`:name`) to `:_` and
 * a catch-all (`*name`) to `*_`, because the router (packages/core/kernel/host/router.ts) matches both by POSITION and
 * only at the start of a segment. A renamed one is the same endpoint, so it is still compared with what it was. A trailing
 * slash is dropped: the router ignores the empty segment it makes.
 */
const keyOf = (row: DescriptorRow): string =>
  `${row.table}\t${row.key.replace(/(?<=\/)([:*])[^/]+/gu, '$1_').replace(/(?<=[^\s/])\/+$/u, '')}`;

/** The loosenings of `now` against `before`, for every row both hold; `against` names the baseline in the sentence. */
export function looseningFindings(
  before: readonly DescriptorRow[],
  now: readonly DescriptorRow[],
  against: string,
  accepted: readonly Loosening[] = LOOSENINGS,
  fields: readonly Field[] = FIELDS,
): Finding[] {
  const was = new Map(before.map(row => [keyOf(row), row] as const));
  const out: Finding[] = [];
  for (const row of now) {
    const old = was.get(keyOf(row));
    if (old === undefined) continue;
    const loose = fieldDiffs(old, row, fields).filter(
      diff =>
        !isTightening(diff, old, row) &&
        !accepted.some(a => a.table === row.table && a.key === row.key && a.field === diff.field),
    );
    if (loose.length > 0)
      out.push({
        check: CHECK,
        where: `${row.table} ${row.key}`,
        message: `loosened against ${against}: ${loose.map(d => `${d.field} ${d.before} → ${d.after}`).join('; ')} (a loosening needs a LOOSENINGS line with the owner's reason)`,
      });
  }
  return out;
}

/** Every finding of `now` against the committed `snapshot`: loosenings, and rows it lacks or no longer has. */
export function routeSecurityFindings(
  snapshot: readonly DescriptorRow[],
  now: readonly DescriptorRow[],
  accepted: readonly Loosening[] = LOOSENINGS,
): Finding[] {
  const out = looseningFindings(snapshot, now, SNAPSHOT, accepted);
  // A row that changed without loosening (tightened, an accepted loosening, a renamed parameter) still makes the
  // committed snapshot stale: left so, a later loosening back to the old value would show no diff and pass.
  const loose = new Set(out.map(finding => finding.where));
  const before = new Map(snapshot.map(row => [keyOf(row), row] as const));
  for (const row of now) {
    const old = before.get(keyOf(row));
    if (old === undefined || loose.has(`${row.table} ${row.key}`)) continue;
    const moved = fieldDiffs(old, row).map(d => `${d.field} ${d.before} → ${d.after}`);
    if (old.key !== row.key) moved.unshift(`key ${old.key} → ${row.key}`);
    if (moved.length > 0)
      out.push({
        check: CHECK,
        where: `${row.table} ${row.key}`,
        message: `snapshot is out of date (${moved.join('; ')}); run bun scripts/validate/route-security.ts --write`,
      });
  }
  const was = new Set(snapshot.map(keyOf));
  const next = new Set(now.map(keyOf));
  for (const row of now)
    if (!was.has(keyOf(row)))
      out.push({
        check: CHECK,
        where: `${row.table} ${row.key}`,
        message: `not in ${SNAPSHOT}; run bun scripts/validate/route-security.ts --write`,
      });
  for (const row of snapshot)
    if (!next.has(keyOf(row)))
      out.push({
        check: CHECK,
        where: `${row.table} ${row.key}`,
        message: 'gone; run bun scripts/validate/route-security.ts --write',
      });
  return out;
}

interface Snapshot {
  readonly format?: number;
  readonly rows: readonly DescriptorRow[];
}

/** The approved baseline commit `scripts/ci/check-base.sh` names as `ANCHOR` (its one owner); undefined when unreadable. */
export function anchorOf(root: string): string | undefined {
  const script = join(root, 'scripts/ci/check-base.sh');
  if (!existsSync(script)) return undefined;
  return /^ANCHOR="([0-9a-f]{40})"$/mu.exec(readFileSync(script, 'utf8'))?.[1];
}

/**
 * The BASE's committed snapshot, so a change cannot loosen a route and rewrite the snapshot in the same diff: `ref`'s
 * file. A base that has no snapshot throws: the snapshot is committed, so its absence means nothing proves no route
 * loosened. The one exception is the fixed approved baseline `scripts/ci/check-base.sh` falls back to (its `ANCHOR`, the
 * base of a pull request into main), which predates the snapshot: that base has nothing to compare and nothing can add it.
 * A base that was NAMED (`--base`, CI's `FY_CHECK_BASE`) but is not in this clone throws, as `after-merge` does.
 */
export function readBaseSnapshot(root: string, ref: string, named: boolean): Snapshot | undefined {
  const known = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd: root,
    encoding: 'utf8',
  });
  if (known.status !== 0) {
    if (named) throw new Error(`the base ${ref} is not in this clone, so nothing proves no route loosened; fetch it`);
    return undefined;
  }
  const shown = spawnSync('git', ['show', `${ref}:${SNAPSHOT}`], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (shown.status !== 0 && String(known.stdout).trim() === anchorOf(root)) return undefined;
  if (shown.status !== 0)
    throw new Error(`the base ${ref} has no ${SNAPSHOT}, so nothing proves no route loosened against it`);
  return JSON.parse(shown.stdout) as Snapshot;
}

/**
 * The fields a snapshot of that format holds, so a base of an older format is compared on what both carry: format 1
 * (no `format` key) has `COMPARED` only; `guard` and `demand` arrive with format 2. Any other format throws.
 */
export function fieldsOfFormat(format: number | undefined): readonly Field[] {
  if (format === undefined) return COMPARED;
  if (format === SNAPSHOT_FORMAT) return FIELDS;
  throw new Error(`${SNAPSHOT} format ${format} is not one this check knows (1 or ${SNAPSHOT_FORMAT})`);
}

/** Whether a finding blocks `--write`: a loosening does, a new or removed route does not. */
const blocksWrite = (finding: Finding): boolean => finding.message.startsWith('loosened');

/** The snapshot rows in a stable order, so a rewrite only shows what moved. */
export const sorted = (rows: readonly DescriptorRow[]): DescriptorRow[] =>
  [...rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));

export const check: Check = {
  name: CHECK,
  summary:
    'no route, socket, member route or tool loosens its security descriptor against the 5.0 snapshot or the base',
  async run(ctx) {
    const model = await ctx.model();
    const now = model.loaded.flatMap(s => securityRowsOf(s.manifest));
    const file = join(ctx.root, SNAPSHOT);
    const committed = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Snapshot) : { rows: [] };
    const findings: Finding[] =
      committed.format === SNAPSHOT_FORMAT
        ? routeSecurityFindings(committed.rows, now)
        : [
            {
              check: CHECK,
              where: SNAPSHOT,
              message: `is not format ${SNAPSHOT_FORMAT}; run bun scripts/validate/route-security.ts --write`,
            },
          ];
    const ref = ctx.base ?? 'origin/rebuild/5.0-after';
    try {
      const base = readBaseSnapshot(ctx.root, ref, ctx.base !== undefined);
      if (base !== undefined)
        findings.push(...looseningFindings(base.rows, now, ref, LOOSENINGS, fieldsOfFormat(base.format)));
    } catch (error) {
      findings.push({ check: CHECK, where: SNAPSHOT, message: error instanceof Error ? error.message : String(error) });
    }
    if (process.argv.includes('--write')) {
      const blocking = findings.filter(blocksWrite);
      if (blocking.length > 0) return blocking;
      writeFileSync(file, `${JSON.stringify({ format: SNAPSHOT_FORMAT, rows: sorted(now) }, null, 2)}\n`);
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
