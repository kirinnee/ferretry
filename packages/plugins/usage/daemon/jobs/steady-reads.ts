import type { JobSpec } from '@ferretry/kernel/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';
import { milliseconds } from '@ferretry/std';
import {
  BUSY_USAGE_READ_MS,
  LoginIdSchema,
  type UsageLoginReading,
  type UsageReadingsRequest,
  UsageReadingsRequestSchema,
} from '../../contract/index.ts';
import { SteadyUsageReads, usageLoginReading, usageReadCadences } from '../lib/jobs/steady-reads.ts';
import type { ProviderQuotaService } from '../lib/usage/provider-quota/service.ts';

interface UsageReadKernel {
  readonly clock: { nowMs(): number };
  readonly jobs: { add(job: JobSpec): void };
}

/** Wire one daemon-owned job and the port that gives it Warden's current busy-login set. */
export function steadyUsageReadings(
  kernel: UsageReadKernel,
  logins: Pick<LoginsApi, 'get'>,
  provider: Pick<ProviderQuotaService, 'readLogin' | 'peek' | 'lastAttempt'>,
): (request: UsageReadingsRequest) => Promise<readonly UsageLoginReading[]> {
  const attempts = new Map<string, number>();
  const failures = new Map<string, number>();
  const natives = new Map<string, Awaited<ReturnType<LoginsApi['get']>>>();
  let cadences: ReturnType<typeof usageReadCadences> = [];
  const job = new SteadyUsageReads({
    clock: kernel.clock,
    history: {
      lastAttempt: async login => attempts.get(login) ?? (await provider.lastAttempt(login)),
      recordAttempt: (login, at) => {
        attempts.set(login, at);
      },
      failures: login => failures.get(login) ?? 0,
      recordResult: (login, succeeded) => {
        failures.set(login, succeeded ? 0 : Math.min(8, (failures.get(login) ?? 0) + 1));
      },
    },
    read: async (login, everyMs) => {
      const id = LoginIdSchema.parse(login);
      const native = await logins.get(id);
      natives.set(login, native);
      const succeeded = native?.store === 'environment' ? await provider.readLogin(id, everyMs) : true;
      // Nobody is asked for a login that is off, so that was no attempt: switched on again, it is due by its last true read.
      if (native?.store === 'environment' && native.disabled !== undefined) attempts.delete(login);
      return succeeded;
    },
  });
  kernel.jobs.add({
    id: 'usage-steady-reads',
    schedule: { every: milliseconds(BUSY_USAGE_READ_MS) },
    run: async () => await job.run(cadences),
  });
  return async request => {
    const parsed = UsageReadingsRequestSchema.parse(request);
    cadences = usageReadCadences(parsed);
    await job.run(cadences);
    return [...new Set(parsed.logins)].map(login =>
      usageLoginReading(
        login,
        natives.get(login) ?? (provider.peek(login) === undefined ? undefined : { store: 'environment' }),
        provider.peek(login),
      ),
    );
  };
}
