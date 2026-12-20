/**
 * `descriptor-parity` (§7.1, §7.9): a route, socket, member route or agent tool differs from today's table, until the
 * change is recorded with a reason. Today's table is `scripts/gen/today/routes.json`, extracted from the 4.x
 * reference checkout by `scripts/gen/today/extract.ts`. Deliberate changes are lines of
 * one `descriptor-parity-changes.tsv` PER PACKAGE (in the package's own folder, so a PR that adds a route touches no shared
 * file): `table<TAB>key<TAB>change<TAB>reason`, where `change` is
 * `moved` (a `removed` that names its 5.0 key, `table<TAB>old<TAB>moved<TAB>new<TAB>reason`: the new key must exist
 * with the same method and be recorded `added` or `moved-changed`, one old key per new key, and the pair is judged
 * exactly like a derived one, so a record never blesses a loosening),
 * `removed` (today has it, 5.0 does not), `added` (5.0 only), `changed` (fields differ) or `moved-changed` (a 5.0-only route
 * that replaces a removed one and differs from it as the reason says; a moved pair that differs with no such record fails).
 *
 * Compared fields are today's descriptor, field for field: `minimum`, `caller`, `ferretDoor` (presence),
 * `privilegedOnly`, `unlockExempt`, `capability` (name, axis, narrowing), `consultsGrants`, `wardenRemedy`,
 * `noStore`, `compress`, `precedence`, `available` (presence), and for member routes `member` and `registry`. An agent
 * tool is compared by presence only: today it is an MCP wrapper in `fy` with no descriptor of its own. The new
 * `audit` and `guard` fields have no counterpart today and are not compared. A field today's extractor could not
 * resolve (`unresolved:…`) is not compared and is counted in the output.
 *
 * A new 5.0 `route` under its OWN plugin's prefix (`/v1/<plugin-id>` or `/v1/<plugin-id>/…`, the id being the folder of the
 * package whose manifest declares it) that today has no counterpart is `added` with no record: the prefix is the plugin's, so
 * nothing today could have had it (`withImplicitAdded`). A route elsewhere, a socket, a member route or a tool still needs one.
 *
 * A record lives only in the file of the package that owns it: the package whose manifest declares the 5.0 key (for `moved`,
 * the NEW key), and for `removed` the package that declares the same route under its renamed words (`shape`). A `removed`
 * record no package replaces (a shim, a deleted feature) lives in `scripts/validate/descriptor-parity-retired.tsv`, the one
 * shared file. A record in the wrong file is refused with a sentence saying which file it goes in.
 *
 *   bun scripts/validate/descriptor-parity.ts [--report]   (--report prints every difference as a table and exits 0)
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type DescriptorRow,
  type FieldDiff,
  fieldDiffs,
  parity,
  rowsOf,
} from '../../packages/core/kernel/testing/parity.ts';
import { type Check, type Finding, runMain } from '../gen/lib/check.ts';
import { packageRoots } from '../ci/one-folder.ts';

export const TODAY_ROUTES = 'scripts/gen/today/routes.json';
/** A package's records: `<package>/descriptor-parity-changes.tsv`. */
export const CHANGES_FILE = 'descriptor-parity-changes.tsv';
/** The records no package owns: a `removed` route with no 5.0 counterpart. */
export const RETIRED_CHANGES = 'scripts/validate/descriptor-parity-retired.tsv';

// ─── moved routes ────────────────────────────────────────────────────────────────────────────────────────────────

// The words design §1.4 replaced in a path, as the descriptor-parity-changes records name them.
const RENAMED: Readonly<Record<string, string>> = {
  sessions: 'ferrets',
  tasks: 'cards',
  imports: 'links',
  learning: 'lessons',
};

/** A path with its params and the replaced words collapsed, so a moved route and today's compare equal. */
export const shape = (key: string): string =>
  key
    .split('/')
    .map(part => (part.startsWith(':') ? ':' : (RENAMED[part] ?? part)))
    .join('/');

const MINIMUM_RANK: Readonly<Record<string, number>> = { none: 0, authenticated: 1, operator: 2, 'admin-token': 3 };

