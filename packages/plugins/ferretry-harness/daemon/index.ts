import { implementDaemon } from '@ferretry/kernel/manifest';
import type { StartDecideInput, StartRefusalCode } from '@ferretry/core-ferrets/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';
import manifest from '../manifest.ts';
import {
  FERRETRY_HARNESS_CONFIG,
  HARNESS_KEYS,
  HarnessConfigSchema,
  ProviderPlanSchema,
  type AgentMode,
} from '../contract/index.ts';
import { ferretryHarness, type PlanAnswer } from './harness.ts';
import { appRoutes } from './routes.ts';
import { ferretryStartRefusal } from './lib/start.ts';

/** What Logins adds for this plugin (PR H): the names-only plan of one login. Optional until that lands. */
type PlanningLogins = Partial<{
  providerPlan(login: string): Promise<unknown>;
  modelLists(): Promise<Readonly<Record<string, { readonly ids: readonly string[] }>>>;
}> &
  Partial<Pick<LoginsApi, 'launchRefusal'>>;

export default implementDaemon(manifest, {
  build(ctx) {
    const { kernel } = ctx;
    const config = () => HarnessConfigSchema.parse(kernel.config.file(FERRETRY_HARNESS_CONFIG) ?? {});
    const logins = (): PlanningLogins | undefined => ctx.uses.logins.current() as PlanningLogins | undefined;
    const plan = async (login: string): Promise<PlanAnswer> => {
      const source = logins();
      if (source?.providerPlan === undefined)
        return { ok: false, reason: 'The Ferretry harness cannot read this login’s provider yet' };
      try {
        const answered = await source.providerPlan(login);
        if (typeof answered === 'string') return { ok: false, reason: answered };
        const parsed = ProviderPlanSchema.safeParse(answered);
        return parsed.success
          ? { ok: true, plan: parsed.data }
          : { ok: false, reason: 'The Ferretry harness cannot use this login’s provider' };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : 'This login cannot be used here' };
      }
    };
    const fy = async (): Promise<string | undefined> => {
      const found = await kernel.paths.which(kernel.identity.binaries.client);
      if (found === undefined) return undefined;
      return (await kernel.paths.bindProgram(found))?.program;
    };
    const version = (): string => {
      try {
        return kernel.updateHost.release;
      } catch {
        return manifest.version;
      }
    };
    const harness = (mode: AgentMode) =>
      ferretryHarness({
        kernel,
        mode,
        acp: () => ctx.uses.acp.current(),
        plan,
        modelIds: async login => {
          const lists = await logins()?.modelLists?.();
          const answered = await plan(login);
          return {
            ids: lists?.[login]?.ids ?? [],
            ...(answered.ok && answered.plan.defaultModel !== undefined
              ? { defaultModel: answered.plan.defaultModel }
              : {}),
          };
        },
        fy,
        version,
        permissions: () => {
          const chosen = config().permissions;
          return chosen === 'default' ? undefined : chosen;
        },
      });
    const keys: readonly string[] = Object.values(HARNESS_KEYS);
    return {
      hooks: {
        'harnesses:ferretry-free': harness('free'),
        'harnesses:ferretry-strict': harness('strict'),
        'start.decide': async (input: StartDecideInput) => {
          if (!keys.includes(input.harness)) return { allow: true };
          const refusal = await ferretryStartRefusal(input, logins(), plan);
          return refusal === undefined ? { allow: true } : { allow: false, ...refusal };
        },
      },
      routes: appRoutes({ kernel, ferrets: () => ctx.uses.ferrets.current(), acp: () => ctx.uses.acp.current() }),
    };
  },
});

export type { StartRefusalCode };
