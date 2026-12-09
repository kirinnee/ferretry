/**
 * THE REAL SIDE OF THE RUNNER'S PORTS: thin, with no rule in them. Ferrets answers lifecycle and liveness; Usage answers what a
 * run cost and how much of a login's window is left; Runtimes says which login a runtime spends; Projects says where a project
 * lives. Usage and Projects are optional uses: absent, a price is "not known" (counted at the run budget) and a project has no folder.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { LoginId, UsageApi } from '@ferretry/plugin-usage/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import { ProjectIdSchema } from '@ferretry/plugin-projects/contract';
import { RuntimeIdSchema, type RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { RunnerPorts } from './ports.ts';

/** A login with less than this share of its 5-hour window left is not picked (§14 rule 3, diene and kloop). */
export const QUOTA_FLOOR_PERCENT = 3;
/** How long a run waits before it asks again when the login says it is low but not when its window resets. */
export const QUOTA_RECHECK_MS = 5 * 60_000;

export interface RealPortsDeps {
  readonly ferrets: Pick<FerretsApi, 'reserve' | 'start' | 'stop' | 'get'>;
  readonly runtimes: Pick<RuntimesApi, 'get'>;
  readonly usage: () => Pick<UsageApi, 'sessionCostUsd' | 'headroomPercent' | 'quota'> | undefined;
  readonly projects: () => Pick<ProjectsApi, 'find'> | undefined;
  readonly clock: RunnerPorts['clock'];
  readonly log: RunnerPorts['log'];
  readonly zone: () => string;
  readonly sources: RunnerPorts['sources'];
  readonly bin: string;
}

export const realPorts = (deps: RealPortsDeps): RunnerPorts => ({
  lifecycle: deps.ferrets,
  ferretEnded: async ferret => {
    const summary = await deps.ferrets.get(ferret);
    return summary === undefined || summary.state === 'stopped';
  },
  costUsd: async ferret => {
    const usage = deps.usage();
    if (usage === undefined) throw new Error('Usage is not running');
    return await usage.sessionCostUsd(ferret);
  },
  parkedUntil: async runtime => {
    const id = RuntimeIdSchema.safeParse(runtime);
    const usage = deps.usage();
    const summary = id.success ? await deps.runtimes.get(id.data) : undefined;
    if (usage === undefined || summary === undefined) return null;
    const login = summary.login as LoginId;
    const headroom = await usage.headroomPercent(login);
    if (headroom === undefined || headroom >= QUOTA_FLOOR_PERCENT) return null;
    const now = deps.clock.nowMs();
    const reading = await usage.quota(login);
    const resets = (reading?.windows ?? [])
      .filter(window => window.label === '5h' && window.resetsAt !== undefined)
      .map(window => Date.parse(window.resetsAt ?? ''))
      .filter(at => Number.isFinite(at) && at > now);
    return resets.length > 0 ? Math.min(...resets) : now + QUOTA_RECHECK_MS;
  },
  folderOf: async project => {
    const id = ProjectIdSchema.safeParse(project);
    return id.success ? (await deps.projects()?.find(id.data))?.path : undefined;
  },
  zone: deps.zone,
  sources: deps.sources,
  clock: deps.clock,
  log: deps.log,
  bin: deps.bin,
});
