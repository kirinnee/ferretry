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
import type { GitAccount } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { FetchGithubHttp } from './adapters/github-http.ts';
import { ghLookFrom, ghRulesFrom } from './lib/gh-rules.ts';
import { gitAccountRoutes } from './routes.ts';
import { gitAccountsProvides } from './provides.ts';
import { SigningAgents, type listenSigningAgent } from './adapters/signing-agent.ts';
import { personGit } from './adapters/push-rules.ts';
import { rootGhShimFolder, rootRunFolder, rootSettingsFolder } from './adapters/run-folder.ts';
import { accountLaunchParts } from './features/launch/parts.ts';
import type { GpgListen } from './adapters/gpg-socket.ts';
import { SignedOutNotices } from './features/signed-out/notices.ts';
import { signInParts } from './lib/sign-in-parts.ts';
import { GpgSigners } from './features/gpg-keys/signer.ts';
import { GpgKeyService } from './features/gpg-keys/service.ts';
import { BorrowedAgents, gitAgentPolicy } from './lib/key-agents.ts';
import type { RunFolder } from '@ferretry/plugin-accounts/contract';
import { psAgentProcesses } from './adapters/agent-processes.ts';
import type { AgentProcessTable } from './features/ssh-keys/sweep.ts';
import { AskPasses } from './features/gh-ask/passes.ts';
import { GhRunner } from './features/gh-run/gh-runner.ts';
import { mergeOrderVia } from './features/gh-run/merge-order.ts';
import { hostGh } from './features/own-gh/wire.ts';
import { programLocator } from './lib/program-locator.ts';
import { closeGhConfig, type GhShimFolders, installGhShim } from './features/gh-shim/shim.ts';
import { ghRoutes } from './features/gh-run/routes.ts';
import { backupRoutes } from './features/backup/routes.ts';
import { repositoryAndCopyRoutes } from './features/copy/wire.ts';
import { repositoryService } from './features/repositories/wire.ts';
import { BackupService } from './features/backup/service.ts';
import { keyRoutes } from './features/project-keys/routes.ts';
import { ProjectKeyService } from './features/project-keys/service.ts';
import { pushOverwrites } from './adapters/ancestry.ts';
import { mergeConsentRoutes } from './features/merge-consent/routes.ts';
import { bootGitAccounts } from './lib/boot.ts';
import { machinePorts, mergeWiring } from './features/merge-consent/wiring.ts';
import { AccountBook } from './lib/accounts.ts';
import { type CommonDirectory, folderWantsGithub } from './lib/account-for-folder.ts';
import { checkoutCommonDirectory } from './adapters/checkout.ts';
import { closedPushSettings } from './features/launch/closed-push-settings.ts';
import { FerretSettings, type SettingsFolder } from './features/launch/ferret-settings.ts';
import { gitSettingsRenewal } from './features/launch/renewal.ts';
import { signingPrograms } from './features/launch/signing-programs.ts';
import { AccountLocks } from './lib/account-locks.ts';
import { GitAccountsService } from './lib/service.ts';
import { TokenConnect } from './lib/token-connect.ts';
import { gitAccountsView } from './lib/accounts-view.ts';
import { GitSshCheck } from './features/push-check/check.ts';
import { PushPasses } from './features/push-check/passes.ts';
import { defaultBranchReader } from './features/push-check/default-branch.ts';
import { gitSshRoutes } from './features/push-check/routes.ts';
import { type ProjectId, resolvedHome } from '@ferretry/plugin-projects/contract';

/**
 * Git accounts (daemon half): connects GitHub accounts by device flow and holds each token in its own sealed document.
 * The sealed handle is opened over THIS plugin's state port and given to the account book alone. The SSH keys (B3) have
 * their own sealed document, opened here and given to the key service alone.
 */
