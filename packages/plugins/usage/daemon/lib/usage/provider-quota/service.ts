/**
 * Environment logins' quotas, shared by watchers and Usage's steady-read job.
 *
 * ## When a read happens
 *
 * - **Watchers.** {@link ProviderQuotaService.watch} is called by a screen being read (the logins
 *   list, the usage feed a composer chip or Info › Usage polls) and by the Warden
 *   when they ask the usage feed. Watchers keep a one-minute floor. Usage's separate steady-read job
 *   calls {@link ProviderQuotaService.readLogin} for a due login, on a 15-second cadence with one second of timer tolerance. This reader
 *   owns no timer; both callers share its cache and pending request.
 * - **Failed attempts count too**, and concurrent callers share one read.
 * - **Never inference.** A quota, balance or key-info endpoint answers about the account; nothing here
 *   sends a prompt.
 *
 * ## In which order
 *
 * 1. The provider's own endpoint, through the outbound holder (the key is never held here).
 * 2. This daemon's transcripts × known pricing: what its own sessions on the login cost this month.
 * 3. "Usage unknown", with the reason. Never a 0 that nobody measured.
 *
 * Rate-limit headers on a ferret's own requests would sit between 1 and 2; the CLI talks to its
 * provider directly, so the daemon never sees them. That is a declared gap.
 */
import { instantFromEpochMs } from '@ferretry/std';
import type { AuthorizedOutcome, CredentialPlacement, OutboundHttpRequest } from '@ferretry/core-vault/contract';
import { QUOTA_KEY_REFUSED_NOTE, QUOTA_NO_NUMBERS_NOTES } from '@ferretry/plugin-logins/contract';
import type { ProviderQuotaReading, ProviderQuotaSpend, QuotaFile } from '../../../../contract/index.ts';
import type { ParsedProviderQuota, ProviderQuotaParse } from './parse.ts';
import { hasQuotaEndpoint, type ProviderQuotaLogin, planProviderQuota } from './plan.ts';
import { usageReadDue } from '../../jobs/read-due.ts';
import { BUSY_USAGE_READ_MS, IDLE_USAGE_READ_MS } from '../../../../contract/readings.ts';

/** The fewest milliseconds between watcher-driven reads of one login's quota. */
export const PROVIDER_QUOTA_MIN_INTERVAL_MS = 60_000;

/** What this daemon's own transcripts say one login's sessions cost. */
export interface TranscriptSpend {
  /** Equivalent cost of the priced sessions, in millionths of a US dollar. */
  readonly usdMicros: number;
  readonly sessions: number;
  /** Sessions with no price for their model. */
  readonly unpriced: number;
}

/** Equivalent cost from the analytics index, for the sessions that ran on these runtimes since then. */
export interface TranscriptSpendPort {
  spend(agents: readonly string[], sinceMs: number): Promise<TranscriptSpend | undefined>;
}

/**
 * Logins' `authorizeFetch`, seen as the one call this reader makes: it names a LOGIN and the variable that carries its
 * key, never a secret; Logins resolves the secret from that login's own record and the key is placed on the request
 * inside the Vault.
 */
export interface OutboundAuthorizerPort {
  send(
    loginId: string,
    variable: string,
    hostAllowlist: readonly string[],
    request: OutboundHttpRequest,
    placement?: CredentialPlacement,
  ): Promise<AuthorizedOutcome>;
}

export interface ProviderQuotaDeps {
  /** Every environment login on this machine, with its preset and the runtimes on it. */
  logins(): Promise<readonly ProviderQuotaLogin[]>;
  /** The outbound holder (docs/secrets.md): puts the named key on one request and returns the reply. */
  readonly authorizer: OutboundAuthorizerPort;
  readonly spend?: TranscriptSpendPort;
  readonly clock: { nowMs(): number };
  readonly saved?: {
    read(login: string): Promise<QuotaFile | undefined>;
    write(login: string, quota: QuotaFile): Promise<void>;
  };
}

interface CacheEntry {
  readonly reading: ProviderQuotaReading;
  readonly attemptedAt: number;
  readonly failed: boolean;
  readonly failures: number;
  readonly retryMs: number;
  /** It failed for want of a good key, and a key may have changed since: due before its wait ends. */
  readonly keyChanged?: boolean;
}

/** A changed key is asked about at once, but at most this often for one login, however many secrets change. */
export const PROVIDER_QUOTA_KEY_CHANGED_MS = 10_000;