/**
 * A difference that can only REFUSE more callers than today: minimum rank up, caller any → person, a capability
 * added, `noStore` or `privilegedOnly` added, a `registry` resolver added (it names where the handler already read the
 * registry from). `consultsGrants` added is NOT one: it hands the handler a grant standing it can act on, and a handler that
 * fails closed without one can succeed with it, so it is judged only through `RESTORED_ACTS`. Anything else is not
 * a tightening, so a record can never bless a loosening.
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

/**
 * One named, bounded exception to "a recorded difference must be a tightening": a change that ENABLES an act but only
 * restores what 4.x did. It is exactly one `field` addition on exactly one 5.0 route, never a rule over a field, and it is
 * honoured only while `proof` (a live test in that file with that exact title) exists; `check` fails when the proof is gone
 * or the route no longer differs, so an entry cannot outlive its reason.
 */
export interface RestoredAct {
  readonly table: string;
  /** The 5.0 route key. */
  readonly key: string;
  readonly field: string;
  readonly reason: string;
  readonly proof: { readonly file: string; readonly title: string };
}

export const RESTORED_ACTS: readonly RestoredAct[] = [
  {
    table: 'route',
    key: 'POST /v1/ferrets',
    field: 'consultsGrants',
    reason:
      "4.x asked the terminal.use grant decision itself for a start outside every project; 5.0 reads it through Gate, which gives a call that standing only when the route asks. Without it every such start answered 503 launch_gate_unavailable. It enables the granted device's start, and only that: an ungranted device and a relayed caller stay refused",
    proof: {
      file: 'packages/core/gate/tests/unit/daemon/launch-roots-caller.test.ts',
      title:
        'B2 consultsGrants on POST /v1/ferrets restores the terminal.use decision: a granted device reaches it, an ungranted device and a relayed caller stay refused',
    },
  },
];

/**
 * The other named, bounded exception: a route 4.x served `noStore` that 5.0 lets the DEVICE hold sealed at rest
 * (`keep: true`, `packages/app/src/client/held-routes.ts`), so it can no longer say `noStore`. A route is one entry, never a
 * rule over a field: it names why a sealed copy at rest is acceptable, and is honoured only while the route's manifest entry
 * still says `keep: true` AND `proof` (a live test in that file with that exact title) exists; `check` fails when either
 * is gone, so an entry cannot outlive its reason. It excuses exactly the removal of `noStore`: any other difference on the
 * route is still judged as a tightening.
 */
export interface KeptRoute {
  readonly table: string;
  /** The 5.0 route key. */
  readonly key: string;
  readonly reason: string;
  readonly proof: { readonly file: string; readonly title: string };
}

