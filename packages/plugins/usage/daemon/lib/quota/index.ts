import type { AuthorizedOutcome, CredentialPlacement, OutboundHttpRequest } from '@ferretry/core-vault/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { LoginsApi, LoginView } from '@ferretry/plugin-logins/contract';
import { milliseconds } from '@ferretry/std';
import {
  type AnalyticsRawSession,
  BUSY_USAGE_READ_MS,
  IDLE_USAGE_READ_MS,
  type LoginId,
  type ProviderQuotaReading,
  QUOTAS_STATE,
  type UsageLoginReading,
  type UsageReadingsRequest,
  UsageReadingsRequestSchema,
} from '../../../contract/index.ts';
import { loginUsageOf } from './overlay.ts';
import { providerQuotaLogins } from './plan.ts';
import { ProviderQuotaService, StateProviderQuotas, type TranscriptSpend } from './service.ts';

/** How long the index rows are held: a watch reads every login at once, and each asks for its own spend. */
const SPEND_HOLD_MS = 5_000;

export interface Quota {
  /** The last reading of a login; never reads. */
  peek(login: string): ProviderQuotaReading | undefined;
  /** `peek`, for a login that is an environment login now: what the feed lays over its row. */
  overlay(login: string): ProviderQuotaReading | undefined;
  /** `peek`, else what the file on disk last held. */
  quota(login: string): Promise<ProviderQuotaReading | undefined>;
  /** Somebody is looking: read the logins whose last read is a minute old. */
  watch(): Promise<void>;
  readings(request: UsageReadingsRequest): Promise<readonly UsageLoginReading[]>;
}

/** Equivalent cost the indexed sessions on one login have, since an instant; `undefined` is "nothing counted", not "free". */
function spendOf(rows: readonly AnalyticsRawSession[], login: string, sinceMs: number): TranscriptSpend | undefined {
  let usdMicros = 0;
  let sessions = 0;
  let unpriced = 0;
  for (const row of rows) {
    if (row.agent !== login || !(Date.parse(row.createdAt ?? '') >= sinceMs)) continue;
    sessions += 1;
    if (row.equivalentApiCostUsdMicros === null) unpriced += 1;
    else usdMicros += row.equivalentApiCostUsdMicros;
  }
  return sessions === 0 ? undefined : { usdMicros, sessions, unpriced };
}

export function buildQuota(deps: {
  readonly kernel: KernelPorts;
  readonly logins: LoginsApi;
  readonly spentRows: () => readonly AnalyticsRawSession[];
  /** Logins' `authorizeFetch`: Usage names a login and a variable, never a secret. */
  readonly authorize: (
    loginId: string,
    variable: string,
    hosts: readonly string[],
    request: OutboundHttpRequest,
    placement?: CredentialPlacement,
  ) => Promise<AuthorizedOutcome>;
}): Quota {
  const { kernel, logins } = deps;
  const nowMs = (): number => kernel.clock.nowMs();
  let held: { readonly rows: readonly AnalyticsRawSession[]; readonly at: number } | undefined;
  const heldRows = (): readonly AnalyticsRawSession[] => {
    const now = nowMs();
    if (held === undefined || now < held.at || now - held.at >= SPEND_HOLD_MS)
      held = { rows: deps.spentRows(), at: now };
    return held.rows;
  };
  const service = new ProviderQuotaService({
    logins: async () => providerQuotaLogins(await logins.list(), await logins.presets()),
    authorizer: { send: deps.authorize },
    spend: (login, sinceMs) => spendOf(heldRows(), login, sinceMs),
    saved: new StateProviderQuotas(kernel.state),
    clock: { nowMs },
  });

  let cadences: ReadonlyMap<LoginId, number> = new Map();
  const readDue = (): void => {
    void service.readDue(cadences);
  };
  kernel.jobs.add({
    id: 'usage-steady-reads',
    schedule: { every: milliseconds(BUSY_USAGE_READ_MS) },
    run: async () => readDue(),
  });

  const peek = (login: string) => service.peek(login);
  const natives = new Map<LoginId, LoginView | undefined>();
  return {
    peek,
    overlay: login => service.peekListed(login),
    watch: async () => await service.watch(),
    quota: async login => {
      const live = peek(login);
      if (live !== undefined) return live;
      const stored = await kernel.state.read(QUOTAS_STATE, login);
      return stored.ok ? stored.value?.reading : undefined;
    },
    async readings(request) {
      const { logins: wanted, busy } = UsageReadingsRequestSchema.parse(request);
      cadences = new Map(wanted.map(login => [login, busy.includes(login) ? BUSY_USAGE_READ_MS : IDLE_USAGE_READ_MS]));
      readDue();
      return await Promise.all([...cadences.keys()].map(async login => await readingOf(login)));
    },
  };

  /** An environment login's reading is the provider's (fresh only when its endpoint answered); any other is Logins' cached one. */
  async function readingOf(login: LoginId): Promise<UsageLoginReading> {
    // A login that cannot be asked about now is answered as it was last known.
    await logins.get(login).then(
      found => natives.set(login, found),
      () => undefined,
    );
    const native = natives.get(login);
    const reading = peek(login);
    if (native?.store !== 'environment' && !(native === undefined && reading !== undefined)) {
      return { login, source: 'cached-native', reading: native?.usage };
    }
    return {
      login,
      source: 'provider',
      reading: reading === undefined ? undefined : loginUsageOf(reading),
      freshAt: reading?.via === 'endpoint' ? reading.at : undefined,
    };
  }
}
