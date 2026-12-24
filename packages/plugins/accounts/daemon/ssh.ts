/**
 * THE SSH KEY HALF OF ACCOUNTS' DAEMON (W3-3b part 2): builds the agent supervisor over Accounts' own `downloads` folder, the
 * owner's key service, a ferret's `ssh` plan, the Ask-first grant and the `ssh` shim a ferret's `PATH` starts with, and answers
 * the `/v1/accounts/…ssh…` routes. The private key is opened in exactly one place, {@link AccountVault.sshPrivateKey}, for the agent
 * loader (the verified agent descriptor), and nothing built here returns it.
 */
import type { LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { AUDIT } from '../contract/policy.ts';
import type { AccountsContext } from './accounts.ts';
import { psAgentProcesses } from './adapters/agent-processes.ts';
import { rootRunFolder, rootSshShimFolder } from './adapters/run-folder.ts';
import { ferretNameOf } from './adapters/pending-reads.ts';
import { sshKeyTools } from './adapters/ssh-tools.ts';
import type { AccountDefaults } from './lib/account-defaults.ts';
import type { AccountVault } from './lib/account-vault.ts';
import type { LoginDirectory } from './lib/logins.ts';
import { programLocator } from './lib/program-locator.ts';
import { SignInApprovalAsks } from './lib/sign-in-approval/asks.ts';
import { GrantAgents } from './lib/ssh-keys/grant-agents.ts';
import { createGrantFolder, loadGrantKey } from './adapters/ssh-grant-agent.ts';
import { sweepLeftoverAgents } from './lib/ssh-agents/sweep.ts';
import { SshGrantAsksAdapter } from './lib/ssh-keys/asks.ts';
import { SshGrants } from './lib/ssh-keys/grants.ts';
import { SshKeyService } from './lib/ssh-keys/service.ts';
import { installSshShim, sshShimLaunchParts } from './lib/ssh-keys/shim.ts';
import { SshUse } from './lib/ssh-keys/use.ts';
import { sshKeyRoutes } from './routes/ssh-keys.ts';

export function buildSsh(
  ctx: AccountsContext,
  parts: { readonly logins: LoginDirectory; readonly vault: AccountVault; readonly defaults: AccountDefaults },
) {
  const { kernel } = ctx;
  const folder = rootRunFolder(kernel.roots.root('downloads'));
  const locatorPorts = {
    home: () => kernel.paths.home(),
    daemonPath: () => kernel.hostFacts.launchGuard().searchPath,
    which: (name: string, options: { readonly directories: readonly string[] }) => kernel.paths.which(name, options),
    stateHomeHolding: (path: string) => kernel.paths.stateHomeHolding(path),
    bindProgram: kernel.paths.bindProgram.bind(kernel.paths),
  };
  const locate = (name: string) => programLocator({ name, trustedWith: 'an SSH key' }, locatorPorts);
  const found = { ssh: locate('ssh'), 'ssh-agent': locate('ssh-agent'), 'ssh-add': locate('ssh-add') };
  const keygen = locate('ssh-keygen');
  const keyscan = locate('ssh-keyscan');
  // An agent a daemon that died uncleanly left behind is ended once, before the first one starts.
  const processes = psAgentProcesses(kernel.spawn);
  let swept: Promise<unknown> | undefined;
  const sweepLeftovers = (): Promise<unknown> =>
    (swept ??= sweepLeftoverAgents({
      leftovers: { table: processes, uid: process.getuid?.() ?? -1, self: process.pid },
      folder: folder.path,
      remove: async name => await folder.remove(name),
      clock: kernel.clock,
      log: kernel.log,
    }));
  kernel.jobs.add({
    id: 'accounts.ssh-sweep',
    schedule: { onceAfterStart: true },
    run: async () => void (await sweepLeftovers()),
  });

  const tools = sshKeyTools(kernel.spawn, { keygen, keyscan });

  const asks = new SignInApprovalAsks(ctx.needs.asks, ferretNameOf(ctx.uses.ferrets));
  let reloading = false;
  let never = new Set<string>();
  const grants = new SshGrants({
    asks: new SshGrantAsksAdapter(asks, ctx.needs.asks),
    nowMs: () => kernel.clock.nowMs(),
    allowed: account => !reloading && !never.has(account),
  });

  let markerKnown: Promise<boolean> | undefined;
  const agents = new GrantAgents({
    spawn: kernel.spawn,
    program: async () => (await found['ssh-agent']()).program,
    createFolder: async () => {
      await sweepLeftovers();
      return await createGrantFolder(folder.path);
    },
    load: loadGrantKey,
    clock: kernel.clock,
    isLive: lease => grants.isLive(lease),
    invalidate: lease => grants.invalidate(lease),
    markerKnown: () =>
      (markerKnown ??= found['ssh-agent']()
        .then(async located => {
          const result = await kernel.spawn.run(located.program, ['-V'], { sealed: true });
          return (
            result.exitCode === 0 &&
            /^OpenSSH_(?:8\.9|9\.[0-9]+|10\.[0-9]+)(?:p[0-9]+)?(?:,|\s)/u.test(result.stdout + result.stderr)
          );
        })
        .catch(() => false)),
    audit: async event => {
      const { kind, ferret, account, server, ...detail } = event;
      await ctx.needs.gate.audit({
        event:
          kind === 'started'
            ? AUDIT.sshAgentStarted
            : kind === 'ended'
              ? AUDIT.sshAgentEnded
              : kind === 'unconfirmed'
                ? AUDIT.sshAgentExitUnconfirmed
                : AUDIT.sshAgentRefused,
        actor: { kind: 'host' },
        outcome: kind === 'refused' || kind === 'unconfirmed' ? 'refused' : 'succeeded',
        subject: ferret,
        detail: { account, server, ferret, ...detail },
      });
    },
  });
  kernel.lifecycle.onStop(() => agents.stopAll());
  const endAccount = async (id: string, reason: string) => {
    await Promise.all([grants.accountEnded(id), agents.accountEnded(id, reason)]);
  };
  const keys = new SshKeyService({
    accounts: parts.logins.accounts,
    tools,
    keyChanged: async key => {
      const account = (await parts.logins.accounts.sshAccounts()).find(each => each.key === key);
      if (account !== undefined) await endAccount(account.id, 'key-or-server-changed');
    },
    nowIso: () => kernel.clock.now() as string,
  });
  const use = new SshUse({
    accounts: parts.logins.accounts,
    switchOf: async id => await parts.defaults.switchOf(id),
    agents,
    privateKey: async id => await parts.vault.sshPrivateKey(id),
    ssh: async () => (await found.ssh()).program,
    grants,
    audit: async ({ ferret, account, server }) =>
      void (await ctx.needs.gate.audit({
        event: AUDIT.sshPlanIssued,
        actor: { kind: 'host' },
        outcome: 'succeeded',
        subject: ferret,
        detail: { account, server, ferret },
      })),
  });

  // The `ssh` shim: written (and repaired) on every launch; the client it runs is the installed, bound `fy`.
  const shimFolder = rootSshShimFolder(kernel.roots);
  const client = programLocator(
    { name: kernel.identity.binaries.client, trustedWith: "a ferret's session" },
    locatorPorts,
  );
  let installing: Promise<string | undefined> | undefined;
  const shimFolders = (): Promise<string | undefined> => {
    installing ??= client()
      .then(async located => {
        const bound = await kernel.paths.bindProgram(located.program);
        return bound === undefined ? undefined : await installSshShim(shimFolder, bound);
      })
      .catch(() => {
        kernel.log.warn('accounts: the ssh shim could not be installed; ferrets keep plain ssh');
        return undefined;
      })
      .finally(() => {
        installing = undefined;
      });
    return installing;
  };
  void shimFolders();
  const launchParts: LaunchPartSource = sshShimLaunchParts(shimFolders);

  return {
    routes: sshKeyRoutes({ keys, use, grants }),
    launchParts,
    beginReload: (): void => {
      reloading = true;
    },
    endReload: (accounts: readonly string[]): void => {
      never = new Set(accounts);
      reloading = false;
    },
    prepareNever: async (accounts: readonly string[]): Promise<void> => {
      never = new Set(accounts);
      for (const account of accounts) void grants.accountEnded(account).catch(() => undefined);
      const results = await Promise.allSettled(accounts.map(account => agents.prepareAccountEnd(account)));
      if (results.some(result => result.status === 'rejected'))
        throw new Error('SSH account retirement was not confirmed');
    },
    auditUnconfirmed: (accounts: readonly string[]): void => {
      for (const account of accounts) agents.auditUnconfirmed(account);
    },
    /** A ferret stopped or is gone: its yeses end and its cards close. */
    ferretEnded: async (ferret: string): Promise<void> => {
      await Promise.all([grants.ferretEnded(ferret), agents.ferretEnded(ferret)]);
    },
    /** An account (and its key) is gone for good: its agent ends and its files go. */
    release: async (account: string): Promise<void> => await endAccount(account, 'deleted'),
    archived: async (account: string): Promise<void> => await endAccount(account, 'archived'),
    switchChanged: async (account: string): Promise<void> => await endAccount(account, 'switch-changed'),
    renamed: async (account: string): Promise<void> => await endAccount(account, 'renamed'),
  };
}
