import type { FerretId } from '@ferretry/kernel/contract';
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
  askModeOf,
} from '../contract/index.ts';
import { ferretryHarness, type PlanAnswer } from './harness.ts';
import { appRoutes } from './routes.ts';
import { projectAt } from './adapters/project.ts';
import { ferretryStartRefusal } from './lib/start.ts';
import { type AutoAnswerPorts, autoAnswer } from './lib/auto-answer.ts';
import { loginModelIds } from './lib/models.ts';

export default implementDaemon(manifest, {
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
    const realFolder = async (path: string): Promise<string | undefined> => {
      const checked = await kernel.paths.checkDirectory(path);
      return checked.ok ? checked.value.realPath : undefined;
    };
    const autoPorts: AutoAnswerPorts = {
      neighbours: async ferret => {
        const ferrets = ctx.uses.ferrets.current();
        if (ferrets === undefined) throw new Error('nobody can say who else is running');
        const running = await ferrets.list({ live: true });
        return running.flatMap(other =>
          other.id === ferret || other.folder === undefined || ferrets.mayTouch(ferret as FerretId, other.id)
            ? []
            : [{ folder: other.folder }],
        );
      },
      realFolder,
      project: projectAt,
      beginsRepository: async folder => {
        const checked = await kernel.paths.checkDirectory(`${folder}/.git`);
        return checked.ok || checked.error.present === true;
      },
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
        permissions: () => askModeOf(config(), mode),
      });
    const keys: readonly string[] = Object.values(HARNESS_KEYS);
    return {
      // How each Ferretry harness's ferrets' questions are met (the owner's choice, else the mode's own default), told to the ACP runner before it
      // listens: it asks at EVERY question, so the setting of now counts for a ferret that is running; none said means ask.
      beforeListen: async () => {
        for (const mode of ['free', 'strict'] as const)
          ctx.uses.acp.current()?.permissionsFor?.(
            HARNESS_KEYS[mode],
            () => askModeOf(config(), mode),
            (ferret, toolCall) => autoAnswer(ferret, toolCall, autoPorts),
          );
      },
      hooks: {
        'harnesses:ferretry-free': harness('free'),
        'harnesses:ferretry-strict': harness('strict'),
        'start.decide': async (input: StartDecideInput) => {
          if (!keys.includes(input.harness)) return { allow: true };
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

export type { StartRefusalCode };
