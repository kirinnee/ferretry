import type { AuthorizedOutcome, CredentialPlacement, OutboundHttpRequest } from '@ferretry/core-vault/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { QUOTA_NO_NUMBERS_NOTES } from '@ferretry/plugin-logins/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  IDLE_USAGE_READ_MS,
  QUOTAS_STATE,
  type ProviderQuotaReading,
  type ProviderQuotaSpend,
  type QuotaFile,
} from '../../../contract/index.ts';
import type { QuotaParse } from './parse.ts';
import { hasQuotaEndpoint, planProviderQuota, type ProviderQuotaLogin } from './plan.ts';

/** The fewest milliseconds between watcher-driven reads of one login's quota. */
const WATCH_INTERVAL_MS = 60_000;

const NOTES = {
  ...QUOTA_NO_NUMBERS_NOTES,
  rejected: 'The provider refused this login’s key, so its quota could not be read.',
  missing: 'A secret this login needs is not in the secret store, so its quota could not be read.',
  unanswered: 'The provider’s quota endpoint did not answer, so its quota could not be read.',
  unreadable: 'The provider answered its quota endpoint with something Ferretry cannot read.',
} as const;

/** What this daemon's own indexed sessions on one login cost since an instant. */
export interface TranscriptSpend {
  readonly usdMicros: number;
  readonly sessions: number;
  readonly unpriced: number;
}

export interface ProviderQuotaDeps {
  logins(): Promise<readonly ProviderQuotaLogin[]>;
  /** Logins' `authorizeFetch`: names a LOGIN and the variable that carries its key; the Vault places the key. */
  readonly authorizer: {
    send(
      loginId: string,
      variable: string,
      hosts: readonly string[],
      request: OutboundHttpRequest,
      placement?: CredentialPlacement,
    ): Promise<AuthorizedOutcome>;
  };
  readonly clock: { nowMs(): number };
  readonly spend?: (login: string, sinceMs: number) => TranscriptSpend | undefined;
  readonly saved?: {
    read(login: string): Promise<QuotaFile | undefined>;
    write(login: string, quota: QuotaFile): Promise<void>;
  };
}

interface Entry {
  readonly reading: ProviderQuotaReading;
  readonly attemptedAt: number;
  readonly failed: boolean;
  readonly failures: number;
  /** After a failure: the doubled wait before the next try. */
  readonly retryMs: number;
}

type Outcome =
  | { readonly quota: Extract<QuotaParse, { kind: 'quota' }>['quota'] }
  | { readonly note: string; readonly transient: boolean };

const outcomeOf = (
  outcome: AuthorizedOutcome,
  parse: (payload: unknown, nowMs: number) => QuotaParse,
  nowMs: number,
): Outcome => {
  switch (outcome.kind) {
    case 'completion': {
      const parsed = parse(outcome.payload, nowMs);
      if (parsed.kind === 'quota') return { quota: parsed.quota };
      return {
        note: parsed.kind === 'rejected' ? NOTES.rejected : NOTES.unreadable,
        transient: parsed.kind !== 'rejected',
      };
    }
    case 'secret_missing':
      return { note: NOTES.missing, transient: false };
    case 'status':
      return outcome.status === 401 || outcome.status === 403
        ? { note: NOTES.rejected, transient: false }
        : { note: NOTES.unanswered, transient: true };
    case 'oversized':
    case 'unreadable':
      return { note: NOTES.unreadable, transient: true };
    default:
      return { note: NOTES.unanswered, transient: true };
  }
};

/** Successful reads tolerate a second of timer jitter; a failure's deadline is exact. */
const dueAt = (entry: Entry | undefined, now: number, interval: number, jitter: boolean): boolean => {
  if (entry === undefined || entry.attemptedAt > now) return true;
  const wait = Math.max(interval, entry.retryMs) - (jitter && !entry.failed ? 1_000 : 0);
  return now - entry.attemptedAt >= wait;
};

