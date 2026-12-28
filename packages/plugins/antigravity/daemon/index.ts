import { milliseconds } from '@ferretry/std';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { ANTIGRAVITY_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { liveRepliesOn } from '@ferretry/core-ferrets/contract';
import { RuntimeIdSchema } from '@ferretry/plugin-runtimes/contract';
import { antigravityHarness, type AntigravityChannelSource } from './harness.ts';
import { AntigravitySignInFlow } from './lib/sign-in.ts';
import { spawnSignInChild } from './lib/sign-in-child.ts';
import { antigravitySignInRoutes } from './lib/sign-in-routes.ts';
import { AntigravityUsageReader } from './lib/usage.ts';
import { runAgyUsage } from './lib/usage-child.ts';
import { antigravityUsageRoutes } from './lib/usage-routes.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(ANTIGRAVITY_CONFIG) ?? {});
    // How a NEW ferret's route is chosen: its runtime's `channel` (Runtimes' cached configuration), resolved by `resolveChannel` in `runnerFor`.
    // Live replies is the applied plugin switch (`liveRepliesOn`), the same read Runtimes makes for its Replies view.
    const channel: AntigravityChannelSource = {
      asked: async runtime => {
        const runtimes = ctx.uses.runtimes.current();
        if (runtimes === undefined) throw new Error('The runtime channel is not available');
        return await runtimes.channel(RuntimeIdSchema.parse(runtime));
      },
      liveOn: () => liveRepliesOn(ctx.kernel),
    };
    // The reader of what is left (`agy usage`) also answers "is this machine signed in": a limit read means yes, anything else cannot say.
    // It is made after the harness (it asks the harness where the program is), so the look reads it lazily.
    const left: { reader?: AntigravityUsageReader } = {};
    const harness = antigravityHarness(
      ctx.kernel,
      config,
      () => ctx.uses.acp.current(),
      undefined,
      channel,
      undefined,
      async () => ((await left.reader?.read())?.state === 'read' ? 'yes' : 'unknown'),
    );
    // Sign in where the owner's terminal signs in (store: host). The kernel shares only the two allowed files into
    // ferrets' private homes; the plugin never reads or copies either file.
    const signIn = new AntigravitySignInFlow({
      program: async () => {
        const found = await harness.discover();
        return found.found ? { binary: found.binary, version: found.version } : undefined;
      },
      spawn: async (binary, onOutput) => spawnSignInChild(ctx.kernel, ctx.kernel.paths.home())(binary, onOutput),
      nowMs: () => ctx.kernel.clock.nowMs(),
      after: (ms, run) => ctx.kernel.clock.after(milliseconds(ms), run),
      onSignedIn: () => left.reader?.forget(),
    });
    ctx.kernel.lifecycle.onStop(async () => signIn.shutdown());
    // What is left: agy's own `usage` command, run with the same machine sign-in home (it spends nothing).
    const usage = new AntigravityUsageReader({
      program: async () => {
        const found = await harness.discover();
        return found.found ? { binary: found.binary } : undefined;
      },
      run: binary => runAgyUsage(ctx.kernel, ctx.kernel.paths.home())(binary),
      nowMs: () => ctx.kernel.clock.nowMs(),
    });
    left.reader = usage;
    return {
      routes: { ...antigravitySignInRoutes(signIn), ...antigravityUsageRoutes(usage) },
      // How this harness's ferrets' questions are met, told to the ACP runner before it listens: it asks this at each question of an agent
      // it joined again after a restart (a run file never holds it), so a setting changed meanwhile counts and none said means ask.
      beforeListen: async () => {
        ctx.uses.acp
          .current()
          ?.permissionsFor?.('antigravity', () => (config().permissionMode === 'skip' ? 'allow-once' : 'ask'));
      },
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
