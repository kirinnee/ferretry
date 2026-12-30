import { err, milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { type LoginId, toolLoginMissing, toolLoginSignedOut, toolLoginUnknown } from '@ferretry/plugin-logins/contract';
import { KIRO, KIRO_CONFIG, HarnessConfigSchema } from '../contract/index.ts';
import { kiroHarness, KIRO_NEEDS_REPO_GATE } from './harness.ts';
import { KIRO_NO_SIGN_IN, KIRO_OWN_ACCOUNTS_LINUX_ONLY, KIRO_SIGN_IN_RUNS } from './lib/sign-in.ts';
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
      async account =>
        (await ctx.uses.logins.current()?.toolLoginCredential?.(account)) ?? err(toolLoginMissing('Kiro', account)),
    );
    const linux = ctx.kernel.selfCounters.platform === 'linux';
    const isOwn = (login: string) => ctx.uses.logins.current()?.toolLogin?.(login) !== undefined;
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
      spawn: async (binary, onOutput, account) =>
        spawnKiroSignIn(kernel, await harness.signInEnvironment(account), pause)(binary, onOutput),
      ask: async account => await (account === undefined ? harness.askSignedIn() : harness.askAccount(account)),
      signedIn: harness.noteSignedIn,
      setting,
      nowMs: () => kernel.clock.nowMs(),
      after,
      warn: (message, fields) => kernel.log.warn(message, fields),
    });
    kernel.lifecycle.onStop(async () => await signIn.shutdown());
    return {
      subscribers: {
        // The end of a ferret takes the way to its account along; so nothing in the folder it leaves leads there.
        'ferrets.changed': async ({ ferret, state, gone }) => {
          const id = ferret as FerretId;
          // A word from before may come late (after a restart of the daemon), when the ferret runs again: its record says.
          const ended = async () =>
            gone === true || ((await ctx.uses.ferrets.current()?.get(id))?.state ?? 'stopped') === 'stopped';
          if (gone === true || state === 'stopped') await harness.releaseHome(id, ended);
        },
      },
      routes: kiroSignInRoutes({
        flow: signIn,
        setting,
        look: async () => {
          const [signedIn, found] = await Promise.all([harness.lookAtSignIn(), program()]);
          return { signedIn, ...(found === undefined ? {} : { program: found.binary }) };
        },
        // A switched-off account may be signed in to; one that is gone, or cannot be here at all, may not.
        refusal: account => {
          if (!linux) return KIRO_OWN_ACCOUNTS_LINUX_ONLY;
          return isOwn(account) ? undefined : toolLoginMissing('Kiro', account);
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
        // What Logins asks about an own account: only the tool itself knows whether it is signed in.
        'logins.tool-sign-in:kiro': {
          refusal: () => (linux ? undefined : KIRO_OWN_ACCOUNTS_LINUX_ONLY),
          signedIn: async account => {
            const { ended } = signIn;
            const said = await harness.askAccount(account);
            if (said === 'no') signIn.forget(ended, account);
            return said;
          },
          lastSaid: harness.accountSaid,
          release: async account => {
            await signIn.release(account);
            await harness.forgetAccount(account);
          },
        },
        'harnesses:kiro': harness,
        'start.decide': async input => {
          if (input.harness !== 'kiro') return { allow: true };
          // Both sign-ins start a ferret in a repository, so both need the repository-files approval MCP gives: refused first,
          // before any sign-in is asked about (the host branch below must never skip it).
          if (ctx.uses.mcp.current() === undefined) return { allow: false, reason: KIRO_NEEDS_REPO_GATE };
          if (input.fast === true)
            return { allow: false, reason: 'Kiro does not offer Ferretry fast mode', code: 'unservable_model' };
          // This machine's own sign-in: no login record, and kiro-cli itself says whether it is there.
          if (input.login === undefined) {
            if (config().signIn !== 'host') return { allow: false, reason: KIRO_NO_SIGN_IN };
            if (signIn.runsFor()) return { allow: false, reason: KIRO_SIGN_IN_RUNS };
            return (await harness.signedInOnHost()) ? { allow: true } : { allow: false, reason: KIRO_NO_SIGN_IN };
          }
          const logins = ctx.uses.logins.current();
          if (logins === undefined) return { allow: false, reason: KIRO_NO_SIGN_IN };
          // An own account: refused by its own name, and never started on anything else.
          if (isOwn(input.login)) {
            const refused = logins.toolLoginRefusal?.(input.login, KIRO);
            if (refused !== undefined) return { allow: false, reason: refused };
            if (signIn.runsFor(input.login)) return { allow: false, reason: KIRO_SIGN_IN_RUNS };
            const answer = await harness.askAccount(input.login);
            return answer === 'yes'
              ? { allow: true }
              : {
                  allow: false,
                  reason: (answer === 'no' ? toolLoginSignedOut : toolLoginUnknown)('Kiro', input.login),
                };
          }
          // Neither an own account nor a login any more: an ended ferret whose account was removed says so.
          if ((await logins.get(input.login as LoginId)) === undefined)
            return { allow: false, reason: toolLoginMissing('Kiro', input.login) };
          const reason = await logins.launchRefusal(input.login, input.harness);
          if (reason !== undefined) return { allow: false, reason };
          return { allow: true };
        },
      },
    };
  },
});
