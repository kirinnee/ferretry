/** One loop and its runs, as the daemon answers them, for the tests of the loop's page and of a text's `~L4`. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { LoopRowSchema, type LoopRow, type RunRow, RunRowSchema } from '../../contract/index.ts';

export const loopRow = (patch: Partial<LoopRow> = {}): LoopRow =>
  LoopRowSchema.parse({
    id: 'L4',
    slug: 'boat-prices',
    title: 'Look at the boat prices',
    state: 'on',
    nextAt: '2026-12-10T17:00:00.000Z',
    failClass: null,
    failStreak: 0,
    creator: 'owner',
    project: 'unfiled',
    configEtag: 'sha256-abc',
    goal: 'Every price on the site is the price in the **harbour**.',
    definition: {
      project: 'unfiled',
      title: 'Look at the boat prices',
      goal: 'Every price on the site is the price in the harbour.',
      on: { every: '0 9 * * *' },
      tz: 'America/Los_Angeles',
      runtime: 'claude-sonnet',
      brief: 'Look at the prices.',
      budget: {},
      stop: {},
      report: { card: 'note', ask: 'on-trouble' },
      enabled: true,
    },
    ...patch,
  });

export const runRow = (n: number, patch: Partial<RunRow> = {}): RunRow =>
  RunRowSchema.parse({
    runId: `L4:r${n}`,
    loopId: 'L4',
    triggerKey: `slot-${n}`,
    round: n,
    attempt: 1,
    sourceEvent: null,
    state: 'done',
    ferret: 'f-abc123',
    startedAt: '2026-12-09T17:00:01.000Z',
    deadlineAt: null,
    endedAt: '2026-12-09T17:12:00.000Z',
    outcome: 'changed',
    reasonClass: null,
    usd: null,
    report: 'Two prices were old.',
    ...patch,
  });

/** A daemon that holds these loops; `failing` answers every read with that status. */
export const loopClient = (loops: readonly LoopRow[], runs: readonly RunRow[] = []) => {
  const world = {
    loops,
    runs,
    failing: undefined as number | undefined,
    reads: [] as string[],
    halted: null as { at: number; by: string } | null,
    waiting: new Set<string>(),
  };
  const refuse = (status: number): never => {
    throw Object.assign(new Error('refused'), { status });
  };
  /** A page as the daemon gives it: oldest first, and the loops that wait for the owner's yes are left out of it. */
  const page = ({ limit = '25', cursor = '0' }: Record<string, string> = {}) => {
    const from = Number(cursor);
    const to = from + Number(limit);
    return {
      rows: world.loops.slice(from, to).filter(loop => !world.waiting.has(loop.id)),
      nextCursor: to > world.loops.length ? null : String(to),
      halted: world.halted,
    };
  };
  const client = {
    call: async (
      route: string,
      init?: { readonly params?: Record<string, string>; readonly query?: Record<string, string> },
    ) => {
      const id = init?.params?.loopId ?? '';
      if (route === 'GET /v1/loops' && world.failing === undefined) return page(init?.query);
      world.reads.push(`${route.split('/').at(-1) === 'runs' ? 'runs' : 'loop'} ${id}`);
      if (world.failing !== undefined) return refuse(world.failing);
      if (route === 'GET /v1/loops/:loopId/runs') return { rows: world.runs, nextCursor: null };
      if (route !== 'GET /v1/loops/:loopId') throw new Error(`no route ${route}`);
      return world.loops.find(loop => loop.id === id) ?? refuse(404);
    },
  } as unknown as PluginClient;
  return { client, world };
};