/** The fixed sentence for each way an endpoint read can fail to produce a quota. */
export const PROVIDER_QUOTA_NOTES = {
  ...QUOTA_NO_NUMBERS_NOTES,
  rejected: QUOTA_KEY_REFUSED_NOTE,
  forbidden: 'The provider did not let this login read its usage.',
  changed: 'A key changed since the provider last refused one, so its quota is asked again at the next look.',
  missing: 'A secret this login needs is not in the secret store, so its quota could not be read.',
  unanswered: 'The provider’s quota endpoint did not answer, so its quota could not be read.',
  unreadable: 'The provider answered its quota endpoint with something Ferretry cannot read.',
} as const;

/** Whether a reading failed for want of a good key, which only a changed secret puts right. */
const wantsGoodKey = (note: string | undefined): boolean =>
  note === PROVIDER_QUOTA_NOTES.rejected ||
  note === PROVIDER_QUOTA_NOTES.forbidden ||
  note === PROVIDER_QUOTA_NOTES.missing ||
  note === PROVIDER_QUOTA_NOTES.changed;

/**
 * A refusal is about the key that was sent. Once a key may have changed it says nothing about the stored one, so it stops being
 * called a refusal until the provider says so again: a screen offers to replace a key on the strength of that note.
 */
const afterKeyChange = (reading: ProviderQuotaReading): ProviderQuotaReading =>
  reading.note === PROVIDER_QUOTA_NOTES.rejected ? { ...reading, note: PROVIDER_QUOTA_NOTES.changed } : reading;

/** The first instant of this UTC calendar month. */
export const monthStartMs = (nowMs: number): number => {
  const now = new Date(nowMs);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
};

/** What an endpoint outcome means for the reading: a quota, or why there is none. */
function outcomeOf(
  outcome: AuthorizedOutcome,
  parse: (payload: unknown, nowMs: number) => ProviderQuotaParse,
  nowMs: number,
): { readonly quota: ParsedProviderQuota } | { readonly note: string; readonly transient: boolean } {
  switch (outcome.kind) {
    case 'completion': {
      const parsed = parse(outcome.payload, nowMs);
      if (parsed.kind === 'quota') return { quota: parsed.quota };
      if (parsed.kind === 'rejected') return { note: PROVIDER_QUOTA_NOTES.rejected, transient: false };
      return { note: PROVIDER_QUOTA_NOTES.unreadable, transient: true };
    }
    case 'secret_missing':
      return { note: PROVIDER_QUOTA_NOTES.missing, transient: false };
    case 'status':
      if (outcome.status === 401) return { note: PROVIDER_QUOTA_NOTES.rejected, transient: false };
      // Says nothing about the key: it may be good but not allowed to read usage, or a wall in front of the provider answered.
      if (outcome.status === 403) return { note: PROVIDER_QUOTA_NOTES.forbidden, transient: false };
      return { note: PROVIDER_QUOTA_NOTES.unanswered, transient: true };
    case 'oversized':
    case 'unreadable':
      return { note: PROVIDER_QUOTA_NOTES.unreadable, transient: true };
    default:
      return { note: PROVIDER_QUOTA_NOTES.unanswered, transient: true };
  }
}

export class ProviderQuotaService {
  readonly #cache = new Map<string, CacheEntry>();
  readonly #restoring = new Map<string, Promise<void>>();
  readonly #pending = new Map<string, Promise<void>>();
  /** Raised by every change that may bring a new key: a read that began before one may have carried the old one. */
  #keyChanges = 0;
  /** The same, for changes that are about one login. */
  readonly #keyChangesOf = new Map<string, number>();
  /** When each login was last asked early because a key changed. */
  readonly #askedForKey = new Map<string, number>();
  /** Each login's feed name, as of the last watch. */
  #byAgent: ReadonlyMap<string, string> = new Map();

  constructor(private readonly deps: ProviderQuotaDeps) {}

