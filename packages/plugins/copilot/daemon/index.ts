import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { COPILOT_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { copilotHarness } from './harness.ts';
import { copilotModels } from './lib/models.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(COPILOT_CONFIG) ?? {});
    return {
      hooks: {
        'harnesses:copilot': copilotHarness(ctx.kernel, config, login =>
          copilotModels(ctx.uses.logins.current(), login),
        ),
        'start.decide': async input => {
          if (input.harness !== 'copilot') return { allow: true };
          const logins = ctx.uses.logins.current();
          if (input.login === undefined || logins === undefined)
            return {
              allow: false,
              reason: 'Choose a GitHub Copilot login (a GitHub token or your own provider key) for Copilot',
            };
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