export const KEPT_ROUTES: readonly KeptRoute[] = [
  {
    table: 'route',
    key: 'GET /v1/ferrets',
    reason:
      'the ferret list is name, title, folder, state, notice, login, runtime, harness conversation (resume) id, transcript path, provenance, quota and waiting condition (no tokens); the app holds it sealed per machine (AES-GCM, non-extractable key), wipes it on unpair, refusal and a changed standing, and draws it before the daemon answers',
    proof: {
      file: 'packages/core/ferrets/tests/unit/list-compression.test.ts',
      title: 'R-0134 the ferret list is held on the device: keep, no longer noStore, and no other ferret read is kept',
    },
  },
  {
    table: 'route',
    key: 'GET /v1/agenda/open',
    reason:
      "the Inbox's held roll-up is held sealed as view=summary rows, which leave off the long prose; at rest is the title, the reason, the ask and its options, the questions, form field definitions, steps, links, the ask's history entries and your replies, answer receipts, and who raised it and when (an input ask arrives with the list's fixed sentences); an accepted risk, listed in docs/security.md \"The Inbox's held roll-up on this device\"",
    proof: {
      file: 'packages/plugins/agenda/tests/unit/daemon/agenda-open-summary.test.ts',
      title: 'the roll-up is kept on the device and is no longer noStore, with its at-rest reason written beside it',
    },
  },
  {
    table: 'route',
    key: 'GET /v1/ferrets/:ferretId/log-page',
    reason:
      'the transcript tail (the redacted transcript as the chat shows it, tool rows and the words of sent messages included; never a question, prompt, input request, attachment or image); the app holds it sealed per machine (AES-GCM, non-extractable key), wipes it on unpair, 4403, a changed standing and a grant refusal, and draws it before the daemon answers',
    proof: {
      file: 'packages/plugins/conversation/tests/unit/manifest.test.ts',
      title: 'only the transcript tail is held on the device: no other Conversation read is keep:true (perf PR 5)',
    },
  },
  {
    table: 'route',
    key: 'GET /v1/ferrets/:ferretId/sends',
    reason:
      'the send ledger (the words of messages sent to the ferret, redacted as the chat shows them); the app holds it sealed per machine (AES-GCM, non-extractable key), wipes it on unpair, 4403, a changed standing and a grant refusal, and draws it before the daemon answers',
    proof: {
      file: 'packages/core/mailbox/tests/unit/held-routes.test.ts',
      title: 'the ledger and the queue are kept, not noStore, and built under the secrets guard',
    },
  },
  {
    table: 'route',
    key: 'GET /v1/ferrets/:ferretId/queue',
    reason:
      'the queue (the words of messages waiting for the ferret, redacted as the chat shows them); the app holds it sealed per machine (AES-GCM, non-extractable key), wipes it on unpair, 4403, a changed standing and a grant refusal, and draws it before the daemon answers',
    proof: {
      file: 'packages/core/mailbox/tests/unit/held-routes.test.ts',
      title: 'the ledger and the queue are kept, not noStore, and built under the secrets guard',
    },
  },
  {
    table: 'route',
    key: 'GET /v1/board/tasks/:taskId',
    reason:
      "the board's task text as the board draws it (titles, summaries, now / done / next, PR links and their state, lanes, who owns a task, an ask's text, the newest five history entries; notes included, which can quote what a ferret saw; never a pane, page or vault text); the app holds it sealed per machine (AES-GCM, non-extractable key), wipes it on unpair, 4403, a changed standing and a grant refusal, and draws it before the daemon answers; an accepted risk, listed in docs/security/held-board.md",
    proof: {
      file: 'packages/plugins/board/tests/unit/find-held.test.ts',
      title:
        'B3 the page, the counts and the task read are kept and no longer noStore, and no other Board read is kept',
    },
  },
  {
    table: 'route',
    key: 'GET /v1/board/cards/:cardId',
    reason:
      "the board's task text as the board draws it (titles, summaries, now / done / next, PR links and their state, lanes, who owns a task, an ask's text, the newest five history entries; notes included, which can quote what a ferret saw; never a pane, page or vault text); the app holds it sealed per machine (AES-GCM, non-extractable key), wipes it on unpair, 4403, a changed standing and a grant refusal, and draws it before the daemon answers; an accepted risk, listed in docs/security/held-board.md",
    proof: {
      file: 'packages/plugins/board/tests/unit/find-held.test.ts',
      title:
        'B3 the page, the counts and the task read are kept and no longer noStore, and no other Board read is kept',
    },
  },
  {
    table: 'route',
    key: 'GET /v1/board/find',
    reason:
      "the board's task text as the board draws it (titles, summaries, now / done / next, PR links and their state, lanes, who owns a task, an ask's text, the newest five history entries; notes included, which can quote what a ferret saw; never a pane, page or vault text); the app holds it sealed per machine (AES-GCM, non-extractable key), wipes it on unpair, 4403, a changed standing and a grant refusal, and draws it before the daemon answers; an accepted risk, listed in docs/security/held-board.md",
    proof: {
      file: 'packages/plugins/board/tests/unit/find-held.test.ts',
      title:
        'B3 the page, the counts and the task read are kept and no longer noStore, and no other Board read is kept',
    },
  },
  {
    table: 'route',
    key: 'GET /v1/board/counts',
    reason:
      "the board's task text as the board draws it (titles, summaries, now / done / next, PR links and their state, lanes, who owns a task, an ask's text, the newest five history entries; notes included, which can quote what a ferret saw; never a pane, page or vault text); the app holds it sealed per machine (AES-GCM, non-extractable key), wipes it on unpair, 4403, a changed standing and a grant refusal, and draws it before the daemon answers; an accepted risk, listed in docs/security/held-board.md",
    proof: {
      file: 'packages/plugins/board/tests/unit/find-held.test.ts',
      title:
        'B3 the page, the counts and the task read are kept and no longer noStore, and no other Board read is kept',
    },
  },
];