const monthStartMs = (nowMs: number): number => {
  const now = new Date(nowMs);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
};

/**
 * Environment logins' quotas, shared by watchers (a screen being read: one read a minute per login) and the steady-read
 * job. A quota endpoint answers about the account; nothing here sends a prompt. The order: the provider's own
 * endpoint, then what this daemon's transcripts say it cost this month, then "unknown" with the reason, never a 0.
 */
export class ProviderQuotaService {
  readonly #cache = new Map<string, Entry>();
  readonly #restored = new Map<string, Promise<void>>();
  readonly #pending = new Map<string, Promise<void>>();
  /** The environment logins Logins last listed: a login that became a harness sign-in is no longer one. */
  #listed: ReadonlySet<string> = new Set();
  /** When a login that is not an environment login was last looked for. */
  readonly #absentAt = new Map<string, number>();

  constructor(private readonly deps: ProviderQuotaDeps) {}

  /** The last reading of one login, or `undefined` before anybody watched it. Never reads. */
  peek(id: string): ProviderQuotaReading | undefined {
    return this.#cache.get(id)?.reading;
  }

  /** {@link peek}, for a login that is an environment login now. */
  peekListed(id: string): ProviderQuotaReading | undefined {
    return this.#listed.has(id) ? this.peek(id) : undefined;
  }

  /** Somebody is looking: read every login whose last attempt is a minute old or more. Never rejects. */
  async watch(): Promise<void> {
    await this.#read(() => WATCH_INTERVAL_MS, false);
  }

  /** The steady-read job's logins at their cadences; when none is due Logins is not even asked. */
  async readDue(cadences: ReadonlyMap<string, number>): Promise<void> {
    const now = this.deps.clock.nowMs();
    const due = [...cadences].some(([id, everyMs]) => {
      const absentAt = this.#listed.has(id) ? undefined : this.#absentAt.get(id);
      return absentAt === undefined ? dueAt(this.#cache.get(id), now, everyMs, true) : now - absentAt >= everyMs;
    });
    if (!due) return;
    await this.#read(id => cadences.get(id), true);
    for (const id of cadences.keys()) if (!this.#listed.has(id)) this.#absentAt.set(id, now);
  }

  /** `everyMs` names each login's interval, or `undefined` to leave it alone. */
  async #read(everyMs: (id: string) => number | undefined, jitter: boolean): Promise<void> {
    const logins = await this.deps.logins().catch(() => undefined);
    if (logins === undefined) return;
    this.#listed = new Set(logins.map(login => login.id));
    await Promise.allSettled(
      logins.flatMap(login => {
        const interval = everyMs(login.id);
        return interval === undefined ? [] : [this.#shared(login, interval, jitter)];
      }),
    );
  }

  /** One read in flight per login: a second caller waits for the first's. */
  async #shared(login: ProviderQuotaLogin, interval: number, jitter: boolean): Promise<void> {
    const running = this.#pending.get(login.id);
    if (running !== undefined) return await running;
    const read = this.#refresh(login, interval, jitter).finally(() => this.#pending.delete(login.id));
    this.#pending.set(login.id, read);
    await read;
  }

  async #refresh(login: ProviderQuotaLogin, interval: number, jitter: boolean): Promise<void> {
    await this.#restore(login.id);
    const last = this.#cache.get(login.id);
    if (dueAt(last, this.deps.clock.nowMs(), interval, jitter)) await this.#fetch(login, last, interval);
  }

