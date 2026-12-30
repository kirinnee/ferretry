import {
  type FerretPaneLimit,
  isRecordedHarness,
  type RecordedFamily,
  recordedFamilyOfKey,
} from '@ferretry/core-ferrets/contract';
import { RuntimeIdSchema, type RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { LoginFactsApi, UsageHeadroomApi, UsageSteadyReading } from '../../contract/others.ts';
import type { FleetCredentialView, PackFleetFacts } from '../lib/foreign-pack.ts';
import { busyLogins } from '../lib/steady-busy.ts';
import { FactsUnavailableError } from '../lib/facts-unavailable.ts';
import type { PaneLimit } from '../lib/foreign-pane-limit.ts';

/**
 * The fleet facts `fy recommend` judges a login from — the runtimes, the logins' sign-in and quota, the machine's tools and
 * the limits live panes prove — read for the auto-move (`auto-move-service.ts`), the way Packs' own `FleetFacts` reads them
 * (Packs owns `recommend`; the Move is its second reader and the two cannot drift apart unnoticed).
 *
 * Usage and the live ferrets are optional (§2.3) and only ever ADD a pane limit. Runtimes and Logins are not: either one
 * missing or failing THROWS, because no login is chosen blind (`WardenAutoMovePorts.facts`) — answering NO credentials
 * would read every login as signed out and blame each one for a fault that is Logins'.
 */
export class WardenFleetFacts {
  constructor(
    private readonly runtimes: () => Pick<RuntimesApi, 'catalog' | 'tools' | 'resolve'> | undefined,
    private readonly logins: () => LoginFactsApi | undefined,
    private readonly usage: () => UsageHeadroomApi | undefined,
    private readonly ferretLimits: () => Promise<readonly FerretPaneLimit[]>,
    private readonly now: () => string,
    /** How old a usage reading may be and still be a number (`staleAfterMs` in `warden.yaml`); unread or failing: the default. */
    private readonly staleAfterMs: () => Promise<number | undefined> = async () => undefined,
    /** The runtimes of the ferrets working now: their logins are the BUSY ones Usage reads every 15 s. */
    private readonly busyRuntimes: () => Promise<readonly string[]> = async () => [],
    /**
     * When each live ferret's state last changed (its `stateAt`, an ISO instant), by ferret id: the instant a limited ferret's
     * turn ended on its limit. The same source Packs reads (the Ferrets list). A ferret not in it has no known start, so its
     * limit HOLDS.
     */
    private readonly ferretStates: () => Promise<ReadonlyMap<string, string>> = async () => new Map(),
  ) {}

  async facts(): Promise<PackFleetFacts> {
    const runtimes = this.runtimes();
    if (runtimes === undefined)
      throw new FactsUnavailableError('the runtimes are not available, so no login can be chosen');
    const logins = this.logins();
    if (logins === undefined)
      throw new FactsUnavailableError('the logins are not available, so no login can be chosen');
    const usage = this.usage();
    const [catalog, tools, listed, moves, panes, ferrets, states] = await Promise.all([
      runtimes.catalog(),
      runtimes.tools(),
      readLogins(logins),
      readMoves(logins),
      usage?.paneLimits === undefined ? [] : settle(async () => (await usage.paneLimits?.()) ?? [], []),
      settle(async () => await this.ferretLimits(), []),
      settle(async () => await this.ferretStates(), new Map<string, string>()),
    ]);
    // A busy set that cannot be read is NOT an empty one: that would demote every working login to idle, so Usage is not
    // asked at all and the rows stay exactly as Logins gave them.
    const busyNames = await settle<ReadonlySet<string> | undefined>(
      async () => new Set(await this.busyRuntimes()),
      undefined,
    );
    const now = this.now();
    const read = listed.map(row => withMoves(row, moves, Date.parse(now)));
    // The zone a device really reported (memory only: no read to fail or hang); none: the budget's own zone is used.
    const reportedZone = usage?.reportedTimeZone?.();
    const credentials =
      busyNames === undefined ? read : await withSteadyReadings(read, usage, busyLogins(catalog, busyNames), now);
    // A limit is the LOGIN's, whichever runtime's ferret hit it; a ferret that names no login is known by its runtime.
    const paneLimits = new Map<string, PaneLimit>();
    const loginOf = (limit: { readonly login?: string | undefined; readonly runtime?: string | undefined }) =>
      limit.login ??
      (limit.runtime === undefined ? undefined : catalog.find(r => r.name === limit.runtime)?.credential.id);
    for (const limit of ferrets) {
      const login = loginOf(limit);
      if (login === undefined) continue;
      const kept = paneLimits.get(login);
      const startedAt = Date.parse(states.get(limit.ferret) ?? '');
      const found: PaneLimit = {
        notice: limit.notice,
        spend: limit.spend,
        ...(limit.retryAt === undefined ? {} : { retryAt: limit.retryAt }),
        ...(Number.isFinite(startedAt) ? { since: startedAt } : {}),
      };
      if (kept === undefined) paneLimits.set(login, found);
      else if (kept.retryAt === undefined && found.retryAt === undefined) {
        // Two live ferrets, two limits with no time on one login: one limit, as new as the newer start, a spend limit if
        // either is, held for good when either start is unknown.
        const newest =
          kept.since === undefined || found.since === undefined ? undefined : Math.max(kept.since, found.since);
        paneLimits.set(login, {
          notice: kept.notice,
          spend: kept.spend || found.spend,
          ...(newest === undefined ? {} : { since: newest }),
        });
      }
    }
    // Usage's feed knows no start (so its row HOLDS) and never replaces or merges into what the live ferrets said.
    for (const limit of panes) {
      const login = loginOf(limit);
      if (login !== undefined && !paneLimits.has(login))
        paneLimits.set(login, {
          notice: limit.notice,
          spend: limit.spend,
          ...(limit.retryAt === undefined ? {} : { retryAt: limit.retryAt }),
        });
    }
    const staleAfterMs = await settle(async () => await this.staleAfterMs(), undefined);
    // The start's own resolution, per agent runtime: a runtime a start would refuse is not ready.
    const refusals = await Promise.all(
      catalog.map(async runtime => {
        const id = RuntimeIdSchema.safeParse(runtime.name);
        if (!id.success) return [[runtime.wrapper, `${runtime.name} is not a runtime name`] as const];
        const resolved = await runtimes.resolve(id.data);
        return resolved.ok || (resolved.refusal !== 'unknown' && resolved.refusal !== 'no_profile')
          ? []
          : [[runtime.wrapper, resolved.sentence] as const];
      }),
    );
    // TWO WORDS FOR ONE PROGRAM: a ferret's own record says the FAMILY (`claude`), the login list the plugin KEY (`claude-code`). The move compares
    // the ferret's word with each login's (`auto-move.ts`) and a login's with its tool's, so both lists speak the family, here, together.
    const runtimeRows = catalog.map(runtime => ({ ...runtime, harness: familyWord(runtime.harness) }));
    const toolRows = tools.map(tool => ({ ...tool, harness: familyWord(tool.harness) }));
    const result: PackFleetFacts = {
      runtimes: runtimeRows,
      credentials,
      tools: toolRows,
      unlaunchable: Object.fromEntries(refusals.flat()),
      paneLimits,
      now,
      ...(moves === 'as-listed' || moves.from === undefined ? {} : { movesFrom: moves.from }),
      ...(staleAfterMs === undefined ? {} : { staleAfterMs }),
      reportedZone,
    };
    return result;
  }
}

/**
 * The family a harness word stands for: a plugin KEY (`claude-code`) is its family (`claude`), a family word is itself. A word the
 * family table has no row for (a third harness) stays as it is: it can never equal a family word, so no move is judged for it and it
 * is never read as Claude. The one cast here is on that one branch, which cannot be typed.
 */
const familyWord = (word: string): RecordedFamily =>
  recordedFamilyOfKey(word) ?? (isRecordedHarness(word) ? word : (word as RecordedFamily));

/** What a provider answers, or `fallback` when it cannot answer. */
async function settle<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch {
    return fallback;
  }
}

