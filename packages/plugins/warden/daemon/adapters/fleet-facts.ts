import type { FerretPaneLimit } from '@ferretry/core-ferrets/contract';
import { RuntimeIdSchema, type RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { LoginFactsApi, UsageHeadroomApi, UsageSteadyReading } from '../../contract/others.ts';
import type { FleetCredentialView, PackFleetFacts } from '../lib/foreign-pack.ts';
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
  ) {}

  async facts(): Promise<PackFleetFacts> {
    const runtimes = this.runtimes();
    if (runtimes === undefined)
      throw new FactsUnavailableError('the runtimes are not available, so no login can be chosen');
    const logins = this.logins();
    if (logins === undefined)
      throw new FactsUnavailableError('the logins are not available, so no login can be chosen');
    const usage = this.usage();
    const [catalog, tools, read, panes, ferrets] = await Promise.all([
      runtimes.catalog(),
      runtimes.tools(),
      readLogins(logins),
      usage?.paneLimits === undefined ? [] : settle(async () => (await usage.paneLimits?.()) ?? [], []),
      settle(async () => await this.ferretLimits(), []),
    ]);
    const busyNames = new Set(await settle(async () => await this.busyRuntimes(), []));
    const credentials = await withSteadyReadings(
      read,
      usage,
      catalog.filter(runtime => busyNames.has(runtime.name)).map(runtime => runtime.credential.id),
    );
    // A limit is the LOGIN's, whichever runtime's ferret hit it; a ferret that names no login is known by its runtime.
    const paneLimits = new Map<string, PaneLimit>();
    const add = (login: string, limit: PaneLimit): void => {
      if (!paneLimits.has(login)) paneLimits.set(login, limit);
    };
    for (const limit of [...ferrets, ...panes]) {
      const found: PaneLimit = {
        notice: limit.notice,
        spend: limit.spend,
        ...(limit.retryAt === undefined ? {} : { retryAt: limit.retryAt }),
      };
      const login =
        limit.login ??
        (limit.runtime === undefined ? undefined : catalog.find(r => r.name === limit.runtime)?.credential.id);
      if (login !== undefined) add(login, found);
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
    return {
      runtimes: catalog,
      credentials,
      tools,
      unlaunchable: Object.fromEntries(refusals.flat()),
      paneLimits,
      now: this.now(),
      ...(staleAfterMs === undefined ? {} : { staleAfterMs }),
    } as PackFleetFacts;
  }
}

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

/**
 * Usage's steady reads laid over the logins' own rows. Only a row Usage stamps `freshAt` (a provider endpoint measured it
 * just now) replaces a login's usage, and it carries that stamp as its age; a cached native reading, a missing or failing
 * Usage, a malformed row or an unparseable stamp leaves the row exactly as Logins gave it, so a number is never made
 * fresher than it was measured and an unknown stays unknown.
 */
async function withSteadyReadings(
  credentials: readonly FleetCredentialView[],
  usage: UsageHeadroomApi | undefined,
  busy: readonly string[],
): Promise<readonly FleetCredentialView[]> {
  const readings = usage?.readings;
  if (usage === undefined || readings === undefined || credentials.length === 0) return credentials;
  const logins = credentials.map(credential => credential.id);
  const rows = await settle<readonly UsageSteadyReading[]>(
    async () => await readings.call(usage, { logins, busy: busy.filter(id => logins.includes(id)) }),
    [],
  );
  const fresh = new Map<string, FleetCredentialView['usage']>();
  for (const row of rows) {
    if (row.source !== 'provider' || row.freshAt === undefined || Number.isNaN(Date.parse(row.freshAt))) continue;
    if (!isRecord(row.reading) || !isRecord(row.reading.fiveHour) || !isRecord(row.reading.weekly)) continue;
    fresh.set(row.login, { ...(row.reading as unknown as FleetCredentialView['usage']), at: row.freshAt });
  }
  return credentials.map(credential => {
    const usageNow = fresh.get(credential.id);
    return usageNow === undefined ? credential : { ...credential, usage: usageNow };
  });
}
