import { AccountExport } from './lib/account-export.ts';
import { accountExportRoute } from './routes/export.ts';
import { AccountReveal } from './lib/account-reveal.ts';
import { accountRevealRoute } from './routes/reveal.ts';
/**
 * HALF A of Accounts' daemon (rebuild unit accounts-a): accounts, sign-ins, saved logins and 2FA keys. It builds the
 * account store over the kernel's state port and the Vault's sealed store, and answers the `/v1/accounts` routes, the
 * `account_hint` tool and the `accounts` port. Half b (rules, plans, recipes, phone approval, secure copy) is
 * `./rules.ts`, built after this one and handed {@link AccountsCore}.
 */
import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import { milliseconds } from '@ferretry/std';
import { ApiError, type ConfigFileDef, type FerretId, type StateFileDef } from '@ferretry/kernel/contract';
import type { DaemonContext, ToolHandler } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import {
  type AccountId,
  type AccountSwitch,
  type AccountsApi,
  type AccountsConfig,
  AccountsConfigSchema,
  AccountsGitView,
  GIT_VIEW_KEY,
  type PlaceKey,
} from '../contract/index.ts';
import type manifest from '../manifest.ts';
import { accountHintSummary, placeHosts } from '../contract/routes/index.ts';

import { machineName } from './adapters/host.ts';
import { KernelAccountDefaultsWriter } from './adapters/kernel-defaults-writer.ts';
import { StateAccountIndexStore } from './adapters/state-account-index-store.ts';
import { StateIdentityLinksStore } from './adapters/state-identity-links-store.ts';
import { StateSignInWaysStore } from './lib/ways/store.ts';
import { SignInWays } from './lib/ways/service.ts';
import {
  boardProjectOf,
  ferretNameOf,
  ownerFerretOf,
  pageAddressOf,
  registeredProjects,
  workFolderOf,
} from './adapters/pending-reads.ts';
import { MemoryCipher, vaultSealedStore } from './adapters/vault-sealed.ts';
import { LOGIN_SECRETS } from '../contract/routes/sealed.ts';
import { AccountDefaults, type SwitchRulePort } from './lib/account-defaults.ts';
import { AccountVault, narrowAccountVault } from './lib/account-vault.ts';
import { LoginStoreLock } from './lib/accounts.ts';
import { narrowAccountHealth } from './lib/health.ts';
import { IdentityLinks } from './lib/identity-links.ts';
import { IdentityObserver } from './lib/identity-observer.ts';
import { maskedText } from './lib/masked-text.ts';
import { IdentityRelink } from './lib/identity-relink.ts';
import { type DockerSignInState, dockerSignInState } from '../contract/docker-sign-in.ts';
import { dockerProgramView, programPorts } from './features/registry-run/adapters/program.ts';
import { type SignInApprovalStrength, signInApprovalStrength } from '../contract/sign-in-strength.ts';
import { SignInApprovalAsks } from './lib/sign-in-approval/asks.ts';
import { PROVIDER_LOGIN_HOSTS } from './lib/provider-hosts.ts';
import { ProfileLoginLock } from './lib/profile-login-lock.ts';
import { IdentityRecovery, type SavedForPort, type WholeSignInPort } from './lib/recovery.ts';
import { ChainAuthority } from './lib/sign-in-grants/chain.ts';
import type { SignInStops } from './lib/sign-in-stop/service.ts';
import { AUDIT } from '../contract/policy.ts';
import { LoginDirectory } from './lib/logins.ts';
import type { AccountSealedStore } from './lib/seal.ts';
import { SessionSignInContext } from './lib/sign-in-context.ts';
import { TwoFactorSeedAgendaAdapter } from './lib/two-factor-agenda.ts';
import { lateSeedCards, TwoFactorSeedStages } from './lib/two-factor-seeds.ts';
import { accountHint, accountRoutes, type RecipeMasking } from './routes/accounts.ts';
import { importRoutes } from './routes/imports.ts';
import { AccountImports } from './lib/import/stages.ts';