/** The logins as Logins lists them; a Logins that cannot answer is said, never read as "no login is signed in". */
async function readLogins(logins: LoginFactsApi): Promise<readonly FleetCredentialView[]> {
  try {
    return (await logins.list()).logins.map(row => withLoginFacts(row as FleetCredentialView));
  } catch {
    throw new FactsUnavailableError('the logins could not be read, so no login can be chosen');
  }
}

type MoveAnswers = Awaited<ReturnType<NonNullable<LoginFactsApi['autoMoveAnswers']>>>;

/** What was said about each login's automatic moves. A read that fails says nothing of any login, and nothing said is not allowed. */
async function readMoves(logins: LoginFactsApi): Promise<MoveAnswers | 'as-listed'> {
  if (logins.autoMoveAnswers === undefined) return 'as-listed';
  try {
    return await logins.autoMoveAnswers();
  } catch {
    return { logins: {}, addresses: {} };
  }
}

/** The row with what holds NOW: a login nobody answered for is allowed only from the hour after the notice on (`docs/auto-moves.md`). */
function withMoves(row: FleetCredentialView, moves: MoveAnswers | 'as-listed', nowMs: number): FleetCredentialView {
  if (moves === 'as-listed' || row.allowAutoMove !== true) return row;
  const said = Object.hasOwn(moves.logins, row.id) ? moves.logins[row.id] : undefined;
  const address = Object.hasOwn(moves.addresses ?? {}, row.id) ? moves.addresses[row.id] : undefined;
  // The list names the address of a signed-in login alone; one that stands among the variables is in the file only.
  const known = {
    ...row,
    goesTo: address === undefined ? { unknown: true as const } : address === '' ? {} : { address },
  };
  if (said === 'yes') return { ...known, moveSaid: true };
  if (said === 'unset' && moves.from !== undefined && nowMs >= moves.from) return known;
  const { allowAutoMove: _notNow, ...rest } = known;
  return said === 'unset' ? { ...rest, movesLater: true } : rest;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A login row with the facts the self-renewing logins add read at the boundary: `provider`, `ended`,
 * `signInCounter`, `expectedEndAt`, `allowAutoMove`. Each is kept only when it is well formed; anything else is ABSENT, and absent
 * fails closed (no `ended`: alive). A row is never rejected for them.
 */
function withLoginFacts(row: FleetCredentialView): FleetCredentialView {
  const raw = row as unknown as Readonly<Record<string, unknown>>;
  const {
    provider: _provider,
    ended: _ended,
    signInCounter: _counter,
    expectedEndAt: _end,
    allowAutoMove: _allowed,
    ...rest
  } = row;
  const ended = raw.ended;
  return {
    ...rest,
    ...(raw.provider === 'anthropic' || raw.provider === 'openai' ? { provider: raw.provider } : {}),
    ...(isRecord(ended) &&
    typeof ended.signIn === 'number' &&
    Number.isInteger(ended.signIn) &&
    ended.signIn >= 0 &&
    typeof ended.reason === 'string' &&
    typeof ended.since === 'string'
      ? { ended: { signIn: ended.signIn, reason: ended.reason, since: ended.since } }
      : {}),
    ...(typeof raw.signInCounter === 'number' && Number.isInteger(raw.signInCounter) && raw.signInCounter >= 0
      ? { signInCounter: raw.signInCounter }
      : {}),
    ...(typeof raw.expectedEndAt === 'string' ? { expectedEndAt: raw.expectedEndAt } : {}),
    // Only an explicit `true` is a mark: anything else (absent, `false`, a string) is unmarked.
    ...(raw.allowAutoMove === true ? { allowAutoMove: true as const } : {}),
  };
}

type CredentialUsage = FleetCredentialView['usage'];
type UsageWindow = CredentialUsage['fiveHour'];

/**
 * Usage's steady reads laid over the logins' own rows. A row replaces a login's usage only when it is a provider reading
 * Usage stamps `freshAt` (an endpoint measured it just now) AND that stamp is newer than the evidence Logins already
 * carries (an older or equal one is never laid over it); it then carries the stamp as its age. A cached native reading, a
 * missing or failing Usage, a malformed row or an unparseable stamp leaves the row exactly as Logins gave it, so a number is
 * never made fresher than it was measured and an unknown stays unknown. A newer row that leaves out a window Logins had
 * exhausted, with its reset still ahead, never drops it: a partial answer is not a reset.
 */
async function withSteadyReadings(
  credentials: readonly FleetCredentialView[],
  usage: UsageHeadroomApi | undefined,
  busy: readonly string[],
  now: string,
): Promise<readonly FleetCredentialView[]> {
  const readings = usage?.readings;
  if (usage === undefined || readings === undefined || credentials.length === 0) return credentials;
  const logins = credentials.map(credential => credential.id);
  const rows = await settle<readonly UsageSteadyReading[]>(
    async () => await readings.call(usage, { logins, busy: busy.filter(id => logins.includes(id)) }),
    [],
  );
  const fresh = new Map<string, { readonly reading: CredentialUsage; readonly freshAt: string }>();
  for (const row of rows) {
    if (row.source !== 'provider' || row.freshAt === undefined || Number.isNaN(Date.parse(row.freshAt))) continue;
    if (!isRecord(row.reading) || !isRecord(row.reading.fiveHour) || !isRecord(row.reading.weekly)) continue;
    fresh.set(row.login, { reading: row.reading as unknown as CredentialUsage, freshAt: row.freshAt });
  }
  return credentials.map(credential => {
    const found = fresh.get(credential.id);
    if (found === undefined) return credential;
    const measured = Date.parse(credential.usage.at ?? credential.usage.provider?.at ?? '');
    // An unparseable (or missing) stamp on the row is no evidence of its age: a valid newer stamp may replace it.
    if (!Number.isNaN(measured) && Date.parse(found.freshAt) <= measured) return credential;
    return {
      ...credential,
      usage: {
        ...found.reading,
        fiveHour: keptWindow(credential.usage.fiveHour, found.reading.fiveHour, now),
        weekly: keptWindow(credential.usage.weekly, found.reading.weekly, now),
        at: found.freshAt,
      },
    };
  });
}

/** The newer row's window, unless it says nothing of it and Logins had it exhausted until a reset that has not come. */
function keptWindow(before: UsageWindow, after: UsageWindow, now: string): UsageWindow {
  if (after.usedPercent !== undefined || after.resetsAt !== undefined) return after;
  const left = (before as Readonly<Record<string, unknown>>).leftPercent;
  const exhausted = (before.usedPercent ?? 0) >= 100 || (typeof left === 'number' && left <= 0);
  const ahead = before.resetsAt !== undefined && Date.parse(before.resetsAt) > Date.parse(now);
  return exhausted && ahead ? before : after;
}
