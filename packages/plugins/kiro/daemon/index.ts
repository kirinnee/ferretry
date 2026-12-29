import { milliseconds } from '@ferretry/std';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { KIRO, KIRO_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { kiroHarness, KIRO_NEEDS_REPO_GATE } from './harness.ts';
import { KIRO_HOST_TAKES_NO_LOGIN, KIRO_NO_SIGN_IN, KIRO_SIGN_IN_RUNS } from './lib/sign-in.ts';
import { spawnKiroSignIn } from './lib/sign-in-child.ts';
import { KiroSignInFlow } from './lib/sign-in-flow.ts';
import { kiroSignInRoutes } from './lib/sign-in-routes.ts';
import { KiroSignInSetting } from './lib/sign-in-setting.ts';

export default implementDaemon(manifest, {
  build(ctx) {
    const config = () => HarnessConfigSchema.parse(ctx.kernel.config.file(KIRO_CONFIG) ?? {});
    const harness = kiroHarness(
      ctx.kernel,
      config,
      () => ctx.uses.acp.current(),
      () => ctx.uses.runtimes.current(),
      undefined,
      () => ctx.uses.mcp.current() !== undefined,
    );
    const { kernel } = ctx;
    const program = async () => {
      const found = await harness.discover();
      return found.found ? { binary: found.binary, version: found.version } : undefined;
    };
    const after = (ms: number, run: () => void) => kernel.clock.after(milliseconds(ms), run);
    const pause = async (ms: number) => await new Promise<void>(resolve => void after(ms, resolve));
    const setting = new KiroSignInSetting(kernel, config);
    const signIn = new KiroSignInFlow({
      program,
      spawn: async (binary, onOutput) =>
        spawnKiroSignIn(kernel, await harness.signInEnvironment(), pause)(binary, onOutput),
      ask: harness.askSignedIn,
      signedIn: harness.noteSignedIn,
      setting,
      nowMs: () => kernel.clock.nowMs(),
      after,
      warn: (message, fields) => kernel.log.warn(message, fields),
    });
    kernel.lifecycle.onStop(async () => await signIn.shutdown());
    return {
      routes: kiroSignInRoutes({
        flow: signIn,
        setting,
        look: async () => {
          const [signedIn, found, runtimes] = await Promise.all([
            harness.lookAtSignIn(),
            program(),
            // Only for a sentence in the panel, so a list that cannot be read leaves it out.
            (async () => await ctx.uses.runtimes.current()?.list())().catch(() => undefined),
          ]);
          const keys = runtimes?.some(runtime => runtime.harness === KIRO && runtime.login !== KIRO) === true;
          return {
            signedIn,
            ...(found === undefined ? {} : { program: found.binary }),
            ...(keys ? { keyRuntimes: true as const } : {}),
          };
        },
      }),
      // How this harness's ferrets' questions are met, told to the ACP runner before it listens: it asks this at each question of an agent
      // it joined again after a restart (a run file never holds it), so a setting changed meanwhile counts and none said means ask.
      beforeListen: async () => {
        // A sign-in that was under way when the last daemon ended (a crash, a restart) did not end well: its setting goes back first.
        if (!(await setting.takeBack().catch(() => false)))
          kernel.log.warn('Kiro’s sign-in setting could not be taken back');
        ctx.uses.acp
          .current()
          ?.permissionsFor?.('kiro', () => (config().permissionMode === 'skip' ? 'allow-once' : 'ask'));
      },
      hooks: {
        // MCP's inventory words a Kiro ferret by this switch; MCP offers the hook so it never has to use Kiro.
        'mcp.harness-trust': () => [
          { id: 'kiro', item: { trustsWorkspace: harness => harness === KIRO && config().trustWorkspace } },
        ],
        'harnesses:kiro': harness,
        'start.decide': async input => {
          if (input.harness !== 'kiro') return { allow: true };
          // Both sign-ins start a ferret in a repository, so both need the repository-files approval MCP gives: refused first,
          // before any sign-in is asked about (the host branch below must never skip it).
          if (ctx.uses.mcp.current() === undefined) return { allow: false, reason: KIRO_NEEDS_REPO_GATE };
          if (input.fast === true)
            return { allow: false, reason: 'Kiro does not offer Ferretry fast mode', code: 'unservable_model' };
          // This machine's own sign-in: no login record, and kiro-cli itself says whether it is there.
          if (config().signIn === 'host') {
            if (signIn.runningFor !== undefined) return { allow: false, reason: KIRO_SIGN_IN_RUNS };
            if (input.login !== undefined) return { allow: false, reason: KIRO_HOST_TAKES_NO_LOGIN };
            return (await harness.signedInOnHost()) ? { allow: true } : { allow: false, reason: KIRO_NO_SIGN_IN };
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