import { accountSecurity } from './adapters/access-security.ts';
import { buildSsh } from './ssh.ts';

/** The one sentence a steps proposal carries as its reason: fixed, so no page text can ride in it. */
const STEPS_WHY = 'The machine read these steps while signing in (kinds and addresses only, no values).';

export type AccountsContext = DaemonContext<typeof manifest>;

/** What half b is handed: the one store (and its lock), and the one place recipes are masked. */
export interface AccountsCore {
  readonly logins: LoginDirectory;
  /** The plaintext side: handed only to the Vault's redactor and input service, never to a route (S10). */
  readonly vault?: AccountVault;
  readonly lock: LoginStoreLock;
  /** The identity graph's edges and a ferret's "S lives in I" proposals (W-124). */
  readonly links: IdentityLinks;
  /** Asks the owner before a link they forgot comes back; its `apply` is the sign-in-approval source's answer. */
  readonly relink: IdentityRelink;
  /** Notices which browser identity a sign-in lives in, from fills and what Browsers reports of a page (W-124 U6). */
  readonly identities: IdentityObserver;
  /** The way of each site, kept as addresses and kinds only (`input.saved`: `way`, `keepWay`, `forgetWay`). */
  readonly ways: SignInWays;
  /** Who is asking, for the order of a sign-in card (`input.saved`). */
  readonly choice: SessionSignInContext;
  /** How strong a just-in-time grant's yes is now (`accounts.yaml`, W1-8): read on each use, so a change applies at once. */
  readonly signInApproval: () => SignInApprovalStrength;
  /** Docker sign-in now (`accounts.yaml`): off unless the file says on and the machine is Linux; a broken file is off. Read on each use. */
  readonly dockerSignIn: () => DockerSignInState;
  /** What the owner set for an account (W1-10), read on each use: Never refuses a fill, Use automatically asks nothing. */
  readonly switchOf: (account: AccountId) => Promise<AccountSwitch>;
  /** Whether the account's rule reads Use automatically right now (synchronous; the fill's offer list reads it). */
  readonly ruleInForce: (account: AccountId) => boolean;
  /** The rule service, bound once it exists: the switch reads Use automatically from an account's rule and ends it (W1-12). */
  readonly bindSwitchRules: (rules: SwitchRulePort) => void;
  /** Before a rule is staged for Use automatically: refuses Never. Writes nothing. */
  readonly prepareAuto: (account: AccountId) => Promise<void>;
  /** Inside the rule's commit, after its proof: drops an Ask first entry that would shadow the rule. */
  readonly settleAuto: (account: AccountId) => Promise<void>;
  /** Ends the page rule of every account the file in effect turns down (Ask first, Never): at boot and on every config change. */
  readonly retireTurnedDown: () => Promise<void>;
  /** What already approved authority covers a provider press in recovery; the grants attach once they are built. */
  readonly chain: ChainAuthority;
  /** The stopped-sign-in requests (W1-17): the guide raises through it once half b has built it. */
  readonly stops: { current: SignInStops | undefined };
  /** Whether a saved account's one press may be the whole sign-in (the just-in-time grants answer it once half b has built them). */
  readonly whole: { current: WholeSignInPort | undefined };
  /** Bound once the `sign_in` tool stands: its choice of the one saved sign-in, for a page a ferret opened itself. */
  readonly savedFor: { current: SavedForPort | undefined };
}

/** The input an `account_hint` call takes (today's `account.hint` arm): a page by name, or a site. */
const AccountHintInputSchema = z.strictObject({
  name: z.string().min(1).max(64).optional(),
  site: z.string().min(1).max(2_048).optional(),
});

const stateFile = (ctx: AccountsContext, name: string): StateFileDef => {
  const file = ctx.manifest.data.state.find(each => each.name === name);
  if (file === undefined) throw new Error(`accounts declares no state file ${name}`);
  return file;
};

/**
 * Builds half a over the kernel's state port (the index) and the Vault's sealed-document port (the values, in
 * Accounts' own `login-secrets.json`).
 */
