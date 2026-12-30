import { AnthropicUsageProbe, quotaFetch } from '../adapters/credentials/anthropic-usage-probe.ts';
import { CodexUsageProbe } from '../adapters/credentials/codex-usage-probe.ts';
import { readHostClaudeAccount, readHostClaudeCredential } from '../adapters/credentials/host-claude-file.ts';
import { readHostSignInUsage } from '../adapters/credentials/host-sign-in-usage.ts';
import { readSignInKinds } from '../adapters/credentials/store-kinds.ts';
import { housekeepingClient } from '../adapters/credentials/housekeeping-client.ts';
import { OwnedLoginStore } from '../adapters/credentials/owned-store.ts';
import { codexTokenRefresh } from '../adapters/credentials/token-refresh.ts';
import { LOGINS_CONFIG, LoginChanged, LoginsBudget, LoginsQuota, LoginsUsedBy } from '../../contract/index.ts';
import type { LoginId } from '../../contract/index.ts';
import { CREDENTIAL_LIST_FRESH_MS, FleetCredentialsService } from '../lib/credentials/credentials-service.ts';
import { CredentialStatusService } from '../lib/credentials/credential-status.ts';
import { UntriedLogins } from '../lib/credentials/untried.ts';
import { answersOf, untriedStore } from '../adapters/credentials/untried-logins.ts';
import { loginFoldersCheck } from '../lib/credentials/credential-folder.ts';
import { loginRoutes } from '../lib/routes/logins.ts';
import { registeredTools } from '../lib/registered-tools.ts';
import { sanitizeHarnessEnv } from '../lib/shared/harness-env.ts';
import { harnessProgram, PROGRAMS } from './programs.ts';
import { type LoginsFeature, type SharedLoginsApi, built } from './types.ts';

/**
 * THE LOGINS THEMSELVES: the owned login stores, their catalog, the status and usage reads, and the list with Check now and
 * Test. The owned login stores live in the kernel's `credentials` internal root (§7.7), declared in the manifest and given
 * to Logins alone: its base is `<home>/state/logins/credentials`, and a linked, foreign or missing base is refused on
 * every call. Nothing here, in config, a route or a caller names that folder.
 */
