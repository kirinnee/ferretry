import { implementDaemon } from '@ferretry/kernel/manifest';
import type { StartDecideInput, StartRefusalCode } from '@ferretry/core-ferrets/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';
import manifest from '../manifest.ts';
import {
  FERRETRY_HARNESS_CONFIG,
  FERRETRY_HARNESS_NOT_OFFERED,
  FERRETRY_HARNESS_OFFERED,
  HARNESS_KEYS,
  HarnessConfigSchema,
  ProviderPlanSchema,
  type AgentMode,
} from '../contract/index.ts';
import { ferretryHarness, type PlanAnswer } from './harness.ts';
import { appRoutes } from './routes.ts';
import { ferretryStartRefusal } from './lib/start.ts';
import { loginModelIds } from './lib/models.ts';

/** The plugin; `offered` is the shipped `FERRETRY_HARNESS_OFFERED` unless a test asks for the other value. */
export const ferretryHarnessDaemon = (offered: boolean = FERRETRY_HARNESS_OFFERED) =>
  implementDaemon(manifest, {
    build(ctx) {
      const { kernel } = ctx;
      const config = () => HarnessConfigSchema.parse(kernel.config.file(FERRETRY_HARNESS_CONFIG) ?? {});
      /** The real Logins port, typed as it is: a plan that changes shape there fails to compile here. */
      const logins = (): LoginsApi | undefined => ctx.uses.logins.current();
      const answeredPlan = async (login: string): Promise<PlanAnswer> => {
        const source = logins();
        if (source === undefined)
          return { ok: false, reason: 'The Ferretry harness cannot read this login’s provider yet' };
        try {
          // Logins answers a Result: its own sentence when it cannot plan the login, else the plan to check.
          const answered = await source.providerPlan(login);
          if (!answered.ok) return { ok: false, reason: answered.error };
          const parsed = ProviderPlanSchema.safeParse(answered.value);
          return parsed.success
            ? { ok: true, plan: parsed.data }
            : { ok: false, reason: 'The Ferretry harness cannot use this login’s provider' };
        } catch (error) {
          return { ok: false, reason: error instanceof Error ? error.message : 'This login cannot be used here' };
        }
      };
      const modelIds = async (login: string) => {
        const answered = await answeredPlan(login);
        return await loginModelIds(logins(), login, answered.ok ? answered.plan : undefined);
      };
      /** The plan with the model the login runs on when nobody names one, so the agent never asks for a nameless model. */
      const plan = async (login: string): Promise<PlanAnswer> => {
        const answered = await answeredPlan(login);
        if (!answered.ok || answered.plan.defaultModel !== undefined) return answered;
        const { defaultModel } = await loginModelIds(logins(), login, answered.plan);
        return defaultModel === undefined ? answered : { ok: true, plan: { ...answered.plan, defaultModel } };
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
          modelIds,
          fy,
          version,
          offered,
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
            // Held back: whoever asks and however (a restart and a revive included), before anything is written or a live ferret touched.
            if (!offered) return { allow: false, reason: FERRETRY_HARNESS_NOT_OFFERED };
            const refusal = await ferretryStartRefusal(input, logins(), plan);
            return refusal === undefined ? { allow: true } : { allow: false, ...refusal };
          },
        },
        routes: appRoutes({
          mcp: () => ctx.uses.mcp.current(),
          kernel,
          ferrets: () => ctx.uses.ferrets.current(),
          acp: () => ctx.uses.acp.current(),
        }),
      };
    },
  });

export default ferretryHarnessDaemon();

export type { StartRefusalCode };
