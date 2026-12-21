/**
 * THE SSH KEY HALF OF ACCOUNTS' DAEMON (W3-3b part 2): builds the agent supervisor over Accounts' own `downloads` folder, the
 * owner's key service, a ferret's `ssh` plan, the Ask-first grant and the `ssh` shim a ferret's `PATH` starts with, and answers
 * the `/v1/accounts/…ssh…` routes. The private key is opened in exactly one place, {@link AccountVault.sshPrivateKey}, for the agent
 * loader (`ssh-add -` on stdin), and nothing built here returns it.
 */
import type { LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { AUDIT } from '../contract/policy.ts';
import { type HostKey, hostKeyOfScanLine } from '../contract/routes/index.ts';
import type { SshAgentPolicy, SshAgentPrograms } from '../contract/ssh-agents.ts';
import type { AccountsContext } from './accounts.ts';
import { psAgentProcesses } from './adapters/agent-processes.ts';
import { rootRunFolder, rootSshShimFolder } from './adapters/run-folder.ts';
import type { AccountDefaults } from './lib/account-defaults.ts';
import type { AccountVault } from './lib/account-vault.ts';
import type { LoginDirectory } from './lib/logins.ts';
import { programLocator } from './lib/program-locator.ts';
import { SignInApprovalAsks } from './lib/sign-in-approval/asks.ts';
import { AgentSupervisor } from './lib/ssh-agents/agents.ts';
import { generateEd25519 } from './lib/ssh-agents/openssh.ts';
import { sweepLeftoverAgents } from './lib/ssh-agents/sweep.ts';
import { SshGrantAsksAdapter } from './lib/ssh-keys/asks.ts';
import { SshGrants } from './lib/ssh-keys/grants.ts';
import { SshKeyService, type SshKeyTools, sshAgentKey } from './lib/ssh-keys/service.ts';
import { installSshShim, sshShimLaunchParts } from './lib/ssh-keys/shim.ts';
import { SshUse } from './lib/ssh-keys/use.ts';
import { sshKeyRoutes } from './routes/ssh-keys.ts';

/** How long one `ssh-keygen` or `ssh-keyscan` may take. */
const TOOL_TIMEOUT_MS = 10_000;

const POLICY: SshAgentPolicy = {
  label: 'accounts',
  // No host is pinned for the whole folder: each server has its own `known_hosts`, written when the server is used.
  knownHosts: () => '',
  unavailable: () => new ApiError(503, 'the ssh-agent for this SSH key could not be started', 'ssh_key_unavailable'),
};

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
    bindProgram: (path: string) => kernel.paths.bindProgram(path),
  };
  const locate = (name: string) => programLocator({ name, trustedWith: 'an SSH key' }, locatorPorts);
  const found = { ssh: locate('ssh'), 'ssh-agent': locate('ssh-agent'), 'ssh-add': locate('ssh-add') };
  const keygen = locate('ssh-keygen');
  const keyscan = locate('ssh-keyscan');
  const programs: SshAgentPrograms = async name => (await found[name]()).program;
  const agents = new AgentSupervisor(kernel.spawn, folder, kernel.clock, kernel.log, programs, POLICY);
  kernel.lifecycle.onStop(() => agents.stopAll());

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

  const tools: SshKeyTools = {
    generate: comment => generateEd25519(comment),
    publicKeyOf: async privateKey => {
      // The key goes in on stdin; `/dev/stdin` is the pipe, never a file. A key with a passphrase fails here (empty passphrase tried).
      const run = await kernel.spawn
        .run((await keygen()).program, ['-y', '-P', '', '-f', '/dev/stdin'], {
          sealed: true,
          stdin: privateKey,
          timeout: milliseconds(TOOL_TIMEOUT_MS),
        })
        .catch(() => undefined);
      const line = run?.exitCode === 0 ? run.stdout.trim().split('\n')[0] : undefined;
      return line !== undefined && /^[a-z0-9@.-]+ [A-Za-z0-9+/]+={0,2}(?: .*)?$/u.test(line) ? line : undefined;
    },
    scan: async (host, port) => {
      const run = await kernel.spawn
        .run(
          (await keyscan()).program,
          ['-T', '5', '-t', 'ed25519,ecdsa,rsa', ...(port === undefined ? [] : ['-p', String(port)]), '--', host],
          { sealed: true, timeout: milliseconds(TOOL_TIMEOUT_MS) },
        )
        .catch(() => undefined);
      const keys: HostKey[] = [];
      for (const line of (run?.stdout ?? '').split('\n')) {
        const key = hostKeyOfScanLine(line);
        if (key !== undefined && !keys.some(each => each.type === key.type)) keys.push(key);
      }
      if (keys.length === 0) throw new Error(`${host} showed no host key (is it reachable on that port?)`);
      return keys;
    },
  };

  const keys = new SshKeyService({
    accounts: parts.logins.accounts,
    tools,
    keyChanged: accountKey => agents.stop(sshAgentKey(accountKey)),
    nowIso: () => kernel.clock.now() as string,
  });

  const asks = new SignInApprovalAsks(ctx.needs.asks);
  const grants = new SshGrants({
    asks: new SshGrantAsksAdapter(asks, ctx.needs.asks),
    nowMs: () => kernel.clock.nowMs(),
  });

  const use = new SshUse({
    accounts: parts.logins.accounts,
    switchOf: async id => await parts.defaults.switchOf(id),
    agents: {
      socketFor: async (id, privateKey) => {
        await sweepLeftovers();
        return await agents.socketFor(id, privateKey);
      },
      publicKeyFile: (id, publicKey) => agents.publicKeyFile(id, publicKey),
    },
    privateKey: async id => await parts.vault.sshPrivateKey(id),
    ssh: async () => (await found.ssh()).program,
    grants,
    publish: async (name, text) => {
      await folder.publish(name, text, 0o600);
      return `${folder.path}/${name}`;
    },
    audit: async ({ ferret, account, server }) =>
      void (await ctx.needs.gate.audit({
        event: AUDIT.sshUsed,
        actor: { kind: 'host' },
        outcome: 'succeeded',
        subject: ferret,
        detail: { account, server },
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
    /** A ferret stopped or is gone: its yeses end and its cards close. */
    ferretEnded: async (ferret: string): Promise<void> => await grants.ferretEnded(ferret),
    /** An account (and its key) is gone for good: its agent ends and its files go. */
    release: async (accountKey: string): Promise<void> => await agents.release(sshAgentKey(accountKey)),
  };
}
