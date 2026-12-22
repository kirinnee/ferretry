import { claimOwnerOnly, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import { type BrowserStateView, BrowsersEndpoints, type LoopbackFirewallStateSchema } from '../../contract/index.ts';
import type { BrowserProxyTester } from './proxy-test.ts';
import type { z } from 'zod';

export interface BrowserProxySubsystem {
  readonly tester: BrowserProxyTester;
  /** Whether the machine's one agent browser runs and which proxy it started with. */
  readonly state: () => BrowserStateView;
  /** Whether the loopback firewall fences this daemon's fixed browser ports; `undefined` while they are random. A reading, never a gate. */
  readonly firewall?: () => Promise<z.infer<typeof LoopbackFirewallStateSchema> | undefined>;
}

/**
 * "Test proxy" (docs/browser-proxy.md) and the machine-wide browser state beside it (today's
 * `runtime/mounts/browser-proxy.ts`).
 *
 * THE TEST IS THE OWNER'S, NOT A `use` OF THE BROWSER. A test signs in to the proxy it is given with the secrets that
 * setting names, so an agent that could run one against an address of its choosing could send a stored secret to a
 * host it controls. Gate's `claimOwnerOnly` (today's shared `ownerOnly`, demand `fleet.configure`) refuses a ferret
 * outright, and asks a governed device for a fresh passkey that it CLAIMS before the test runs: one proof admits one
 * act, there is no restore, and a test that then fails has used the proof up.
 */
export function proxyRoutes(subsystem: BrowserProxySubsystem) {
  const { state, proxyTest } = BrowsersEndpoints;
  return serveEndpoints(
    { state, proxyTest },
    {
      state: async () => {
        const firewall = await subsystem.firewall?.().catch(() => undefined);
        return firewall === undefined ? subsystem.state() : { ...subsystem.state(), firewall };
      },
      proxyTest: async ({ call, body }) => {
        const refused = claimOwnerOnly(call, 'test the browser proxy', STEP_UP_ACTS.testBrowserProxy);
        if (refused !== undefined) return rawAnswer(refused);
        return await subsystem.tester.test(body);
      },
    },
  );
}
