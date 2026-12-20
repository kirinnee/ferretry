import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { COPILOT_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { RuntimeIdSchema } from '@ferretry/plugin-runtimes/contract';
import { copilotHarness, type CopilotChannelSource } from './harness.ts';
import { copilotModels } from './lib/models.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(COPILOT_CONFIG) ?? {});
    // How a NEW ferret's route is chosen: its runtime's `channel` (Runtimes' narrow cached read, never the catalog), resolved in `runnerFor`.
    // GAP: Live replies has no hook to read yet, so it reads as on, as Runtimes' own Replies control does (replies-catalog source).
    const channel: CopilotChannelSource = {
      asked: async runtime => {
        const runtimes = ctx.uses.runtimes.current();
        // Not readable is not `default`: a left-out channel is Live now, so a missing Runtimes throws and Ferrets stamps the pane and says why.
        if (runtimes === undefined) throw new Error('The runtime channel is not available');
        return await runtimes.channel(RuntimeIdSchema.parse(runtime));
      },
      liveOn: () => true,
    };
    return {
      hooks: {
        'harnesses:copilot': copilotHarness(
          ctx.kernel,
          config,
          login => copilotModels(ctx.uses.logins.current(), login),
          undefined,
          undefined,
          () => ctx.uses.acp.current(),
          channel,
        ),
        'start.decide': async input => {
          if (input.harness !== 'copilot') return { allow: true };
          const logins = ctx.uses.logins.current();
          if (input.login === undefined || logins === undefined)
            return { allow: false, reason: 'Choose a GitHub Copilot token login for Copilot' };
          const reason = await logins.launchRefusal(input.login, input.harness);
          if (reason !== undefined) return { allow: false, reason };
          if (input.fast === true)
            return {
              allow: false,
              reason: 'GitHub Copilot does not offer Ferretry fast mode',
              code: 'unservable_model',
            };
          return { allow: true };
        },
      },
    };
  },
});