/** Whether `diff` is the removal of `noStore` that a `KEPT_ROUTES` entry names for this very route. */
export function isKeptRoute(diff: FieldDiff, now: DescriptorRow, kept: readonly KeptRoute[] = KEPT_ROUTES): boolean {
  return (
    diff.field === 'noStore' &&
    diff.before === 'true' &&
    diff.after === '∅' &&
    kept.some(entry => entry.table === now.table && entry.key === now.key)
  );
}

/** Findings for an entry whose proof test is missing or dead, or whose route is no longer `keep: true`. `keeps` is the table + key of every kept route. */
export function keptRouteFindings(
  root: string,
  keeps: ReadonlySet<string>,
  kept: readonly KeptRoute[] = KEPT_ROUTES,
): Finding[] {
  const check = 'descriptor-parity';
  const out: Finding[] = [];
  for (const entry of kept) {
    const where = `${entry.table} ${entry.key}`;
    const file = join(root, entry.proof.file);
    if (!(existsSync(file) && readFileSync(file, 'utf8').includes(`test('${entry.proof.title}'`)))
      out.push({
        check,
        where,
        message: `kept route names a proof that does not exist: ${entry.proof.file} "${entry.proof.title}"`,
      });
    if (!keeps.has(`${entry.table}\t${entry.key}`))
      out.push({
        check,
        where,
        message:
          'is no longer `keep: true`; remove it from KEPT_ROUTES (a route that is not held may not drop noStore)',
      });
  }
  return out;
}

/** Whether `diff` is an addition a `RESTORED_ACTS` entry names for this very route. */
export function isRestoredAct(
  diff: FieldDiff,
  now: DescriptorRow,
  acts: readonly RestoredAct[] = RESTORED_ACTS,
): boolean {
  return (
    diff.before === '∅' &&
    diff.after !== '∅' &&
    acts.some(act => act.table === now.table && act.key === now.key && act.field === diff.field)
  );
}

/** Findings for an entry whose proof test is missing or dead, or whose route no longer carries the addition. */
export function restoredActFindings(
  root: string,
  next: readonly DescriptorRow[],
  acts: readonly RestoredAct[] = RESTORED_ACTS,
): Finding[] {
  const check = 'descriptor-parity';
  const out: Finding[] = [];
  for (const act of acts) {
    const where = `${act.table} ${act.key}`;
    const file = join(root, act.proof.file);
    const proved = existsSync(file) && readFileSync(file, 'utf8').includes(`test('${act.proof.title}'`);
    if (!proved)
      out.push({
        check,
        where,
        message: `restored ${act.field} names a proof that does not exist: ${act.proof.file} "${act.proof.title}"`,
      });
    const row = next.find(r => r.table === act.table && r.key === act.key);
    const declared = row === undefined ? undefined : (row as unknown as Record<string, unknown>)[act.field];
    if (declared === undefined || declared === false)
      out.push({
        check,
        where,
        message: `restored ${act.field} is no longer declared on this route; remove it from RESTORED_ACTS`,
      });
  }
  return out;
}

export interface MovedPair {
  readonly was: DescriptorRow;
  readonly now: DescriptorRow;
}

/** One record of the changes file; `to` is the 5.0 key an explicit `moved` record names. */
export interface ChangeRecord {
  readonly change: string;
  readonly reason: string;
  readonly to?: string | undefined;
}

const CHANGE_KINDS: readonly string[] = ['removed', 'moved', 'added', 'changed', 'moved-changed'];

const methodOf = (key: string): string => /^([A-Z]+) /.exec(key)?.[1] ?? '';