export function buildAccounts(
  ctx: AccountsContext,
  options: {
    readonly recipes?: () => RecipeMasking | undefined;
  } = {},
) {
  const { kernel } = ctx;
  const index = new StateAccountIndexStore(kernel.state, stateFile(ctx, 'accounts'));
  const store: AccountSealedStore = vaultSealedStore(ctx.needs.sealed.open(kernel.state, LOGIN_SECRETS));
  const { sealed, cipher } = store;
  const lock = new LoginStoreLock();
  const vault = new AccountVault(index, sealed, cipher, { lock, clock: kernel.clock });
  const narrowed = narrowAccountVault(vault);
  const declared = ctx.manifest.data.config[0];
  if (declared?.shape !== 'file') throw new Error('accounts declares accounts.yaml as its one config file');
  const configDef = declared as ConfigFileDef<AccountsConfig>;
  const inEffect = (): AccountsConfig | undefined => {
    const file = kernel.config.file(configDef);
    const parsed = AccountsConfigSchema.safeParse(file);
    return parsed.success ? parsed.data : undefined;
  };
  const dockerSignInNow = (): DockerSignInState => {
    try {
      return dockerSignInState({
        platform: kernel.hostFacts.platform,
        fileState: kernel.config.fileState(configDef).state,
        file: inEffect(),
      });
    } catch {
      return kernel.hostFacts.platform === 'linux' ? 'off' : 'linux-only';
    }
  };
  // The owner's own lines go through the kernel's one config writer; a repoint after an account act that cannot be
  // written is reported in the status warnings (the act itself stands).
  const defaults: AccountDefaults = new AccountDefaults({
    inEffect,
    dockerSignIn: dockerSignInNow,
    dockerProgram: async () => await dockerProgramView(programPorts(kernel)),
    writer: new KernelAccountDefaultsWriter(kernel.config, configDef),
    listing: async () => await logins.accounts.list(),
    archived: async () =>
      new Set((await logins.accounts.listAll()).accounts.filter(each => each.archived === true).map(each => each.id)),
  });
  const logins: LoginDirectory = new LoginDirectory(index, sealed, cipher, kernel.clock, {
    hostName: machineName(),
    lock,
    ...(narrowed === undefined ? {} : { seals: narrowed.seals }),
    repointDefaults: async changes => await defaults.repoint(changes),
  });
  const accounts = logins.accounts;
  const choice = new SessionSignInContext({
    defaults: async () => inEffect() ?? {},
    // I184: the project is the Board's (`projectOf`, from the credential-derived ferret), named by the Projects registry
    // and matched by id; the folder is Ferrets' REAL work folder, only for Unfiled. A plugin that is off or says nothing
    // leaves the site lines alone (the next rule, never a lost card).
    projectOf: async ferret => await boardProjectOf(ctx.uses.board, ferret),
    projects: async () => await registeredProjects(ctx.uses.projects),
    sessions: {
      read: async ferret => {
        const folder = await workFolderOf(ctx.uses.ferrets, ferret);
        return folder === undefined ? null : { cwd: folder };
      },
    },
    // Ferrets answers a folder only while it is still its own real path (a symlink swap answers nothing); a `~` line
    // matches only under the owner's real home (`paths.home()`), so a folder outside it gets no folder default.
    home: kernel.paths.home(),
  });
  const seeds = new TwoFactorSeedStages({
    accounts,
    // A staged seed rests sealed in THIS process's memory only (S89), under a key that is never written anywhere.
    cipher: new MemoryCipher(),
    clock: kernel.clock,
    // Access supplies the paired-device/passkey read; an absent or unreadable provider refuses the stage.
    anyPasskey: accountSecurity(ctx.uses.access).passkeys.any,
    hostName: machineName(),
    agenda: new TwoFactorSeedAgendaAdapter(new SignInApprovalAsks(ctx.needs.asks, ferretNameOf(ctx.uses.ferrets))),
    // The input card a seed is set up from (I173): where the daemon saw its target, and "use it now" (the Vault's).
    cards: lateSeedCards(() => ({
      cardTarget: requestId => ctx.needs.vault.cardTarget?.(requestId),
      useNow: async (requestId, use) => (await ctx.needs.vault.useNow?.(requestId, use)) ?? false,
    })),
    // The owner at their own shell has no ferret: their card goes under the most recently active live one.
    ownerSession: async () => await ownerFerretOf(ctx.uses.ferrets),
  });
  const recipes = (): RecipeMasking | undefined => options.recipes?.();
  const links = new IdentityLinks({
    store: new StateIdentityLinksStore(kernel.state, stateFile(ctx, 'identity-links')),
    accounts: { listing: async () => await logins.accounts.list() },
    clock: { now: () => kernel.clock.now() as string },
    redact: async text => await maskedText(kernel.redaction, text),
  });
  const ways = new SignInWays({
    store: new StateSignInWaysStore(kernel.state, stateFile(ctx, 'sign-in-ways')),
    clock: { now: () => kernel.clock.now() as string },
  });

  kernel.jobs.add({
    id: 'accounts.sweep',
    schedule: { onceAfterStart: true },
    run: async () => {
      const boot = await logins.sweepUnreferenced();
      if (boot.damaged !== undefined) kernel.log.warn('accounts: the account store is damaged', { why: boot.damaged });
    },
  });

  // Git accounts' public facts (W4-5), looked up on every call: with Git accounts off the answer is "not available".
  const gitAccounts = async (): Promise<unknown> => {
    const found = ctx.hooks.provider(AccountsGitView, GIT_VIEW_KEY);
    return found === 'unavailable' ? undefined : await found.view();
  };
  const imports = new AccountImports({
    directory: accounts,
    clock: { now: () => kernel.clock.nowMs() },
    schedule: (expire, delay) => kernel.clock.after(milliseconds(delay), expire),
  });
  const baseRoutes = accountRoutes({
    gitAccounts,
    accounts,
    health: narrowAccountHealth(
      index,
      store,
      kernel.clock,
      lock,
      async () => await kernel.clock.sleep(milliseconds(0)),
    ),
    get recipes() {
      return recipes();
    },
    ...(narrowed === undefined ? {} : { lookAlike: narrowed.lookAlike }),
    defaults,
    choice,
    links,
    ways,
    ...(seeds === undefined ? {} : { seeds }),
  });

  const routes = {
    ...importRoutes(imports),
    ...baseRoutes,
    'POST /v1/accounts/export': accountExportRoute(ctx.needs.gate, new AccountExport(index, sealed, cipher, lock)),
    'POST /v1/accounts/:id/reveal': accountRevealRoute(
      ctx.needs.gate,
      new AccountReveal(
        index,
        sealed,
        cipher,
        () => kernel.clock.nowMs(),
        code => {
          if (ctx.needs.vault.maskOwnerCode === undefined)
            throw new ApiError(503, 'Code masking is unavailable.', 'reveal_mask_unavailable');
          ctx.needs.vault.maskOwnerCode(code);
        },
      ),
      accounts,
    ),
  };

  // SSH key accounts (W3-3b): the key service, a ferret's `ssh` plan, the Ask-first yes and the shim. Its routes join this half's.
  const ssh = buildSsh(ctx, { logins, vault, defaults });
  const neverAccounts = (switches: Readonly<Record<string, string>> | undefined): readonly string[] =>
    Object.entries(switches ?? {})
      .filter(([, value]) => value === 'never')
      .map(([id]) => id);
  kernel.config.prepare(configDef, {
    begin: () => ssh.beginReload(),
    change: next => ssh.prepareNever(neverAccounts(next?.switches)),
    unconfirmed: next => ssh.auditUnconfirmed(neverAccounts(next?.switches)),
    end: () => ssh.endReload(neverAccounts(inEffect()?.switches)),
  });
  // Observe the effective snapshot synchronously: even a Never followed immediately by Ask first retires the old yes.
  // The account switch route and external file edits share the same SSH teardown, alongside website-rule retirement.
  kernel.config.watch(configDef, () => {
    const never = Object.entries(inEffect()?.switches ?? {}).filter(([, value]) => value === 'never');
    void Promise.all([defaults.retireTurnedDown(), ...never.map(([id]) => ssh.switchChanged(id))]).catch(
      (error: unknown) => {
        kernel.log.warn('accounts: a turned-down account switch could not end its rule or SSH grants', {
          why: error instanceof Error ? error.message : String(error),
        });
      },
    );
  });
  const removeAccount = routes['DELETE /v1/accounts/:id'];
  const withRelease = {
    ...routes,
    ...ssh.routes,
    // An account that held an SSH key takes its agent and files with it.
    'DELETE /v1/accounts/:id': async (call: Parameters<typeof removeAccount>[0]) => {
      const id = call.params.get('id') ?? '';
      const held = (await accounts.sshAccounts().catch(() => [])).find(each => each.id === decodeURIComponent(id));
      const answer = await removeAccount(call);
      if (held !== undefined) await ssh.release(held.id);
      return answer;
    },
    'POST /v1/accounts/:id/archive': async (call: Parameters<typeof removeAccount>[0]) => {
      const answer = await routes['POST /v1/accounts/:id/archive'](call);
      await ssh.archived(decodeURIComponent(call.params.get('id') ?? ''));
      return answer;
    },
    'POST /v1/accounts/:id/rename': async (call: Parameters<typeof removeAccount>[0]) => {
      const answer = await routes['POST /v1/accounts/:id/rename'](call);
      if (answer.status < 400) await ssh.renamed(decodeURIComponent(call.params.get('id') ?? ''));
      return answer;
    },
    'PUT /v1/accounts/:id/switch': async (call: Parameters<typeof removeAccount>[0]) => {
      const answer = await routes['PUT /v1/accounts/:id/switch'](call);
      // Any explicit switch change ends existing SSH approvals. Ask first then requires a fresh SSH yes.
      if (answer.status < 400) await ssh.switchChanged(decodeURIComponent(call.params.get('id') ?? ''));
      return answer;
    },
  };

  /** `account_hint`: the summary only, never a value (S13, I131). A page by name is read for its address (Browsers). */
  const accountHintTool: ToolHandler = async (call, input) => {
    const parsed = AccountHintInputSchema.safeParse(input ?? {});
    if (!parsed.success) return { text: 'Name a site as a host like github.com, or a URL.', isError: true };
    const ferret = isFerretCall(call) ? ferretOf(call) : undefined;
    let site = parsed.data.site;
    if (site === undefined && parsed.data.name !== undefined && ferret !== undefined) {
      try {
        site = await pageAddressOf(ctx.uses.browsers, ferret, parsed.data.name);
      } catch (error) {
        // Browsers' refusal (the switch is off) is the agents' own sentence, passed through as Browsers worded it.
        if (error instanceof ApiError) return { text: error.message, isError: true };
        throw error;
      }
    }
    if (site === undefined)
      return {
        text:
          parsed.data.name === undefined
            ? 'Name a site as a host like github.com, or a URL.'
            : 'Name the site the page is on, as a host like github.com, or a URL.',
        isError: true,
      };
    try {
      const recipesNow = recipes();
      const hint = await accountHint(
        { accounts, choice, links, ...(recipesNow === undefined ? {} : { recipes: recipesNow }) },
        site,
        ferret,
      );
      return { text: accountHintSummary(hint.site, hint.hints, hint.identity) };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'invalid_site')
        return { text: 'Name a site as a host like github.com, or a URL.', isError: true };
      return { text: 'The accounts cannot be read right now; ask the owner to check Settings.', isError: true };
    }
  };

  /** The `accounts` port: which sign-ins are saved for one place, by id and account. Never a value. */
  const port: AccountsApi = {
    signInsFor: async (place: PlaceKey) => {
      const listing = await accounts.list();
      return listing.signIns
        .filter(signIn => placeHosts(signIn.place).includes(place))
        .map(signIn => ({ id: signIn.id, account: signIn.account, place: signIn.place }));
    },
  };

  const relink = new IdentityRelink({
    asks: new SignInApprovalAsks(ctx.needs.asks, ferretNameOf(ctx.uses.ferrets)),
    board: async () => await ownerFerretOf(ctx.uses.ferrets),
    links,
  });
  const identities = new IdentityObserver({
    links,
    relink,
    accounts,
    nowMs: () => kernel.clock.nowMs(),
  });
  // Told to Browsers once everything is up (W-124 U7): which identity a site lives in, and the next step of a login page.
  const chain = new ChainAuthority();
  const stops: { current: SignInStops | undefined } = { current: undefined };
  const whole: { current: WholeSignInPort | undefined } = { current: undefined };
  const savedFor: { current: SavedForPort | undefined } = { current: undefined };
  const recovery = new IdentityRecovery({
    links,
    accounts,
    whole: async ask => (await whole.current?.(ask)) === true,
    savedFor: async ask => await savedFor.current?.(ask),
    chainCovered: async ask => await chain.covers(ask),
    stopped: async ask => await stops.current?.raise(ask),
    signedIn: async ask => identities.signedIn(ask),
    proposeSteps: async ask => {
      await recipes()?.propose?.(ask.ferret, { signIn: ask.signIn }, ask.recipe, STEPS_WHY, undefined, ask.steps);
    },
    walled: async ask => identities.walled(ask),
    providerHosts: PROVIDER_LOGIN_HOSTS,
    loginLock: new ProfileLoginLock({
      profileOf: async (ferret, page) =>
        await ctx.uses.browsers.current()?.profiles?.profileOf(ferret as FerretId, page),
      after: (ms, fire) => kernel.clock.after(milliseconds(ms), fire),
      waitMs: 120_000,
      holdMs: 600_000,
      dropped: profile =>
        kernel.log.warn('accounts: a sign-in held its browser profile for over 10 minutes and was dropped', {
          profile,
        }),
    }),
    audit: async press =>
      await ctx.needs.gate.audit({
        event: AUDIT.signInRecovered,
        actor: { kind: 'host' },
        outcome: 'succeeded',
        subject: press.ferret,
        detail: {
          identity: press.identity,
          host: press.host,
          step: press.step,
          ...(press.signIn === undefined ? {} : { signIn: press.signIn }),
        },
      }),
  });
  kernel.jobs.add({
    id: 'accounts.identity-guide',
    schedule: { onceAfterStart: true },
    run: async () => ctx.uses.browsers.current()?.identities?.guide(recovery),
  });
  const core: AccountsCore = {
    logins,
    lock,
    choice,
    links,
    relink,
    identities,
    ways,
    signInApproval: () => signInApprovalStrength(inEffect()),
    dockerSignIn: dockerSignInNow,
    switchOf: async account => await defaults.switchOf(account),
    ruleInForce: account => defaults.ruleInForce(account),
    bindSwitchRules: rules => defaults.bindRules(rules),
    prepareAuto: async account => await defaults.prepareAuto(account),
    settleAuto: async account => await defaults.settleAuto(account),
    retireTurnedDown: async () => await defaults.retireTurnedDown(),
    chain,
    stops,
    whole,
    savedFor,
    ...(vault === undefined ? {} : { vault }),
  };
  return {
    routes: withRelease,
    ssh,
    tools: { account_hint: accountHintTool },
    provides: { accounts: port },
    core,
    // The add-2fa-key stage store, for the `step-up.stages:add-2fa-key` provider (S90).
    seeds,
    masks: {
      identity: async () => await store.identity(),
      durableValues: async () => await vault.values(),
      values: async () =>
        new Map([
          ...(await vault.values()),
          ...[...(await seeds.values())].map(
            ([label, value]) => [label.replace(/^login:stage:/u, '2fa:'), value] as const,
          ),
        ]),
    },
  };
}
