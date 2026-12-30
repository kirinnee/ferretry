import type { LoginId } from '../../contract/index.ts';
import { LoginChanged, LoginSignedIn } from '../../contract/index.ts';
import { deliverCodexCallback } from '../adapters/harness-login/callback-delivery.ts';
import { harnessLoginTimer, spawnHarnessLoginChild } from '../adapters/harness-login/login-child.ts';
import { systemPortHolders } from '../adapters/harness-login/port-holders.ts';
import { tokenLoginRoutes } from '../adapters/token-login/wire.ts';
import { HarnessLoginService } from '../lib/harness-login/service.ts';
import { signInRoutes } from '../lib/routes/sign-in.ts';
import { sanitizeHarnessEnv } from '../lib/shared/harness-env.ts';
import { harnessProgram } from './programs.ts';
import { type LoginsFeature, built } from './types.ts';

/** THE SIGN-IN FLOWS: one per harness (no shared abstraction), and the Claude 1-year token login. */
export default {
  id: 'sign-in',
  register: f => {
    const { kernel, uses, late } = f;
    const { clock, events, lifecycle } = kernel;
    const catalog = built(late.catalog, 'logins catalog');
    const harnessLogin = new HarnessLoginService({
      credentialTargets: { target: async id => catalog.signInTarget(await catalog.entry(id)) },
      locate: harnessProgram(f.hooks),
      clock: { now: () => clock.nowMs() },
      mintId: () => String(kernel.ids.mint('signin')),
      spawn: spawnHarnessLoginChild(kernel.spawn),
      deliverCallback: deliverCodexCallback(kernel.fetch, clock),
      environment: sanitizeHarnessEnv({}),
      timer: harnessLoginTimer(clock),
      // Browsers owns machine.browserPorts (decision 19). Only an explicit non-shared fact enables automatic
      // localhost fallback; no provider, no method, or a failed read all retain the shared-host refusal.
      sharedHost: async () => {
        try {
          return (await uses.browsers.current()?.browserPorts?.())?.shared !== false;
        } catch {
          return true;
        }
      },
      portHolders: systemPortHolders(kernel.spawn, clock),
      // The binary the person types (fy, or the name the operator gave it), never the product name.
      clientName: kernel.identity.binaries.client,
      onSignedIn: loginId => {
        // The sign-in counter goes up, and THEN the events are published, so a consumer keyed on it never reads the old number.
        void (async () => {
          await late.health?.health.onSignedIn(loginId).catch(() => undefined);
          // A finished sign-in may be another account: the number of the one before is not this login's.
          await late.status?.forgetRecord(loginId);
          events.publish(LoginSignedIn, { loginId: loginId as LoginId });
          events.publish(LoginChanged, { loginId: loginId as LoginId, change: 'status' });
          await late.newUsage?.(loginId, 'person');
        })();
      },
    });
    late.harnessLogin = harnessLogin;
    lifecycle.onStop(async () => {
      await harnessLogin.shutdown();
    });
    return {
      routes: {
        ...tokenLoginRoutes(f.daemon, async () => await harnessProgram(f.hooks)('claude')),
        ...signInRoutes(harnessLogin),
      },
    };
  },
} satisfies LoginsFeature;