/**
 * Each route recorded `removed` paired with its 5.0 counterpart: the one a `moved` record names (it wins over any
 * derivation), else the one recorded `added` that differs from it only by params and the words design §1.4 replaced.
 * A removed route with no such counterpart is not paired; `claimed` lists the 5.0 routes more than one removed route
 * maps onto, and `broken` maps a removed key (`table<TAB>key`) to why its explicit `moved` record names no valid route.
 */
export function movedPairs(
  today: readonly DescriptorRow[],
  next: readonly DescriptorRow[],
  changes: ReadonlyMap<string, ChangeRecord>,
): {
  readonly pairs: readonly MovedPair[];
  readonly claimed: ReadonlyMap<string, readonly string[]>;
  readonly broken: ReadonlyMap<string, string>;
} {
  const pairs: MovedPair[] = [];
  const claims = new Map<string, string[]>();
  const broken = new Map<string, string>();
  const claim = (was: DescriptorRow, now: DescriptorRow): void => {
    pairs.push({ was, now });
    // One old key declared twice today (a route two mounts both serve) is still one route to claim the new one.
    const held = claims.get(`${now.table}	${now.key}`) ?? [];
    if (!held.includes(was.key)) claims.set(`${now.table}	${now.key}`, [...held, was.key]);
  };
  // The 5.0 routes by table and shape, built once: a removed route looks its shape up instead of re-shaping every route.
  const byShape = new Map<string, DescriptorRow[]>();
  for (const r of next) {
    const at = `${r.table}\0${shape(r.key)}`;
    byShape.set(at, [...(byShape.get(at) ?? []), r]);
  }
  for (const was of today) {
    const record = changes.get(`${was.table}	${was.key}`);
    if (was.table === 'tool' || record?.change !== 'removed') continue;
    if (record.to !== undefined) {
      const target = next.find(r => r.table === was.table && r.key === record.to);
      const kind = changes.get(`${was.table}	${record.to}`)?.change ?? '';
      const why =
        target === undefined
          ? `5.0 declares no ${was.table} ${record.to}`
          : methodOf(target.key) !== methodOf(was.key)
            ? `${record.to} changes the method of ${was.key}`
            : ['added', 'moved-changed'].includes(kind)
              ? undefined
              : `${record.to} is not recorded added or moved-changed`;
      if (why === undefined && target !== undefined) claim(was, target);
      else broken.set(`${was.table}	${was.key}`, `moved record names ${record.to}, but ${why}`);
      continue;
    }
    const wanted = shape(was.key);
    const found = (byShape.get(`${was.table}\0${wanted}`) ?? []).filter(r =>
      ['added', 'moved-changed'].includes(changes.get(`${r.table}	${r.key}`)?.change ?? ''),
    );
    if (found.length !== 1) continue;
    claim(was, found[0] as DescriptorRow);
  }
  return { pairs, claimed: new Map([...claims].filter(([, keys]) => keys.length > 1)), broken };
}

/**
 * The moved routes `parity()` cannot compare (a move is a `removed` plus an `added`): a pair whose descriptor differs
 * with no `moved-changed` record on the 5.0 route, a record with nothing to record, and a 5.0 route two removed routes
 * collapse onto.
 */
export function movedFindings(
  today: readonly DescriptorRow[],
  next: readonly DescriptorRow[],
  changes: ReadonlyMap<string, ChangeRecord>,
): Finding[] {
  const check = 'descriptor-parity';
  const { pairs, claimed, broken } = movedPairs(today, next, changes);
  const out: Finding[] = [];
  for (const [key, message] of broken) out.push({ check, where: key.replace('	', ' '), message });
  for (const { was, now } of pairs) {
    const diffs = fieldDiffs(was, now);
    const recorded = changes.get(`${now.table}	${now.key}`)?.change === 'moved-changed';
    const where = `${was.table} ${was.key}`;
    if (diffs.length > 0 && !recorded)
      out.push({
        check,
        where,
        message: `moved to ${now.key} with no record of: ${diffs.map(d => `${d.field} ${d.before} → ${d.after}`).join('; ')}`,
      });
    if (diffs.length === 0 && recorded)
      out.push({
        check,
        where: `${now.table} ${now.key}`,
        message: 'recorded moved-changed but it equals its pair; record it as added',
      });
  }
  for (const [key, from] of claimed)
    out.push({
      check,
      where: key.replace('	', ' '),
      message: `claimed by ${from.length} removed routes: ${from.join(', ')}`,
    });
  return out;
}

