import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { KIRO_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { kiroHarness } from './harness.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(KIRO_CONFIG) ?? {});
    return {
      hooks: {
        'harnesses:kiro': kiroHarness(ctx.kernel, config),
        'start.decide': async input => {
          if (input.harness !== 'kiro') return { allow: true };
          if (input.fast === true)
            return { allow: false, reason: 'Kiro does not offer Ferretry fast mode', code: 'unservable_model' };
          return { allow: true };
        },
      },
    };
  },
});
