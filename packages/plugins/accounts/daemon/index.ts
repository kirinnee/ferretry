/**
 * Accounts' daemon half (§2.3): half a (accounts, sign-ins, saved logins, 2FA keys; `./accounts.ts`) and half b
 * (rules, recipes, phone approval, secure copy; built in `./rules.ts`, keyed by accounts-b's `./half-b.ts`),
 * composed here. Every declared route neither half answers yet is `503 plugin_unavailable` with the skeleton sentence, as a
 * skeleton half's would be; every declared agent tool is answered (a tool the half does not build is not declared).

 * Access's four `step-up.stages` acts are Accounts' (G83): half b's two (approve-sign-in-rule,
 * approve-paste-rule) and half a's `add-2fa-key` (`TwoFactorSeedStages.boundSubjectOf`) are provided below, so Access
 * issues a passkey challenge only for a stage that is waiting.
 */
import type { StagedStepUp } from '@ferretry/plugin-access/contract';
import { errorResponse, KERNEL_REFUSALS, skeletonSentence } from '@ferretry/kernel/contract';
import { type DaemonHalf, implementDaemon, perNeeder, type ToolHandler } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { buildAccounts } from './accounts.ts';
import { sshAgentsFor } from './lib/ssh-agents/api.ts';
import type { TwoFactorStageId } from '../contract/routes/index.ts';
import { AccountsClone } from './lib/copy-accounts.ts';
import { AccountsSavedLogins } from './lib/saved-logins-hook.ts';
import { buildRules } from './rules.ts';

type Half = DaemonHalf<typeof manifest>;
type Routes = Half['routes'];
type Tools = Half['tools'];

const NOT_BUILT = skeletonSentence(manifest.title);
const notBuiltRoute = async () =>
  errorResponse(KERNEL_REFUSALS.pluginUnavailable.status, NOT_BUILT, KERNEL_REFUSALS.pluginUnavailable.code);

/**
 * Half a's `add-2fa-key` stage: the digest the passkey challenge is stamped with, never the stage id (S90), or nothing
 * when no such stage is waiting (and Access then says `stage_not_found`). No seed store answers nothing, so fails closed.
 */
export const addTwoFactorKeyStage = (
  seeds: { boundSubjectOf(stage: TwoFactorStageId): string | undefined } | undefined,
): StagedStepUp => ({
  subjectOf: stage => seeds?.boundSubjectOf(stage as TwoFactorStageId),
});

export default implementDaemon(manifest, {
  build(ctx) {
    let rules: ReturnType<typeof buildRules> | undefined;
    // Which borrower owns which agents folder: one answer for every loan of this daemon (`sshAgentsFor`).
    const folderClaims = new Map<string, string>();
    const a = buildAccounts(ctx, { recipes: () => rules?.recipes });
    rules = buildRules(ctx, a.core);
    const b = rules;
    // The owner's answer to one of Accounts' asks reaches this plugin BEFORE Asks marks it answered: owner only, and it
    // approves nothing (a suggestion, a recipe and a 2FA seed are decided on their own routes). One source.
    ctx.needs.asks.registerSource({
      apply: async answer => {
        const result = await b.applyProjectFill(answer);
        return result === 'applied' ? await a.core.relink.apply(answer) : result;
      },
    });
    const answered: Record<string, unknown> = { ...b.routes, ...a.routes };
    const tools: Record<string, ToolHandler> = { ...a.tools, ...b.tools };
    return {
      routes: Object.fromEntries(
        manifest.actions.routes.map(route => [route.key, answered[route.key] ?? notBuiltRoute]),
      ) as Routes,
      tools: Object.fromEntries(
        manifest.actions.agentTools.map(tool => [tool.name, tools[tool.name] as ToolHandler]),
      ) as Tools,
      provides: {
        accounts: { ...a.provides.accounts, ownerHold: b.ownerHold },
        // The machine's one ssh-agent supervisor, lent to the plugins that keep SSH keys (W3-3b).
        sshAgents: perNeeder(needer => sshAgentsFor(needer.id, folderClaims)),
      },
      subscribers: {
        ...b.subscribers,
        // A ferret that ended takes its SSH key yeses with it (W3-3b); the rest of what ends is half b's.
        'ferrets.changed': async (event: Parameters<NonNullable<typeof b.subscribers>['ferrets.changed']>[0]) => {
          await b.subscribers['ferrets.changed'](event);
          if (event.gone === true || event.state === 'stopped') await a.ssh.ferretEnded(event.ferret);
        },
      },
      hooks: {
        'input.phone-approval:phone': b.hooks['input.phone-approval:phone'],
        'input.secure-copy:copy': b.hooks['input.secure-copy:copy'],
        // The Vault's input card reads saved logins from the account store only through this hook (no route, no tool).
        'input.saved:saved': new AccountsSavedLogins({
          logins: a.core.logins,
          choice: a.core.choice,
          identities: a.core.identities,
          ways: a.core.ways,
          grants: b.grants,
          ...(a.core.vault === undefined ? {} : { vault: a.core.vault }),
        }),
        // The Vault's copy to another machine reaches the account store only through this hook (no route, no tool of Accounts').
        'secrets.clone-parts:accounts': new AccountsClone({
          directory: a.core.logins.accounts,
          ...(a.core.vault === undefined ? {} : { vault: a.core.vault }),
        }),
        'redaction.sources:source': a.masks,
        // Every ferret gets Ferretry's `ssh` first on its PATH (W3-3b).
        'launch.parts': () => [{ id: 'accounts-ssh', item: a.ssh.launchParts }],
        'step-up.stages:add-2fa-key': addTwoFactorKeyStage(a.seeds),
        'step-up.stages:approve-sign-in-rule': b.stepUpStages['approve-sign-in-rule'],
        'step-up.stages:approve-paste-rule': b.stepUpStages['approve-paste-rule'],
      } as Half['hooks'],
    } satisfies Half;
  },
});