/** The plugin id of a package folder (`packages/plugins/logins` → `logins`). */
const idOf = (pkg: string): string => pkg.slice(pkg.lastIndexOf('/') + 1);

/** Whether a route key's path is the plugin's own prefix: `/v1/<id>` or `/v1/<id>/…` (not `/v1/<id>word`). */
export const underOwnPrefix = (key: string, pkg: string): boolean => {
  const path = key.slice(key.indexOf(' ') + 1);
  const prefix = `/v1/${idOf(pkg)}`;
  return path === prefix || path.startsWith(`${prefix}/`);
};

/**
 * `changes` plus an `added` record for every new 5.0 route under its own plugin's prefix that has none and that today does
 * not have: those need no line. A route today has (a `changed` or `removed` one) is never touched, and a written record wins.
 */
export function withImplicitAdded(
  changes: ReadonlyMap<string, ChangeRecord>,
  today: readonly DescriptorRow[],
  packages: readonly { readonly pkg: string; readonly rows: readonly DescriptorRow[] }[],
): Map<string, ChangeRecord> {
  const out = new Map(changes);
  const had = new Set(today.map(row => `${row.table}\t${row.key}`));
  for (const { pkg, rows } of packages)
    for (const row of rows) {
      const key = `${row.table}\t${row.key}`;
      if (row.table === 'route' && !had.has(key) && !out.has(key) && underOwnPrefix(row.key, pkg))
        out.set(key, { change: 'added', reason: `implicit: under its own /v1/${idOf(pkg)}/ prefix` });
    }
  return out;
}

/** Which package declares each 5.0 row, by exact key and by `shape` (a route under its renamed words). */
export interface RouteOwners {
  readonly byKey: ReadonlyMap<string, string>;
  readonly byShape: ReadonlyMap<string, readonly string[]>;
}

export function ownersOf(
  packages: readonly { readonly pkg: string; readonly rows: readonly DescriptorRow[] }[],
): RouteOwners {
  const byKey = new Map<string, string>();
  const byShape = new Map<string, string[]>();
  for (const { pkg, rows } of packages)
    for (const row of rows) {
      byKey.set(`${row.table}\t${row.key}`, pkg);
      const at = `${row.table}\t${shape(row.key)}`;
      const owned = byShape.get(at) ?? [];
      if (!owned.includes(pkg)) byShape.set(at, [...owned, pkg]);
    }
  return { byKey, byShape };
}

/**
 * The records of `text` (the content of `file`) that are in the wrong file: one sentence each, saying where the record goes.
 * A record goes to the package that declares its 5.0 key (`moved`: the new key); a `removed` one to the package that declares
 * its route under the renamed words, else to the retired file; an `added`, `changed` or `moved-changed` one for a route no
 * package declares goes nowhere, which is the finding.
 */
export function misfiledRecords(file: string, text: string, owners: RouteOwners): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [table, key, kind, to] = line.split('\t');
    if (table === undefined || key === undefined || kind === undefined) continue; // readChanges names a malformed line
    const own = owners.byKey.get(`${table}\t${kind === 'moved' ? (to ?? '') : key}`);
    const renamed = kind === 'removed' ? (owners.byShape.get(`${table}\t${shape(key)}`) ?? []) : [];
    const homes =
      kind === 'removed'
        ? renamed.length > 0
          ? renamed.map(pkg => `${pkg}/${CHANGES_FILE}`)
          : [RETIRED_CHANGES]
        : own === undefined
          ? []
          : [`${own}/${CHANGES_FILE}`];
    if (homes.length === 0)
      out.push(
        `${file}: ${table} ${key} is recorded but no package declares it (a \`${kind}\` record needs its 5.0 route to exist)`,
      );
    else if (!homes.includes(file))
      out.push(
        `${file}: ${table} ${key} belongs in ${homes.join(' or ')}, ${
          homes[0] === RETIRED_CHANGES
            ? 'where no package declares a route for it'
            : kind === 'removed'
              ? 'the package that declares its renamed route'
              : 'the package that declares it'
        }`,
      );
  }
  return out;
}

