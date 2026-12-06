import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { ANTIGRAVITY_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { antigravityHarness } from './harness.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(ANTIGRAVITY_CONFIG) ?? {});
    return {
      hooks: {
        'harnesses:antigravity': antigravityHarness(ctx.kernel, config),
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
