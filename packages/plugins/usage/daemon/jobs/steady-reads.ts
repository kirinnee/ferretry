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
import { serialExecutor } from '../lib/ports.ts';
import type { ProviderQuotaService } from '../lib/usage/provider-quota/service.ts';

interface UsageReadKernel {
  readonly clock: { nowMs(): number };
  readonly jobs: { add(job: JobSpec): void };
}

/** Wire one daemon-owned job and the port that gives it Warden's current busy-login set. */
export function steadyUsageReadings(
  kernel: UsageReadKernel,
  logins: Pick<LoginsApi, 'get'>,
  provider: Pick<ProviderQuotaService, 'readLogin' | 'peek'>,
): (request: UsageReadingsRequest) => Promise<readonly UsageLoginReading[]> {
  const attempts = new Map<string, number>();
  const failures = new Map<string, number>();
  const readings = new Map<string, UsageLoginReading>();
  const exclusive = serialExecutor();
  let cadences: ReturnType<typeof usageReadCadences> = [];
  const job = new SteadyUsageReads({
    clock: kernel.clock,
    exclusive: serialExecutor(),
    history: {
      lastAttempt: login => attempts.get(login),
      recordAttempt: (login, at) => {
        attempts.set(login, at);
      },
      failures: login => failures.get(login) ?? 0,
      recordResult: (login, succeeded) => {
        failures.set(login, succeeded ? 0 : Math.min(8, (failures.get(login) ?? 0) + 1));
      },
    },
    read: async login => {
      const id = LoginIdSchema.parse(login);
      const native = await logins.get(id);
      const succeeded = native?.store === 'environment' ? await provider.readLogin(id) : true;
      readings.set(login, usageLoginReading(id, native, provider.peek(id)));
      return succeeded;
    },
  });
  kernel.jobs.add({
    id: 'usage-steady-reads',
    schedule: { every: milliseconds(BUSY_USAGE_READ_MS) },
    run: async () => await exclusive.runExclusive(async () => await job.run(cadences)),
  });
  return async request =>
    await exclusive.runExclusive(async () => {
      const parsed = UsageReadingsRequestSchema.parse(request);
      cadences = usageReadCadences(parsed);
      const requested = new Set(parsed.logins);
      for (const login of attempts.keys())
        if (!requested.has(LoginIdSchema.parse(login))) {
          attempts.delete(login);
          failures.delete(login);
          readings.delete(login);
        }
      await job.run(cadences);
      return [...requested].map(login => readings.get(login) ?? { login, source: 'cached-native' as const });
    });
}