export default {
  id: 'credentials',
  register: f => {
    const { kernel, needs, hooks, files, late } = f;
    const { clock, lifecycle } = kernel;
    const store = new OwnedLoginStore(kernel.roots.root('credentials'), () => clock.nowMs());
    // Which runtimes launch on a login is Runtimes' to say; the list only DISPLAYS it, so no provider (Runtimes off) or
    // one that cannot answer reads as none rather than failing the whole list (a removal asks again and fails closed).
    const catalog = store.catalog(files, async id => {
      const users = hooks.provider(LoginsUsedBy, 'runtimes');
      if (users === 'unavailable') return [];
      try {
        return await users.of(id);
      } catch {
        return [];
      }
    });
    const quota = quotaFetch(kernel.fetch, clock);
    // The free usage read happens on the housekeeping worker, which reads the sign-in itself (read-only grant).
    const housekeeping = housekeepingClient({ workers: kernel.workers, clock });
    lifecycle.onStop(() => housekeeping.stop());
    const vaultNames = async (): Promise<ReadonlySet<string>> =>
      new Set((await needs.vault.names()).map(summary => String(summary.name)));
    const probes = {
      anthropic: new AnthropicUsageProbe({ fetch: quota }),
      codex: new CodexUsageProbe({ fetch: quota, now: () => clock.nowMs() }),
    };
    const status = new CredentialStatusService(
      store.statusPorts({
        ...probes,
        activeUsage: async resolution =>
          await housekeeping.activeUsage(resolution.harness, store.signInFile(resolution)),
        refresh: codexTokenRefresh(kernel.spawn, clock, async () => await harnessProgram(hooks)('codex')),
        usageIntervalMs: 60_000,
        secretNames: vaultNames,
        // A login kept in the terminal is judged from its own file's expiry and shape (never a token kept).
        hostFacts: async () => await readHostClaudeCredential(kernel.roots, kernel.paths.home()),
        // What is left on it: the one use of its token the owner allowed, made in one function and kept nowhere.
        hostUsage: async harness =>
          await readHostSignInUsage(
            { ...probes, roots: kernel.roots, userHome: () => kernel.paths.home(), now: () => clock.nowMs() },
            harness,
          ),
      }),
    );
    const untried = new UntriedLogins(
      untriedStore(kernel.state),
      answersOf(() => f.uses.ferrets.current()),
    );
    late.untried = untried;
    const credentials = new FleetCredentialsService({
      untried,
      catalog,
      status,
      email: async source => await store.email(source),
      organizationType: async source => await store.organizationType(source),
      accountIds: async source => await store.accountIds(source),
      hostAccountIds: async () => await readHostClaudeAccount(kernel.roots, kernel.paths.home()),
      machineName: () => 'this machine',
      locate: harness => PROGRAMS[harness],
      program: harnessProgram(hooks),
      run: async spec => {
        const [program, ...args] = spec.command as [string, ...string[]];
        const env: Record<string, string> = {};
        for (const [name, value] of Object.entries(spec.environment)) if (value !== undefined) env[name] = value;
        const ended = await kernel.spawn.run(program, args, { env });
        return ended.exitCode ?? ended.signal ?? 'a signal';
      },
      baseEnvironment: () => sanitizeHarnessEnv({}),
      environment: {
        catalog: () => built(late.presets, 'presets').catalog(),
        presets: () => built(late.presets, 'presets').presets(),
        secretNames: vaultNames,
        test: async (subject, consent) => {
          const tested = await built(late.providerProbe, 'provider probe').test(subject, consent);
          if (tested.ok && untried.has(subject.id)) await untried.tried(subject.id).catch(() => undefined);
          return tested;
        },
      },
      listCache: { now: () => clock.nowMs(), freshMs: CREDENTIAL_LIST_FRESH_MS },
      // A row carries the sign-in counter and the ended level the health job holds.
      health: { peek: id => late.health?.health.peek(id) },
      // What a row's "Used by" shows is what Runtimes lists (files plus derived); no provider keeps the files' answer.
      shownUsers: async logins => {
        const users = hooks.provider(LoginsUsedBy, 'runtimes');
        if (users === 'unavailable' || users.listed === undefined) throw new Error('nothing lists the runtimes');
        return await users.listed(logins);
      },
      derivedUsers: names => {
        const users = hooks.provider(LoginsUsedBy, 'runtimes');
        return users === 'unavailable' ? [] : (users.derivedAmong?.(names) ?? []);
      },
      // Usage reads the provider quotas: an environment login's last reading rides on its row (none when it is off).
      providerQuota: {
        peek: id => {
          const quotas = hooks.provider(LoginsQuota, 'usage');
          return quotas === 'unavailable' ? undefined : quotas.peek(id);
        },
      },
      // A file that does not check keeps its last good version in effect: that version's mark is never trusted.
      fileInEffect: id => {
        const { state } = kernel.config.fileState(LOGINS_CONFIG, id);
        return state === 'valid' || state === 'held';
      },
      // Usage owns the budgets and meters the spend: the standing shown is the one it measures (none when it is off).
      budget: {
        view: id => {
          const budgets = hooks.provider(LoginsBudget, 'usage');
          return budgets === 'unavailable' ? undefined : budgets.view(id);
        },
      },
    });
    late.store = store;
    late.catalog = catalog;
    late.status = status;
    late.credentials = credentials;
    late.signInKinds = async () =>
      await readSignInKinds({
        roots: kernel.roots,
        userHome: () => kernel.paths.home(),
        hasKeychain: () => kernel.selfCounters.platform === 'darwin',
        entries: async () => (await catalog.entries()).entries,
        owned: store,
        accountSource: entry => catalog.emailSource(entry),
      });
    const view: SharedLoginsApi['get'] = async id => (await credentials.list()).logins.find(login => login.id === id);
    late.view = view;
    // Only a sign-in: a key's quota is Usage's to read.
    // Announced once more when the read is over, so a page that shows the login reads it again.
    late.newUsage = async (id, by) => {
      try {
        const login = await view(id as LoginId);
        if (login === undefined || login.store === 'environment') return;
        if (login.disabled !== undefined || login.status.word === 'needs_sign_in') return;
        await credentials.readNewUsage(id, by);
        kernel.events.publish(LoginChanged, { loginId: id as LoginId, change: 'status' });
      } catch {
        kernel.log.warn('logins: the quota of a new sign-in could not be read', { login: id });
      }
    };

    const folders = loginFoldersCheck(() => store.folderCounts());

    return {
      hooks: { 'doctor.checks': () => [{ id: folders.id, order: 0, item: folders }] },
      routes: loginRoutes(
        credentials,
        async () => {
          // Somebody is reading the list: the quotas that are due are read first, so the row shows them now.
          const quotas = hooks.provider(LoginsQuota, 'usage');
          if (quotas !== 'unavailable') await quotas.watch().catch(() => undefined);
        },
        () => registeredTools(f.uses.ferrets.current()),
      ),
      port: {
        list: () => credentials.list(),
        get: view,
        quota: async id => (await credentials.list()).logins.find(login => login.id === id)?.usage,
        presets: () => credentials.presets(),
      },
    };
  },
} satisfies LoginsFeature;
