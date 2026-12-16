import { milliseconds } from '@ferretry/std';
import { implementDaemon } from '@ferretry/kernel/manifest';
import {
  GIT_ACCOUNT_KEYS,
  GIT_ACCOUNT_TOKENS,
  GitAccountDisconnected,
  GitAccountRetirers,
  GitAccountsConfigFile,
  GitAccountsConfigSchema,
  isGpgKey,
  keptHere,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { FetchGithubHttp } from './adapters/github-http.ts';
import { gitAccountRoutes } from './routes.ts';
import { psAgentProcesses } from './adapters/agent-processes.ts';
import { rootGhShimFolder, rootRunFolder } from './adapters/run-folder.ts';
import { accountLaunchParts } from './features/launch/parts.ts';
import { GpgSigners } from './features/gpg-keys/signer.ts';
import { GpgKeyService } from './features/gpg-keys/service.ts';
import { AgentSupervisor, type RunFolder } from './features/ssh-keys/agents.ts';
import type { AgentProcessTable } from './features/ssh-keys/sweep.ts';
import { GhRunner } from './features/gh-run/gh-runner.ts';
import { ghLocator } from './lib/gh-locator.ts';
import { programLocator } from './lib/program-locator.ts';
import { ghShimLaunchParts } from './features/gh-shim/parts.ts';
import { closeGhConfig, type GhShimFolders, installGhShim } from './features/gh-shim/shim.ts';
import { ghRunRoutes } from './features/gh-run/routes.ts';
import { backupRoutes } from './features/backup/routes.ts';
import { BackupService } from './features/backup/service.ts';
import { keyRoutes } from './features/project-keys/routes.ts';
import { ProjectKeyService } from './features/project-keys/service.ts';
import { MergeConsent } from './features/merge-consent/resolver.ts';
import { MergeClaims } from './features/merge-consent/claims.ts';
import { mergeConsentRoutes } from './features/merge-consent/routes.ts';
import { MergeGrants, type Lineage } from './features/merge-consent/grants.ts';
import { mergeGrantRoutes } from './features/merge-consent/grant-routes.ts';
import { AccountBook } from './lib/accounts.ts';
import { accountForFolder, type CommonDirectory } from './lib/account-for-folder.ts';
import { checkoutCommonDirectory } from './adapters/checkout.ts';
import { AccountLocks } from './lib/account-locks.ts';
import { DeviceFlows } from './lib/device-flow.ts';
import { forgeFor } from './forges/index.ts';
import { GitAccountsService } from './lib/service.ts';
import { TokenConnect } from './lib/token-connect.ts';
import { GitSshCheck } from './features/push-check/check.ts';
import { gitSshRoutes } from './features/push-check/routes.ts';
import type { ProjectId } from '@ferretry/plugin-projects/contract';

/** How long one `gh pr merge` waits for the owner's yes before it answers "still waiting" (the ferret runs it again). */
const MERGE_WAIT_MS = 20_000;

/**
 * Git accounts (daemon half): connects GitHub accounts by device flow and holds each token in its own sealed document.
 * The sealed handle is opened over THIS plugin's state port and given to the account book alone. The SSH keys (B3) have
 * their own sealed document, opened here and given to the key service alone.
 */
export interface GitAccountsOverrides {
  readonly commonDirectory?: CommonDirectory;
  /** A test's own folder for the agents (the kernel's test roots are an in-memory map, which a real ssh-agent cannot bind in). */
  readonly runFolder?: RunFolder;
  /** A test's own process table for the boot sweep: it must never see (or signal) a real process of the machine it runs on. */
  readonly agentProcesses?: AgentProcessTable;
}

export function gitAccountsDaemon(overrides: GitAccountsOverrides = {}) {
  return implementDaemon(manifest, {
    build: ({ needs, uses, kernel, hooks }) => {
      const { projects, ferrets, pulls, asks } = uses;
      const locks = new AccountLocks();
      const book = new AccountBook(
        kernel.state,
        needs.sealed.open(kernel.state, GIT_ACCOUNT_TOKENS),
        () => kernel.clock.now(),
        locks,
      );
      const http = new FetchGithubHttp(kernel.fetch);
      const settings = () => kernel.config.file(GitAccountsConfigFile) ?? GitAccountsConfigSchema.parse({});
      const flows = new DeviceFlows({
        http,
        book,
        clientId: provider => forgeFor(provider).clientId(settings()),
        nowMs: () => kernel.clock.nowMs(),
        after: (ms, fn) => kernel.clock.after(milliseconds(ms), fn),
      });
      // The agents live in this plugin's own `downloads` folder: the same path on every run (a ferret outlives a restart).
      const runFolder = overrides.runFolder ?? rootRunFolder(kernel.roots.root('downloads'));
      // `gh` (a token), `ssh-agent` and `ssh-add` (the PRIVATE KEY on stdin) are found the same way: outside the state home, absolute.
      const locatorPorts = {
        home: () => kernel.paths.home(),
        daemonPath: () => kernel.hostFacts.launchGuard().searchPath,
        which: (name: string, options: { readonly directories: readonly string[] }) =>
          kernel.paths.which(name, options),
        stateHomeHolding: (path: string) => kernel.paths.stateHomeHolding(path),
        bindProgram: (path: string) => kernel.paths.bindProgram(path),
      };
      const sshPrograms = {
        ssh: programLocator({ name: 'ssh', trustedWith: 'a project Git connection' }, locatorPorts),
        'ssh-agent': programLocator({ name: 'ssh-agent', trustedWith: 'an account key' }, locatorPorts),
        'ssh-add': programLocator({ name: 'ssh-add', trustedWith: 'an account key' }, locatorPorts),
      };
      const commonDirectory =
        overrides.commonDirectory ??
        checkoutCommonDirectory(
          kernel.spawn,
          programLocator({ name: 'git', trustedWith: 'checkout identity' }, locatorPorts),
          async path => {
            const result = await kernel.paths.checkDirectory(path);
            return result.ok ? result.value.realPath : undefined;
          },
        );
      // GnuPG receives public packets only. Private packets stay in the daemon's memory signer.
      const gnupg = new GpgSigners(kernel.spawn, runFolder, kernel.log, kernel.clock, {
        gpg: programLocator({ name: 'gpg', trustedWith: 'an account key' }, locatorPorts),
        curl: programLocator({ name: 'curl', trustedWith: 'a signing payload' }, locatorPorts),
      });
      // A daemon that died uncleanly left its agents running: the first start (and the warm below) ends this daemon's own.
      const agents = new AgentSupervisor(
        kernel.spawn,
        runFolder,
        kernel.clock,
        kernel.log,
        async name => (await sshPrograms[name]()).program,
        {
          table: overrides.agentProcesses ?? psAgentProcesses(kernel.spawn),
          uid: process.getuid?.() ?? -1,
          self: process.pid,
        },
      );
      kernel.lifecycle.onStop(() => agents.stopAll());
      kernel.lifecycle.onStop(() => gnupg.stopAll());
      // Bind the canonical system-managed client, never a pane-writable executable found on PATH.
      const client = programLocator(
        { name: kernel.identity.binaries.client, trustedWith: "a ferret's session" },
        locatorPorts,
      );
      const shimFolder = overrides.runFolder ?? rootGhShimFolder(kernel.roots);
      // Repair before each launch. Only overlapping installs share a promise; a completed install is never cached.
      let shim: Promise<GhShimFolders | undefined> | undefined;
      const shimFolders = (): Promise<GhShimFolders | undefined> => {
        shim ??= client()
          .then(async found => {
            const pinned = await kernel.paths.bindProgram(found.program);
            if (pinned === undefined) throw new Error('GitHub client unavailable');
            return await installGhShim(shimFolder, pinned);
          })
          .catch(() => {
            kernel.log.warn('git-accounts: GitHub client unavailable; ferret launch will be refused');
            return undefined;
          })
          .finally(() => {
            shim = undefined;
          });
        return shim;
      };
      void shimFolders();
      // Late-bound: the key services ask the account service (for the API on an account's behalf), which in turn tells
      // them when an account goes. Neither holds a token.
      const keys: { service?: ProjectKeyService; gpg?: GpgKeyService } = {};
      const service = new GitAccountsService(
        book,
        http,
        kernel.spawn,
        kernel.scratch,
        id => kernel.events.publish(GitAccountDisconnected, { id }),
        async id => {
          const results = await Promise.allSettled([keys.service?.detachAccount(id), keys.gpg?.forgetLocked(id)]);
          const failure = results.find(result => result.status === 'rejected');
          if (failure?.status === 'rejected') throw failure.reason;
          const detached = results[0];
          const keysLeft =
            detached?.status === 'fulfilled' ? ((detached.value as readonly string[] | undefined) ?? []) : [];
          // P16: what other plugins made on GitHub with this token (webhooks) comes down NOW, while the token exists.
          const takenDown = await Promise.allSettled(
            hooks.contributions(GitAccountRetirers).map(async contribution => await contribution.item.retire(id)),
          );
          const hooksLeft = takenDown.flatMap(result => (result.status === 'fulfilled' ? result.value : []));
          return [...keysLeft, ...hooksLeft];
        },
        // The `gh` that gets a token is the real one: never a file in the state home, even if the daemon's own PATH names the shim folder.
        ghLocator(locatorPorts),
        (id, work) => locks.run(id, work),
      );
      const tokens = new TokenConnect({
        http,
        book,
        accepted: id => service.accepted(id),
      });
      // One sealed document and one handle for both kinds of key: two handles over one file would race each other's writes.
      const sealedKeys = needs.sealed.open(kernel.state, GIT_ACCOUNT_KEYS);
      const keyService = new ProjectKeyService({
        state: kernel.state,
        sealed: sealedKeys,
        agents,
        locks,
        accounts: service,
        // Projects off or not bound yet: undefined, and nothing is made or removed on a list that was never read.
        projects: async () => {
          try {
            return await projects.current()?.list();
          } catch {
            return undefined;
          }
        },
        machineName: () => kernel.identity.daemonName,
        now: () => kernel.clock.now(),
        log: kernel.log,
        audit: async draft => await needs.gate.audit(draft),
      });
      keys.service = keyService;
      const gpgService = new GpgKeyService(
        service,
        sealedKeys,
        gnupg,
        () => kernel.identity.daemonName,
        (id, work) => locks.run(id, work),
      );
      keys.gpg = gpgService;
      // The owner's per-session merge grants (point 21): given to a lead only, and only while its session is live.
      const lineage = async (ferret: string): Promise<Lineage> => {
        const found = await ferrets.current()?.get(ferret as never);
        if (found === undefined) return { kind: 'unknown' };
        if (found.parent === undefined) return { kind: 'lead' };
        const lead = await ferrets.current()?.get(found.parent as never);
        return { kind: 'helper', lead: lead?.name ?? found.parent };
      };
      const grants = new MergeGrants({
        state: kernel.state,
        lineage,
        // The live list leaves out an archived ferret; a Ferrets that is off or cannot answer is "not live", never a yes.
        live: async ferret =>
          (
            (await ferrets
              .current()
              ?.list()
              .catch(() => undefined)) ?? []
          ).some(each => each.id === ferret),
        now: () => kernel.clock.now(),
      });
      // Whether a ferret may merge (owner, Q4; point 21): a lead the owner granted for its session, or the owner's yes to this one merge.
      // The project's `always` and CLAUDE.md lines are shown as standing consent, never allowed by themselves.
      const consent = new MergeConsent({
        state: kernel.state,
        lineage,
        grants,
        claim: (target, ask) => new MergeClaims(kernel.state).claim(target, ask),
        setting: async project => (await projects.current()?.mergeConsent(project as ProjectId)) ?? 'ask',
        api: (account, call) => service.api(account, call),
        asks: () => asks.current(),
        nowMs: () => kernel.clock.nowMs(),
        waitMs: MERGE_WAIT_MS,
        sleep: ms => new Promise<void>(done => kernel.clock.after(milliseconds(ms), done)),
        after: (ms, fn) => void kernel.clock.after(milliseconds(ms), fn),
      });
      // The agenda is bound after this build: join it as soon as it is there, so a merge question closes at its deadline
      // and a late yes is refused even when nobody has run a merge since this daemon started.
      const attachConsent = (left: number): void => {
        const later = (): void => {
          if (left > 0 && !kernel.lifecycle.stopping())
            kernel.clock.after(milliseconds(1_000), () => attachConsent(left - 1));
        };
        // Not there yet (or still building): look again in a second.
        void Promise.resolve()
          .then(() => consent.attach())
          .then(joined => (joined ? undefined : later()))
          .catch(later);
      };
      attachConsent(120);
      const gh = new GhRunner({
        commonDirectory,
        accounts: service,
        consent,
        poke: async request => await pulls.current()?.poke(request),
        help: args => service.help(args),
        projects: async () => (await projects.current()?.list()) ?? [],
        workFolder: async ferret => (await ferrets.current()?.workFolder(ferret as never))?.folder,
        audit: async draft => await needs.gate.audit(draft),
      });
      const ssh = new GitSshCheck({
        commonDirectory,
        accounts: service,
        projects: async () => (await projects.current()?.list()) ?? [],
        workFolder: async ferret => (await ferrets.current()?.workFolder(ferret as never))?.folder,
        kit: (account, project) => keyService.launchKit(account, project),
        ssh: async () => (await sshPrograms.ssh()).program,
        poke: async request => await pulls.current()?.poke(request),
      });
      // The optional backup of project settings (owner Q6): a person's switch, then one commit a minute after the last change.
      const backup = new BackupService({
        accounts: service,
        projects: () => projects.current(),
        state: kernel.state,
        after: (delay, fn) => kernel.clock.after(milliseconds(delay), fn),
        now: () => kernel.clock.now(),
        home: () => kernel.paths.home(),
        folderExists: async path => (await kernel.paths.checkDirectory(path)).ok,
        log: kernel.log,
      });
      // A ferret that was started before this daemon was keeps its socket path: bring each agent back at it. Run once the
      // ports are bound (`beforeListen`, not awaited: it talks to the host), because the keys follow the project list.
      const boot = async (): Promise<void> => {
        const accounts = await service.list();
        const gpgOwn = accounts.filter(account => isGpgKey(account.keys.signing) && keptHere(account.keys.signing));
        // Leftover agents first, so a warmed agent never meets (or is mistaken for) one an earlier run left behind.
        await agents.sweepLeftovers();
        await keyService.warm();
        await gpgService.warm(
          gpgOwn.map(account => account.id),
          account => kernel.log.warn('git-accounts: an account GPG key was not brought back at boot', { account }),
        );
      };
      // Any change to what the keys follow runs the one rule again (`ProjectKeyService.reconcile`).
      const reconcile = () => {
        void keyService.reconcile();
      };
      return {
        routes: {
          ...gitAccountRoutes(
            flows,
            service,
            tokens,
            async draft => await needs.gate.audit(draft),
            id => {
              service.accepted(id);
              reconcile();
            },
          ),
          ...keyRoutes(keyService, gpgService),
          ...backupRoutes(backup, async draft => await needs.gate.audit(draft)),
          ...ghRunRoutes(gh),
          ...gitSshRoutes(ssh),
          ...mergeGrantRoutes({
            grants,
            resolve: async reference => (await ferrets.current()?.resolve(reference)) ?? { kind: 'unknown' },
            projectOf: async ferret => {
              const folder = (await ferrets.current()?.workFolder(ferret as never))?.folder;
              if (folder === undefined) return undefined;
              const found = await accountForFolder(
                folder,
                (await projects.current()?.list()) ?? [],
                () => true,
                commonDirectory,
              );
              return found?.project;
            },
            projectExists: async id => (await projects.current()?.find(id as ProjectId)) !== undefined,
          }),
          ...mergeConsentRoutes({
            consent,
            find: async id => await projects.current()?.find(id as ProjectId),
            accountExists: async id => (await service.list()).some(account => account.id === id),
          }),
        },
        hooks: {
          // A ferret in a project linked to an account pushes and signs as it (r9 B4); every ferret gets Ferretry's `gh` (B10).
          'launch.parts': () => [
            {
              id: 'git-accounts',
              item: accountLaunchParts({
                commonDirectory,
                projects: async () => (await projects.current()?.list()) ?? [],
                accounts: () => service.list(),
                kit: (account, project) => keyService.launchKit(account, project),
                gpg: account => gpgService.launchKit(account),
                sshHelper: async () => {
                  const folders = await shimFolders();
                  return folders === undefined ? undefined : `${folders.shims}/git-ssh`;
                },
              }),
            },
            {
              id: 'git-accounts-gh',
              item: ghShimLaunchParts(
                shimFolders,
                async folder => {
                  const linked = await accountForFolder(
                    folder,
                    (await projects.current()?.list()) ?? [],
                    () => true,
                    commonDirectory,
                  );
                  return linked !== undefined;
                },
                () => closeGhConfig(shimFolder),
              ),
            },
          ],
        },
        // The keys follow the projects: a project made, removed or given another account, and an account (re)connected.
        subscribers: {
          'projects.registered': () => {
            reconcile();
            backup.changed();
          },
          'projects.removed': payload => {
            reconcile();
            void backup.projectRemoved((payload as { id: string }).id);
          },
          'projects.accounts-changed': () => {
            reconcile();
            backup.changed();
          },
          'projects.changed': () => backup.changed(),
          // A session that left memory for good (archived, removed) takes its merge grant with it (point 21).
          'ferrets.changed': payload => {
            const change = payload as { ferret: string; gone?: true };
            if (change.gone === true) void grants.forget(change.ferret).catch(() => undefined);
          },
          'git-accounts.removed': payload => void backup.accountGone((payload as { id: string }).id),
        },
        beforeListen: async () => {
          // A change made while the daemon was off is caught up a minute after it starts.
          backup.changed();
          void boot().catch(() => kernel.log.warn('git-accounts: the project keys were not brought back at boot'));
        },
        provides: {
          gitAccounts: {
            list: () => service.list(),
            api: (account, call) => service.api(account, call),
            jobLog: (account, job, options) => service.jobLog(account, job, options),
            run: (account, spec) => service.run(account, spec),
            mergePull: (account, merge) => service.mergePull(account, merge),
            recordKeys: (account, keys) => service.recordKeys(account, keys),
            agentSocket: (account, project) => keyService.agentSocket(account, project),
            knownHostsFile: () => agents.knownHostsFile(),
          },
        },
      };
    },
  });
}

export default gitAccountsDaemon();