/** Every changes file that exists, with its text: each package's own, then the retired one. */
export function changeFiles(root: string): { readonly file: string; readonly text: string }[] {
  return [...packageRoots(root).map(pkg => join(pkg, CHANGES_FILE)), RETIRED_CHANGES]
    .filter(file => existsSync(join(root, file)))
    .map(file => ({ file, text: readFileSync(join(root, file), 'utf8') }));
}

/** All the records, from every file together (a key recorded in two files is the same refusal as one recorded twice). */
export const readAllChanges = (root: string): Map<string, ChangeRecord> =>
  readChanges(
    changeFiles(root)
      .map(({ text }) => text)
      .join('\n'),
  );

export function readChanges(text: string): Map<string, ChangeRecord> {
  const out = new Map<string, ChangeRecord>();
  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const cells = line.split('\t');
    const [table, key, kind] = cells;
    // `moved` is a `removed` that names its 5.0 key: table<TAB>old<TAB>moved<TAB>new<TAB>reason.
    const explicit = kind === 'moved';
    const to = explicit ? cells[3] : undefined;
    const reason = explicit ? cells[4] : cells[3];
    if (
      table === undefined ||
      key === undefined ||
      kind === undefined ||
      reason === undefined ||
      reason.trim() === '' ||
      !CHANGE_KINDS.includes(kind) ||
      (explicit && (to === undefined || to.trim() === '' || table === 'tool'))
    )
      throw new Error(
        `descriptor-parity changes: "${line}" is not table<TAB>key<TAB>change<TAB>reason (or table<TAB>old<TAB>moved<TAB>new<TAB>reason)`,
      );
    if (out.has(`${table}\t${key}`))
      throw new Error(
        `descriptor-parity changes: ${table} ${key} is recorded twice (a later line would shadow the first)`,
      );
    out.set(`${table}\t${key}`, { change: explicit ? 'removed' : kind, reason, to });
  }
  return out;
}

export const check: Check = {
  name: 'descriptor-parity',
  summary: "every route, socket and tool matches today's descriptor or records why not",
  async run(ctx) {
    const fixture = join(ctx.root, TODAY_ROUTES);
    if (!existsSync(fixture))
      return [
        {
          check: 'descriptor-parity',
          where: TODAY_ROUTES,
          message: "today's table is missing; run scripts/gen/today/extract.ts",
        },
      ];
    const today = (JSON.parse(readFileSync(fixture, 'utf8')) as { rows: DescriptorRow[] }).rows;
    const model = await ctx.model();
    const packages = model.loaded.map(s => ({ pkg: s.pkg.rel, rows: rowsOf(s.manifest) }));
    const owners = ownersOf(packages);
    const texts = changeFiles(ctx.root);
    const misfiled = texts.flatMap(({ file, text }) =>
      misfiledRecords(file, text, owners).map(message => ({ check: 'descriptor-parity', where: file, message })),
    );
    const changes = withImplicitAdded(readAllChanges(ctx.root), today, packages);
    const next = model.loaded.flatMap(s => rowsOf(s.manifest));
    const keeps = new Set(
      model.loaded.flatMap(s =>
        (s.manifest.actions?.routes ?? []).filter(r => r.keep === true).map(r => `route\t${r.key}`),
      ),
    );
    const result = parity(today, next, changes);
    const findings = [
      ...misfiled,
      ...result.findings,
      ...movedFindings(today, next, changes),
      ...restoredActFindings(ctx.root, next),
      ...keptRouteFindings(ctx.root, keeps),
    ];
    if (result.unresolved > 0)
      console.error(`descriptor-parity: ${result.unresolved} unresolved field(s) in today's table were not compared`);
    if (process.argv.includes('--report')) {
      for (const finding of findings) console.log(`${finding.where}\t${finding.message}`);
      return [];
    }
    return findings;
  },
};

if (import.meta.main)
  await runMain(
    check,
    process.argv.slice(2).filter(arg => arg !== '--report'),
  );