  /** Load the saved reading and read time once, without asking a provider. */
  #restore(id: string): Promise<void> {
    let restoring = this.#restored.get(id);
    if (restoring === undefined) {
      restoring = (this.deps.saved?.read(id) ?? Promise.resolve(undefined))
        .then(saved => {
          if (saved !== undefined) {
            const attemptedAt = Date.parse(saved.readAt);
            this.#cache.set(id, { reading: saved.reading, attemptedAt, failed: false, failures: 0, retryMs: 0 });
          }
        })
        .catch(() => undefined);
      this.#restored.set(id, restoring);
    }
    return restoring;
  }

  async #fetch(login: ProviderQuotaLogin, last: Entry | undefined, interval: number): Promise<void> {
    const attemptedAt = this.deps.clock.nowMs();
    const stamp = (via: ProviderQuotaReading['via'], fields: Partial<ProviderQuotaReading>): ProviderQuotaReading => ({
      source: login.source,
      via,
      windows: fields.windows ?? [],
      balance: fields.balance,
      spend: fields.spend,
      exhausted: fields.exhausted ?? false,
      unverified: (fields.unverified ?? false) || login.unverified,
      note: fields.note,
      at: instantFromEpochMs(this.deps.clock.nowMs()),
    });
    const settle = async (reading: ProviderQuotaReading, failed = false): Promise<void> => {
      const completedAt = this.deps.clock.nowMs();
      const failures = failed ? (last?.failures ?? 0) + 1 : 0;
      const retryMs = failed ? Math.min(IDLE_USAGE_READ_MS, interval * 2 ** failures) : 0;
      const readAt = failed ? completedAt : attemptedAt;
      this.#cache.set(login.id, { reading, attemptedAt: readAt, failed, failures, retryMs });
      await this.deps.saved?.write(login.id, { readAt: instantFromEpochMs(readAt), reading }).catch(() => undefined);
    };

    if (login.source === 'none') return await settle(stamp('unknown', { note: NOTES.local }));

    let failure: string | undefined;
    if (hasQuotaEndpoint(login.source)) {
      const plan = planProviderQuota(login);
      if ('reason' in plan) {
        failure = plan.reason;
      } else {
        const sent = await this.deps.authorizer
          .send(login.id, plan.variable, plan.hosts, plan.request, plan.placement)
          .catch((): AuthorizedOutcome => ({ kind: 'unreachable' }));
        const result = outcomeOf(sent, plan.parse, this.deps.clock.nowMs());
        if ('quota' in result) return await settle(stamp('endpoint', { ...result.quota, unverified: plan.unverified }));
        // A blip does not erase what the provider said a minute ago: its last endpoint reading stays, with its own `at`.
        if (result.transient && last?.reading.via === 'endpoint') return await settle(last.reading, true);
        failure = result.note;
      }
    }

    const spend = this.#spent(login, attemptedAt);
    const fields = failure === undefined ? {} : { note: failure };
    if (spend !== undefined) return await settle(stamp('transcript', { spend, ...fields }), failure !== undefined);
    return await settle(stamp('unknown', { note: failure ?? NOTES.nothingPriced }), failure !== undefined);
  }

  /** This month's equivalent cost from the transcripts, when at least one session was priced. */
  #spent(login: ProviderQuotaLogin, nowMs: number): ProviderQuotaSpend | undefined {
    const since = monthStartMs(nowMs);
    let counted: TranscriptSpend | undefined;
    try {
      counted = this.deps.spend?.(login.id, since);
    } catch {
      return undefined; // a spend source that fails counts as none
    }
    if (counted === undefined || counted.sessions === counted.unpriced) return undefined;
    return {
      amountUsd: counted.usdMicros / 1_000_000,
      since: instantFromEpochMs(since),
      sessions: counted.sessions,
      unpriced: counted.unpriced,
    };
  }
}

/** `quotas/<login>.json`; a damaged file is never written over. */
export class StateProviderQuotas {
  constructor(private readonly state: StatePort) {}

  async read(login: string): Promise<QuotaFile | undefined> {
    const stored = await this.state.read(QUOTAS_STATE, login);
    return stored.ok ? (stored.value ?? undefined) : undefined;
  }

  async write(login: string, quota: QuotaFile): Promise<void> {
    if ((await this.state.read(QUOTAS_STATE, login)).ok) await this.state.write(QUOTAS_STATE, quota, login);
  }
}
