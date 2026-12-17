import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { KIRO_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { kiroHarness } from './harness.ts';
import { KIRO_HOST_SIGNED_OUT, KIRO_HOST_TAKES_NO_LOGIN, KIRO_NO_SIGN_IN } from './lib/sign-in.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(KIRO_CONFIG) ?? {});
    const harness = kiroHarness(ctx.kernel, config);
    return {
      hooks: {
        'harnesses:kiro': harness,
        'start.decide': async input => {
          if (input.harness !== 'kiro') return { allow: true };
          if (input.fast === true)
            return { allow: false, reason: 'Kiro does not offer Ferretry fast mode', code: 'unservable_model' };
          // This machine's own sign-in: no login record, and kiro-cli itself says whether it is there.
          if (config().signIn === 'host') {
            if (input.login !== undefined) return { allow: false, reason: KIRO_HOST_TAKES_NO_LOGIN };
            return (await harness.signedInOnHost()) ? { allow: true } : { allow: false, reason: KIRO_HOST_SIGNED_OUT };
          }
          const logins = ctx.uses.logins.current();
          if (input.login === undefined || logins === undefined) return { allow: false, reason: KIRO_NO_SIGN_IN };
          const reason = await logins.launchRefusal(input.login, input.harness);
          if (reason !== undefined) return { allow: false, reason };
          return { allow: true };
        },
      },
    };
  },
});
