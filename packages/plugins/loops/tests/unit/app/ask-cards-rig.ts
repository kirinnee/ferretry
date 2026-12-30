/** The shared rig of the `ask:loops` card tests: a fake client that records every call, rows with invented words, and two small DOM helpers. */
import { interact } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';

export const DIGEST = 'a1'.repeat(32);
export const OTHER_DIGEST = 'b2'.repeat(32);

export const flush = async (): Promise<void> => {
  for (let n = 0; n < 16; n++) await Promise.resolve();
};

export const refused = (status: number, words: string) => Object.assign(new Error(words), { status });

/** A stored watch as the daemon serves it, with the folder the daemon half adds to the row. */
export const watchRow = (extra: Record<string, unknown> = {}, target = './check-oak.sh --quiet') => ({
  task: 'F12',
  state: 'active',
  approval: 'pending',
  digest: DIGEST,
  lead: 'mvudnuly-ec442385',
  creator: 'mvudnuly-ec442385',
  folder: '/work/pine-ridge',
  spec: {
    probe: { kind: 'command', target, timeoutSec: 20 },
    everySec: 300,
    window: { until: '2026-12-24T18:00:00.000Z' },
    rules: [{ kind: 'exit-nonzero' }],
    wake: ':maple',
    decisionApi: false,
    modelFilter: false,
  },
  stats: { checks: 0, wakes: 0, quietRun: 0, startedAt: '2026-12-23T18:00:00.000Z', failuresInARow: 0 },
  brokenReported: false,
  window: { state: 'running', canProve: true },
  messagesToday: 0,
  recent: [],
  ...extra,
});

export interface Call {
  readonly route: string;
  readonly init: { readonly params?: Record<string, string>; readonly body?: unknown } | undefined;
}

/** A client whose answers are looked up by route; a handler may throw to refuse. Every call is recorded. */
export const fakeClient = (handlers: Readonly<Record<string, (init: Call['init'], n: number) => unknown>>) => {
  const calls: Call[] = [];
  const client: Pick<PluginClient, 'call'> = {
    call: async <T>(route: string, init?: Call['init']) => {
      calls.push({ route, init });
      const handler = handlers[route];
      if (handler === undefined) throw refused(404, `no ${route}`);
      return handler(init, calls.filter(call => call.route === route).length) as T;
    },
  };
  return { client, calls, sent: (route: string) => calls.filter(call => call.route === route) };
};

export const press = async (root: ParentNode, selector: string): Promise<void> => {
  const node = root.querySelector(selector) as HTMLElement | null;
  if (node === null) throw new Error(`nothing matches ${selector}`);
  await interact(() => node.click());
  await flush();
};