  /** Load the saved read timestamp once, without asking a provider. */
  async lastAttempt(id: string): Promise<number | undefined> {
    if (this.deps.saved !== undefined && !this.#restoring.has(id)) {
      this.#restoring.set(
        id,
        this.deps.saved
          .read(id)
          .then(saved => {
            if (saved !== undefined)
              this.#cache.set(id, {
                // A key may have changed while nothing was watching.
                reading: afterKeyChange(saved.reading),
                attemptedAt: Date.parse(saved.readAt),
                failed: false,
                failures: 0,
                retryMs: 0,
                keyChanged: wantsGoodKey(saved.reading.note),
              });
          })
          .catch(() => undefined),
      );
    }
    await this.#restoring.get(id);
    return this.#cache.get(id)?.attemptedAt;
  }

  /** The last reading of one login, or `undefined` when nobody has watched it yet. Never reads. */
  peek(id: string): ProviderQuotaReading | undefined {
    return this.#cache.get(id)?.reading;
  }

  /** The last reading of the login a runtime executable is on. Never reads. */
  peekAgent(agent: string): ProviderQuotaReading | undefined {
    const id = this.#byAgent.get(agent);
    return id === undefined ? undefined : this.peek(id);
  }

  /**
   * Somebody is looking: read every environment login whose last attempt is a minute old or more.
   * Never rejects; a login that could not be read keeps its last reading or says why.
   */
  async watch(): Promise<void> {
    await this.#watch(undefined, PROVIDER_QUOTA_MIN_INTERVAL_MS);
  }

  /**
   * A secret or a login changed: a reading that failed for want of a good key is due at the next look, not after its wait. `only`: the change
   * is about that login alone, so no other login's maker is asked again with a key it has refused.
   */
  keysChanged(only?: string): void {
    if (only === undefined) this.#keyChanges += 1;
    else this.#keyChangesOf.set(only, (this.#keyChangesOf.get(only) ?? 0) + 1);
    for (const [id, entry] of this.#cache)
      if ((only === undefined || id === only) && wantsGoodKey(entry.reading.note))
        this.#cache.set(id, { ...entry, reading: afterKeyChange(entry.reading), keyChanged: true });
  }

  /** How many changes may have brought this login a new key. */
  #keyChangesFor(id: string): number {
    return this.#keyChanges + (this.#keyChangesOf.get(id) ?? 0);
  }

  /** Whether this login may be asked early for a changed key now; a yes is spent. */
  #mayAskForKey(id: string): boolean {
    const now = this.deps.clock.nowMs();
    const last = this.#askedForKey.get(id);
    if (last !== undefined && now - last < PROVIDER_QUOTA_KEY_CHANGED_MS) return false;
    this.#askedForKey.set(id, now);
    return true;
  }

  /** A login that was just added is read once, with nobody looking. Never rejects. */
  async readAdded(id: string): Promise<void> {
    await this.#readUnasked(login => login.id === id);
  }

  /** A secret changed: the logins whose last reading failed for want of a good key are asked now. Never rejects. */
  async readNewKeys(): Promise<void> {
    this.keysChanged();
    await this.#readUnasked(login => this.#cache.get(login.id)?.keyChanged === true);
  }

  /** A read nobody asked for. */
  async #readUnasked(wanted: (login: ProviderQuotaLogin) => boolean): Promise<void> {
    const logins = await this.deps.logins().catch(() => []);
    await Promise.allSettled(
      logins.filter(login => wanted(login)).map(login => this.#due(login, BUSY_USAGE_READ_MS, true)),
    );
  }

  /** One login due in Usage's steady-read job; the shared cache and in-flight read still apply. */
  async readLogin(id: string, everyMs = BUSY_USAGE_READ_MS): Promise<boolean> {
    const [login] = await this.#watch(id, everyMs, true);
    if (login === undefined) return false;
    // Not asked is not failed: a login that is switched on again is read at its usual times, with no wait for a failure.
    return login.disabled === true || this.#cache.get(id)?.failed === false;
  }

  /** Reads the logins that are due, and returns the ones it looked at. */
  async #watch(
    id: string | undefined,
    minimumIntervalMs: number,
    tolerateJitter = false,
  ): Promise<readonly ProviderQuotaLogin[]> {
    let logins: readonly ProviderQuotaLogin[];
    try {
      logins = await this.deps.logins();
    } catch {
      return [];
    }
    this.#byAgent = new Map(logins.flatMap(login => [[login.agent, login.id] as const]));
    const looked = logins.filter(login => id === undefined || login.id === id);
    await Promise.allSettled(looked.map(async login => await this.#due(login, minimumIntervalMs, tolerateJitter)));
    return looked;
  }

  /**
   * One shared read per login, using the caller's cadence and allowed timer jitter. Every read passes here, so here stands the one rule for a
   * login that is switched off: its provider is not asked, whoever looks; the last number stays. A cost counted on this computer asks nobody and goes on.
   */
  async #due(login: ProviderQuotaLogin, minimumIntervalMs: number, tolerateJitter: boolean): Promise<void> {
    if (login.disabled === true && hasQuotaEndpoint(login.source)) return;
    const pending = this.#pending.get(login.id);
    if (pending !== undefined) return await pending;
    const read = this.#refresh(login, minimumIntervalMs, tolerateJitter).finally(() => this.#pending.delete(login.id));
    this.#pending.set(login.id, read);
    await read;
  }

  async #refresh(login: ProviderQuotaLogin, minimumIntervalMs: number, tolerateJitter: boolean): Promise<void> {
    await this.lastAttempt(login.id);
    const last = this.#cache.get(login.id);
    const now = this.deps.clock.nowMs();
    const floor = Math.max(minimumIntervalMs, last?.retryMs ?? 0);
    if (usageReadDue(last?.attemptedAt, now, floor, tolerateJitter && !last?.failed))
      return await this.#read(login, last, minimumIntervalMs);
    if (last?.keyChanged === true && this.#mayAskForKey(login.id))
      await this.#read(login, { ...last, failures: 0 }, minimumIntervalMs);
  }

  async #read(
    login: ProviderQuotaLogin,
    last: CacheEntry | undefined,
    minimumIntervalMs: number,
    askedAgain = false,
  ): Promise<void> {
    const attemptedAt = this.deps.clock.nowMs();
    const keyChanges = this.#keyChangesFor(login.id);
    const source = login.source;
    const unverifiedPreset = login.unverified;
    const stamp = (
      via: ProviderQuotaReading['via'],
      fields: Partial<
        Pick<ProviderQuotaReading, 'windows' | 'balance' | 'spend' | 'exhausted' | 'note' | 'unverified'>
      >,
    ): ProviderQuotaReading => ({
      source,
      via,
      windows: fields.windows ?? [],
      ...(fields.balance === undefined ? {} : { balance: fields.balance }),
      ...(fields.spend === undefined ? {} : { spend: fields.spend }),
      exhausted: fields.exhausted ?? false,
      // "Read from a source it does not document" is said only of a quota that WAS read from an endpoint: a cost counted from the
      // transcripts, or nothing read at all, has no such source.
      unverified: (fields.unverified ?? false) || (unverifiedPreset && via === 'endpoint'),
      ...(fields.note === undefined ? {} : { note: fields.note }),
      at: instantFromEpochMs(this.deps.clock.nowMs()),
    });
    const settle = async (read: ProviderQuotaReading, failed = false): Promise<void> => {
      const completedAt = this.deps.clock.nowMs();
      const failures = failed ? (last?.failures ?? 0) + 1 : 0;
      const retryMs = failed ? Math.min(IDLE_USAGE_READ_MS, minimumIntervalMs * 2 ** failures) : 0;
      const readAt = failed ? completedAt : attemptedAt;
      const keyChanged = wantsGoodKey(read.note) && keyChanges !== this.#keyChangesFor(login.id);
      const reading = keyChanged ? afterKeyChange(read) : read;
      this.#cache.set(login.id, { reading, attemptedAt: readAt, failed, failures, retryMs, keyChanged });
      await this.deps.saved?.write(login.id, { readAt: instantFromEpochMs(readAt), reading }).catch(() => undefined);
    };

    if (source === 'none') return settle(stamp('unknown', { note: PROVIDER_QUOTA_NOTES.local }));

    let failure: string | undefined;
    if (hasQuotaEndpoint(source)) {
      const plan = planProviderQuota(login);
      if ('reason' in plan) {
        failure = plan.reason;
      } else {
        const outcome = await this.deps.authorizer
          .send(login.id, plan.variable, plan.hosts, plan.request, plan.placement)
          .catch((): AuthorizedOutcome => ({ kind: 'unreachable' }));
        const result = outcomeOf(outcome, plan.parse, this.deps.clock.nowMs());
        if ('quota' in result) {
          return settle(stamp('endpoint', { ...result.quota, unverified: plan.unverified }));
        }
        // A blip does not erase what the provider said a minute ago: the last endpoint reading stays,
        // with its own `at`, until the provider answers again or refuses the key.
        if (result.transient && last?.reading.via === 'endpoint') return settle(last.reading, true);
        failure = result.note;
      }
    }

    const spend = await this.#spend(login, attemptedAt);
    // A key changed while this was asked: the refusal may be about the old one, so ask once more, and only once.
    if (
      !askedAgain &&
      wantsGoodKey(failure) &&
      keyChanges !== this.#keyChangesFor(login.id) &&
      this.#mayAskForKey(login.id)
    )
      return await this.#read(
        login,
        last === undefined ? undefined : { ...last, failures: 0 },
        minimumIntervalMs,
        true,
      );
    if (spend !== undefined) {
      return settle(
        stamp('transcript', { spend, ...(failure === undefined ? {} : { note: failure }) }),
        failure !== undefined,
      );
    }
    return settle(stamp('unknown', { note: failure ?? PROVIDER_QUOTA_NOTES.nothingPriced }), failure !== undefined);
  }

  /** This month's equivalent cost from the transcripts, when at least one session was priced. */
  async #spend(login: ProviderQuotaLogin, nowMs: number): Promise<ProviderQuotaSpend | undefined> {
    if (this.deps.spend === undefined) return undefined;
    const since = monthStartMs(nowMs);
    const counted = await this.deps.spend.spend([login.id], since).catch(() => undefined);
    if (counted === undefined || counted.sessions === counted.unpriced) return undefined;
    return {
      amountUsd: counted.usdMicros / 1_000_000,
      since: instantFromEpochMs(since),
      sessions: counted.sessions,
      unpriced: counted.unpriced,
    };
  }
}
