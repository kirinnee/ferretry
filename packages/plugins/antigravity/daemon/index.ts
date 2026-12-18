import { milliseconds } from '@ferretry/std';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { ANTIGRAVITY_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { RuntimeIdSchema } from '@ferretry/plugin-runtimes/contract';
import { antigravityHarness, type AntigravityChannelSource } from './harness.ts';
import { AntigravitySignInFlow } from './lib/sign-in.ts';
import { spawnSignInChild } from './lib/sign-in-child.ts';
import { antigravitySignInRoutes } from './lib/sign-in-routes.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(ANTIGRAVITY_CONFIG) ?? {});
    // How a NEW ferret's route is chosen: its runtime's `channel` (Runtimes' cached configuration), resolved by `resolveChannel` in `runnerFor`.
    // GAP: Live replies has no hook to read yet, so it reads as on, as Runtimes' own Replies control does (replies-catalog source).
    const channel: AntigravityChannelSource = {
      asked: async runtime => {
        const runtimes = ctx.uses.runtimes.current();
        if (runtimes === undefined) throw new Error('The runtime channel is not available');
        return await runtimes.channel(RuntimeIdSchema.parse(runtime));
      },
      liveOn: () => true,
    };
    const harness = antigravityHarness(ctx.kernel, config, () => ctx.uses.acp.current(), undefined, channel);
    // ONE machine-level home that agy's own sign-in runs in. Ferrets keep their private homes; how a sign-in made here
    // reaches them is not built yet (README: Known gaps).
    const signInHome = async (): Promise<string> => {
      const root = ctx.kernel.roots.root('agent-homes');
      const at = root.resolve('antigravity-sign-in');
      if (!at.ok) throw new Error('The Antigravity sign-in home could not be placed');
      await root.ensurePrivateDirectory(at.value);
      return `${at.value}`;
    };
    const signIn = new AntigravitySignInFlow({
      program: async () => {
        const found = await harness.discover();
        return found.found ? { binary: found.binary, version: found.version } : undefined;
      },
      spawn: async (binary, onOutput) => spawnSignInChild(ctx.kernel, await signInHome())(binary, onOutput),
      nowMs: () => ctx.kernel.clock.nowMs(),
      after: (ms, run) => ctx.kernel.clock.after(milliseconds(ms), run),
    });
    ctx.kernel.lifecycle.onStop(async () => signIn.shutdown());
    return {
      routes: antigravitySignInRoutes(signIn),
      hooks: {
        'harnesses:antigravity': harness,
        'start.decide': async input => {
          if (input.harness !== 'antigravity') return { allow: true };
          if (input.login !== undefined)
            return {
              allow: false,
              reason: 'Antigravity signs in once on this machine through agy; start it from its runtime, not a login',
            };
          if (input.fast === true)
            return { allow: false, reason: 'Antigravity does not offer Ferretry fast mode', code: 'unservable_model' };
          return { allow: true };
        },
      },
    };
  },
});