export interface GitAccountsOverrides {
  readonly commonDirectory?: CommonDirectory;
  /** A test's own folder for the agents (the kernel's test roots are an in-memory map, which a real ssh-agent cannot bind in). */
  readonly runFolder?: RunFolder;
  /** A test's own folder for the ferrets' Git settings, for the same reason. */
  readonly settingsFolder?: SettingsFolder;
  /** A test's own process table for the boot sweep: it must never see (or signal) a real process of the machine it runs on. */
  readonly agentProcesses?: AgentProcessTable;
  /** A test's hook on the boot that brings the project keys back (it is not awaited by the host): called once per build with that run's boot. */
  readonly booted?: (done: Promise<void>) => void;
  /** A test's own listeners for the two Unix sockets (signing-only agent, GnuPG signer): a unit test binds no real socket. */
  readonly listenSigning?: typeof listenSigningAgent;
  readonly listenGpg?: GpgListen;
  readonly ghRelease?: Parameters<typeof hostGh>[3]; // a test's own small release of `gh`
}

export function gitAccountsDaemon(overrides: GitAccountsOverrides = {}) {
  return implementDaemon(manifest, {
    build: ({ needs, uses, kernel, hooks }) => {
      const { projects, ferrets, pulls, asks, board, loops, sshAgents, access } = uses;
      const locks = new AccountLocks();
      const book = new AccountBook(
        kernel.state,
        needs.sealed.open(kernel.state, GIT_ACCOUNT_TOKENS),
        () => kernel.clock.now(),
        locks,
      );
      const http = new FetchGithubHttp(kernel.fetch, async () => await kernel.clock.sleep(milliseconds(0)));
      const settings = () => kernel.config.file(GitAccountsConfigFile) ?? GitAccountsConfigSchema.parse({});
      const { flows, renewal, after } = signInParts({ http, book, kernel, settings });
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
      const git = programLocator({ name: 'git', trustedWith: 'checkout identity' }, locatorPorts);
      const commonDirectory =
        overrides.commonDirectory ??
        checkoutCommonDirectory(kernel.spawn, git, async path => {
          const result = await kernel.paths.checkDirectory(path);
          return result.ok ? result.value.realPath : undefined;
        });
      // GnuPG receives public packets only. Private packets stay in the daemon's memory signer.
      const gnupg = new GpgSigners(
        kernel.spawn,
        runFolder,
        kernel.log,
        kernel.clock,
        {
          gpg: programLocator({ name: 'gpg', trustedWith: 'an account key' }, locatorPorts),
          curl: programLocator({ name: 'curl', trustedWith: 'a signing payload' }, locatorPorts),
        },
        overrides.listenGpg,
      );
      // A daemon that died uncleanly left its agents running: the first start (and the warm below) ends this daemon's own.
      const agents = new BorrowedAgents({
        lend: () => sshAgents.current(),
        spawn: kernel.spawn,
        clock: kernel.clock,
        log: kernel.log,
        folder: runFolder,
        programs: async name => (await sshPrograms[name]()).program,
        policy: gitAgentPolicy,
        processes: overrides.agentProcesses ?? psAgentProcesses(kernel.spawn),
        uid: process.getuid?.() ?? -1,
        self: process.pid,
      });
      kernel.lifecycle.onStop(() => agents.stopAll());
      const signing = new SigningAgents(runFolder, stop => kernel.lifecycle.onStop(stop), overrides.listenSigning); // the ferret's signing-only agent socket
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
      const passes = new AskPasses();
      const ghProgram = hostGh(kernel, locatorPorts, projects, overrides.ghRelease); // the computer's own `gh`, else the one we bring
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
        // The `gh` that gets a token: never the shim, even if the daemon's own PATH names its folder.
        ghProgram.program,
        (id, work) => locks.run(id, work),
        () => ghRulesFrom(kernel.config),
        passes,
        after,
        renewal,
      );
      const signedOut = new SignedOutNotices({
        asks: () => asks.current(),
        book,
        now: () => kernel.clock.now(),
        warn: message => kernel.log.warn(message),
      });
      service.watchSignIn((id, refused) => void signedOut.changed(id, refused));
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
        signingSocket: (account, project, real) => signing.socketFor(account, project, real),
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
      const folderDeps = {
        commonDirectory,
        home: () => resolvedHome(kernel.paths),
        accounts: service,
        projects: async () => (await projects.current()?.list()) ?? [],
        workFolder: async (ferret: string) => (await ferrets.current()?.workFolder(ferret as never))?.folder,
      };
      const closedPushes = closedPushSettings(shimFolder, async () => projects.current()?.list(), kernel, git);
      const sshHelper = async () => {
        const folders = await shimFolders();
        return folders === undefined ? undefined : `${folders.shims}/git-ssh`;
      };
      // Each ferret's own Git settings: written at its start, and again while it runs whenever the answer for its folder changes.
      const settingsFolder = overrides.settingsFolder ?? rootSettingsFolder(kernel.roots);
      const ferretSettings = new FerretSettings({
        folder: settingsFolder,
        tools: async () => {
          const helper = await sshHelper();
          return helper === undefined
            ? undefined
            : { sshHelper: helper, refuseToSign: helper.replace(/git-ssh$/u, 'git-refuse-to-sign') };
        },
        person: personGit(kernel.spawn, git, () => kernel.paths.home()),
        log: kernel.log,
      });
      const launchDeps = {
        ...folderDeps,
        accounts: () => service.list(),
        kit: (account: GitAccount['id'], project: string) => keyService.launchKit(account, project),
        gpg: (account: GitAccount['id']) => gpgService.launchKit(account),
        closedPushes,
        signingAgent: (account: GitAccount['id'], project: string, real: string) =>
          signing.socketFor(account, project, real),
        signingProgram: signingPrograms(runFolder),
        sshHelper,
      };
      const renewSettings = gitSettingsRenewal({
        ...launchDeps,
        projects: async () => projects.current()?.list(),
        settings: ferretSettings,
        ferrets: async () => ((await ferrets.current()?.list({ live: true })) ?? []).map(each => each.id),
        workFolder: folderDeps.workFolder,
        log: kernel.log,
      });
      // A ferret merges (owner, Q4; D18): never a helper; a lead on its topic grant, else the owner's yes. The judge's pass is no condition.
      const overwrites = pushOverwrites(kernel.spawn, git, folderDeps.workFolder);
      const merge = mergeWiring({
        ...machinePorts(kernel, needs.gate, access),
        overwrites,
        ferrets: () => ferrets.current(),
        projects: () => projects.current(),
        asks: () => asks.current(),
        board: () => board.current(),
        loops: () => loops.current(),
        api: (account, call) => service.api(account, call),
        passes,
      });
      const { consent, asking } = merge;
      const gh = new GhRunner({
        ...folderDeps,
        rules: () => ghRulesFrom(kernel.config),
        consent,
        asking,
        poke: async request => await pulls.current()?.poke(request),
        // Pulls is the one reader of the board's waits; without it a Board that is there is "unknown", never "free".
        mergeOrder: mergeOrderVia({ pulls: () => pulls.current(), board: () => board.current() }),
        help: args => service.help(args),
        holdsSecret: async text => await kernel.redaction.read(async scope => scope.text(text) !== text),
        audit: async draft => await needs.gate.audit(draft),
      });
      const ssh = new GitSshCheck({
        ...folderDeps,
        kit: (account, project) => keyService.launchKit(account, project),
        ssh: async () => (await sshPrograms.ssh()).program,
        decidePush: async push => await consent.decidePush(push),
        audit: async draft => await needs.gate.audit(draft),
        defaultBranch: defaultBranchReader(service, kernel.clock),
        passes: new PushPasses(() => kernel.clock.nowMs()),
        overwrites,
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
      const repositories = repositoryService(service, kernel.clock); // the repositories an account may see; memory only
      // A ferret that was started before this daemon was keeps its socket path: bring each agent back at it, once the ports are bound (`beforeListen`, not awaited: it talks to the host), because the keys follow the project list.
      // Any change to what the keys follow runs the one rule again (`ProjectKeyService.reconcile`).
      // The settings of the ferrets that run come after the keys: a file then names a key that is there.
      const reconcile = () => {
        void keyService.reconcile().then(renewSettings);
      };
      const projectsMoved = () => {
        reconcile();
        backup.changed();
        void closedPushes();
        void ghProgram.needed();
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
          ...repositoryAndCopyRoutes(repositories, kernel, service, keyService, projects, needs.gate),
          ...ghRoutes(gh, kernel.config),
          ...ghProgram.routes,
          ...gitSshRoutes(ssh),
          ...merge.routes,
          ...mergeConsentRoutes({
            consent,
            find: async id => await projects.current()?.find(id as ProjectId),
            accountExists: async id => (await service.list()).some(account => account.id === id),
          }),
        },
        hooks: {
          // Accounts draws each connected account's public facts (W4-5): ids, scopes, public key lines; never a token or a key.
          'accounts.git-view:git': gitAccountsView({
            accounts: () => service.list(),
            projectKeys: async () => (await keyService.read()).keys,
          }),
          'ferret.changed': payload => {
            if (payload.change === 'removed') void ferretSettings.removed(payload.ferret);
            return asking.changed(payload);
          },
          // A ferret in a project linked to an account pushes and signs as it (r9 B4); every ferret gets Ferretry's `gh` (B10).
          'launch.parts': () => [
            {
              id: 'git-accounts',
              item: accountLaunchParts({ ...launchDeps, settings: ferretSettings }),
            },
            {
              id: 'git-accounts-gh',
              item: ghProgram.launchParts(shimFolders, folderWantsGithub(folderDeps), () =>
                closeGhConfig(shimFolder, kernel.log),
              ),
            },
          ],
        },
        // The keys follow the projects: a project made, removed or given another account, and an account (re)connected.
        subscribers: {
          'projects.registered': projectsMoved,
          'projects.removed': payload => {
            reconcile();
            void backup.projectRemoved((payload as { id: string }).id);
          },
          'projects.accounts-changed': projectsMoved,
          'projects.changed': projectsMoved,
          'git-accounts.removed': payload => {
            void signedOut.reconcile();
            reconcile();
            void backup.accountGone((payload as { id: string }).id);
            repositories.drop((payload as { id: string }).id as never);
          },
        },
        beforeListen: async () => {
          // A change made while the daemon was off is caught up a minute after it starts.
          backup.changed();
          void ghProgram.needed();
          // Always started (the test hook only watches it). What GitHub last refused is known before the accounts are listed: a recorded sign-out stands, and its notice
          // matches the books. A failure here is said and never stops the keys coming back.
          const signIn = service
            .restore()
            .then(() => signedOut.reconcile())
            .catch(() => kernel.log.warn('git-accounts: the recorded sign-outs were not brought back at boot'));
          const booting = bootGitAccounts({
            gpgAccounts: async () => {
              await signIn;
              return (await service.list())
                .filter(account => isGpgKey(account.keys.signing) && keptHere(account.keys.signing))
                .map(account => account.id);
            },
            sweepLeftovers: () => agents.sweepLeftovers(),
            warmKeys: () => keyService.warm(),
            warmGpg: (ids, failed) => gpgService.warm(ids, failed),
            warn: (message, context) => kernel.log.warn(message, context),
          });
          // What changed while the daemon was off, once the keys are back.
          void booting.then(renewSettings);
          overrides.booted?.(booting);
        },
        provides: { gitAccounts: gitAccountsProvides(service, keyService, agents, consent, ghLookFrom(kernel.config)) },
      };
    },
  });
}

export default gitAccountsDaemon();
