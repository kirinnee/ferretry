/**
 * HALF B of Accounts' daemon (standing sign-in rules, recipes, secure copy), BUILT here from the context
 * and half a's store, then handed to `halfB()` (accounts-b's `./half-b.ts`), which turns the services into the keyed
 * routes, the ask source, the device subscriber and the step-up stage providers. Today's `bin/fyd.ts` composition,
 * copied, with each port bound to what 5.0 offers.
 *
 * WHERE A PORT'S OWNER IS NOT ON THIS BASE YET, ITS STAND-IN FAILS CLOSED, and each is a seam in the report:
 * - passkeys and stored proofs use Access's approved additive reads (a local adapter until its port reaches the base).
 *   A missing or unreadable provider verifies nothing. Gate keeps the service's complete audit evidence.
 * - secure copies (the Vault's child runner and folders): no copy exists, so the copy routes list none.
 * - phone approval (DECISIONS-2 #6): the RAM service is built here over the Vault's additive looks (page number, terminal
 *   prompt, "did the ferret steer it"), Asks (the card), Access (the push and its clear) and Gate (the log), and is
 *   PROVIDED to the Vault under `input.phone-approval:phone`, which is how a ferret's `push: true` raise reaches it. A look
 *   the Vault does not offer fails the approval closed.
 * - the passkeys-changed signal and pairing's purge: Access's `DevicesChanged` subscriber is the one live path.
 */
import { gateAuditSink } from './adapters/gate-audit.ts';
import {
  boardProjectOf,
  ferretNameOf,
  homeProfileOfFerret,
  stampedProjectOfFerret,
  workFolderOf,
} from './adapters/pending-reads.ts';
import { machineName } from './adapters/host.ts';
import { PhoneApprovalAuditAdapter } from './adapters/phone-approval/audit.ts';
import { AsksPhoneApprovalNotifier } from './adapters/phone-approval/notifier.ts';
import { AccessPhoneApprovalPush } from './adapters/phone-approval/push.ts';
import { VaultPhoneLooks } from './adapters/phone-approval/vault-reach.ts';
import { accountSecurity, projectRuleDeclineAllowed } from './adapters/access-security.ts';
import { randomUUID } from 'node:crypto';
import type { FerretId, StateFileDef } from '@ferretry/kernel/contract';
import { milliseconds, seconds } from '@ferretry/std';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import { type AccountId, type AccountKey, AccountKeySchema, recipeBinding } from '../contract/routes/index.ts';
import { SIGN_IN_CALLS_PER_HOUR, SIGN_IN_CAP_WINDOW_MS } from '../contract/sign-in-tool.ts';

/** Most password changes one ferret may ask for in an hour: each is a request on the owner's screen. */
const PASSWORD_CHANGE_CALLS_PER_HOUR = 10;
import type manifest from '../manifest.ts';
import { FilePasteRuleStore, FileSignInRuleStore, kernelStateDocument } from './adapters/index.ts';
import type { AccountsCore } from './accounts.ts';
import { type HalfB, halfB } from './half-b.ts';
import type { ProjectId } from '@ferretry/plugin-projects/contract';
import { LoginEntryError } from './lib/accounts.ts';
import { holdsOwner } from './lib/owner-hold.ts';
import type { AuditSink } from './lib/local-ports.ts';
import { PhoneApprovalService } from './lib/phone-approval/service.ts';
import { proposalTools } from './lib/proposal-tools.ts';
import { LoginRecipeService } from './lib/secrets/login-recipes.ts';
import { SignInGrantLedger } from './lib/sign-in-grants/ledger.ts';
import { RuleSignInGrants } from './lib/sign-in-grants/rules.ts';
import type { SignInGrantSource } from './lib/sign-in-grants/source.ts';
import {
  CopyAccountSaves,
  PageCopyRecords,
  PasteRuleService,
  PasteRuleStages,
  SecureCopyHook,
  SecureCopyService,
  secureCopyTools,
} from './lib/secure-copy/index.ts';
import {
  absentWhileUnbound,
  BrowsersCopyGuards,
  BrowsersCopyPages,
  TranscriptFileExposure,
  VaultCopyMasking,
  VaultCopyRunner,
} from './adapters/secure-copy/index.ts';
import { VaultTerminalLooks } from './adapters/device-codes/terminal-looks.ts';
import { DeviceCodeService } from './lib/device-codes/service.ts';
import { JustInTimeGrants } from './lib/just-in-time/service.ts';
import { buildRegistryRun } from './features/registry-run/index.ts';
import { signInGrantRoutes } from './lib/runtime/mounts/sign-in-grants.ts';
import { routeHandlers } from './lib/http/routes.ts';
import { JustInTimeLedger } from './lib/just-in-time/ledger.ts';
import { AsksSignInStopNotifier } from './adapters/sign-in-stop/notifier.ts';
import { signInStopRoutes } from './lib/runtime/mounts/sign-in-stops.ts';
import { SignInStops } from './lib/sign-in-stop/service.ts';
import { PasswordChanges } from './lib/change-password/service.ts';
import { changePasswordToolHandler } from './lib/change-password/tool.ts';
import { passwordChangeRoutes } from './lib/runtime/mounts/password-changes.ts';
import type { PasswordChangeId } from '../contract/routes/index.ts';
import type { SignInStopId } from '../contract/routes/index.ts';
import {
  DeviceCodeAsksAdapter,
  JustInTimeGrantAsksAdapter,
  PhoneApprovalAsksAdapter,
  PasswordChangeAsksAdapter,
  SignInStopAsksAdapter,
  RecipeAsksAdapter,
  SignInApprovalAsks,
} from './lib/sign-in-approval/asks.ts';
import { CallCap } from './lib/sign-in-tool/cap.ts';
import { SignInTool } from './lib/sign-in-tool/service.ts';
import { signInToolHandler } from './lib/sign-in-tool/tool.ts';
import { SignInRuleService } from './lib/sign-in-rules/index.ts';
import { connectSignInRules, SignInRuleDevicePurge, TERMINAL_RULES_OFFERED } from './lib/sign-in-rules/wiring.ts';
import { maskedText } from './lib/masked-text.ts';
import type { RecipeMasking } from './routes/accounts.ts';

type AccountsContext = DaemonContext<typeof manifest>;

/** How often RAM-only stages are swept (today's `INPUT_REQUEST_SWEEP_MS`). */
const SWEEP_EVERY = seconds(15);

export interface RulesHalf extends HalfB {
  readonly applyProjectFill: SignInRuleService['applyProjectFill'];
  /** Whether anything of the owner's is open on a ferret (`AccountsApi.ownerHold`): the Warden's one yes or no. */
  readonly ownerHold: (ferret: string) => boolean;
  /** The recipe masking half a's routes and `account_hint` serve through (I133). */
  readonly recipes: RecipeMasking;
  /** What the owner approved in advance (standing rules), provided to the Vault as `input.saved`'s `grants`. */
  readonly grants: SignInGrantSource;
  /** The just-in-time grant: one yes per ferret, profile and chain root (W1-8). Its owner route and the `sign_in` tool are W1-9 / W1-13. */
  readonly justInTime: JustInTimeGrants;
}

const stateFile = (ctx: AccountsContext, name: string): StateFileDef => {
  const file = ctx.manifest.data.state.find(each => each.name === name);
  if (file === undefined) throw new Error(`accounts declares no state file ${name}`);
  return file;
};

export function buildRules(ctx: AccountsContext, core: AccountsCore): RulesHalf {
  const { kernel } = ctx;
  const accounts = core.logins.accounts;
  const clock = { now: () => kernel.clock.nowMs() };
  const isoClock = { now: () => kernel.clock.now() as string };
  const redact = async (text: string): Promise<string> => await maskedText(kernel.redaction, text);
  const audit: AuditSink = gateAuditSink(ctx.needs.gate);
  const id = (): string => randomUUID().replaceAll('-', '');
  const security = accountSecurity(ctx.uses.access);
  const terminalRules = () => TERMINAL_RULES_OFFERED;
  const asks = new SignInApprovalAsks(ctx.needs.asks, ferretNameOf(ctx.uses.ferrets));

  const pasteRules = new PasteRuleService({
    store: new FilePasteRuleStore(kernelStateDocument(kernel.state, stateFile(ctx, 'copy-rules'))),
    clock,
    ids: { ruleId: id },
    warn: message => kernel.log.warn(`secure copy: ${message}`),
  });
  // ── secure copy (docs/secure-copy.md) ───────────────────────────────────────────────────────────────────────────
  // Every port is looked up on use, never captured: a plugin that is off, or not bound yet, copies and pastes nothing.
  const vaultNow = () => ctx.needs.vault;
  const browsersNow = absentWhileUnbound(() => ctx.uses.browsers.current());
  const pageRecords = new PageCopyRecords(clock);
  const copies = new SecureCopyService({
    clock,
    runner: new VaultCopyRunner(vaultNow),
    folders: { folderOf: async sessionId => await workFolderOf(ctx.uses.ferrets, sessionId) },
    // GAP: Ferrets publishes no transcript FILE to search, so a capture says `exposure.transcript: unknown` and never
    // `clean` (docs/secure-copy.md). An unknown exposure is treated as exposed: no rule pastes it unasked.
    exposure: new TranscriptFileExposure({ file: async () => undefined }),
    masking: new VaultCopyMasking(vaultNow),
    redact,
    pages: new BrowsersCopyPages(browsersNow),
    pageHolds: pageRecords,
    guards: new BrowsersCopyGuards(browsersNow),
  });
  const secureCopyHook = new SecureCopyHook(copies, pasteRules, browsersNow);
  // A copy saved onto an account (W2-4b): the owner's one Save, then Accounts writes it through its own seal path.
  const accountSaves = new CopyAccountSaves({
    clock: isoClock,
    copies,
    directory: accounts,
    projectOf: async ferret => {
      const id = await boardProjectOf(ctx.uses.board, ferret);
      const projects = ctx.uses.projects.current();
      if (id === undefined || id === 'unfiled' || projects === undefined) return undefined;
      const found = await projects.find(id as ProjectId).catch(() => undefined);
      return found === undefined
        ? undefined
        : {
            accounts: found.accounts ?? [],
            profile: await homeProfileOfFerret(ctx.uses.board, ctx.uses.projects, ferret),
          };
    },
    switchOf: core.switchOf,
    asks,
    audit,
  });
  const tools = secureCopyTools({
    accountSaves,
    copies,
    vault: vaultNow,
    browsers: browsersNow,
    mayControl: async (ferret, kind) => {
      try {
        return (await ctx.uses.agentControl.current()?.allows(ferret as FerretId, kind)) === true;
      } catch {
        return false;
      }
    },
    redact,
    audit,
  });
  const keyOf = async (account: AccountId): Promise<AccountKey | undefined> => {
    const key = AccountKeySchema.safeParse((await accounts.seedTarget(account).catch(() => undefined))?.key);
    return key.success ? key.data : undefined;
  };
  const rules = new SignInRuleService({
    mayDeclineProjectFill: async by =>
      await projectRuleDeclineAllowed(ctx.uses.access, ctx.needs.gate.policy(), clock.now(), by),
    asks: ctx.needs.asks,
    projectName: async id =>
      await ctx.uses.projects
        .current()
        ?.find(id as ProjectId)
        .then(project => project?.name),
    store: new FileSignInRuleStore(
      kernelStateDocument(kernel.state, stateFile(ctx, 'sign-in-rules')),
      kernelStateDocument(kernel.state, stateFile(ctx, 'project-sign-in-rules')),
      message => kernel.log.warn(`sign-in rules: ${message}`),
      () =>
        audit.record({
          event: 'security.changed',
          actor: { kind: 'host' },
          subject: 'sign-in-rules',
          outcome: 'failed',
          detail: { action: 'sign-in-rules-damaged' },
        }),
    ),
    accounts: { listing: async () => await accounts.keyedList() },
    proofs: security.proofs,
    passkeys: security.passkeys,
    audit,
    clock,
    warn: message => kernel.log.warn(`sign-in rules: ${message}`),
    terminalRules,
    switchProven: core.settleAuto,
  });
  connectSignInRules(rules, {
    accounts,
    passkeys: { subscribe: () => () => undefined },
    devices: new SignInRuleDevicePurge(),
  });
  // WHAT THE OWNER APPROVED IN ADVANCE, as the Vault's fill path reads it (docs/input-requests.md): the standing rules through ONE
  // matcher and ONE ledger. The Vault gets it only through `input.saved`; no route or tool holds it. The project a rule scoped to a project covers is the session's STAMPED
  // board: the one on the ferret's record from its start (Ferrets' `get`), never one resolved from the folder by the
  // Board, which a rule must never read. Unfiled, unknown or unreadable is no project, so such a rule does not fill.
  const ledger = new SignInGrantLedger();
  const grants = new RuleSignInGrants({
    rules,
    ledger,
    keys: keyOf,
    // A page rule fills only while its account's switch reads Use automatically (W1-12).
    switchAuto: account => core.ruleInForce(account),
    terminal: terminalRules,
    stampedProject: async sessionId => await stampedProjectOfFerret(ctx.uses.ferrets, sessionId),
    clock,
    warn: message => kernel.log.warn(`sign-in rules: ${message}`),
  });
  // The account switch reads an account's page rule and ends it when the owner turns the switch down (W1-12).
  core.bindSwitchRules({
    state: account => rules.switchState(account),
    retire: async account => rules.retireSwitch(account),
  });
  // An orderly stop writes a suspension or a use whose write failed earlier (S118, S123); what a crash before any
  // write lands still loses is declared (docs/secrets.md).
  kernel.lifecycle.onStop(async () => await rules.flush());
  const recipes = new LoginRecipeService({
    accounts,
    refuse: (refusal, words) => new LoginEntryError(refusal as LoginEntryError['refusal'], words),
    values: { redact },
    agenda: new RecipeAsksAdapter(asks),
    audit,
    clock: isoClock,
  });
  const pasteRuleStages = new PasteRuleStages({ rules: pasteRules, clock });
  // APPROVE ON YOUR PHONE: RAM only (I205). Every look goes through the Vault, which hands them to Accounts alone and
  // offers each only while it can answer; a look it does not offer fails the approval closed.
  const looks = new VaultPhoneLooks(() => ctx.needs.vault);
  const phone = new PhoneApprovalService({
    pages: looks,
    terminals: looks,
    observer: looks,
    asks: new PhoneApprovalAsksAdapter(ctx.needs.asks),
    push: new AccessPhoneApprovalPush(ctx.uses.access),
    // "Not me" reaches the ferret's terminal through Asks' `tell`, which the view handed to Accounts carries.
    notifier: new AsksPhoneApprovalNotifier(ctx.needs.asks),
    audit: new PhoneApprovalAuditAdapter(audit),
    clock,
    timers: { after: async ms => await kernel.clock.sleep(milliseconds(ms)) },
    ids: () => `pa_${randomUUID().replaceAll('-', '').slice(0, 24)}`,
    logins: { listing: async () => await accounts.list() },
    // The sign-in fact `secondFactor: 'push'` is kept by Accounts' own directory, never through the Vault.
    facts: accounts,
    hostName: machineName(),
  });

  kernel.jobs.add({
    id: 'accounts.paste-rules',
    schedule: { onceAfterStart: true },
    run: async () => pasteRules.load(),
  });
  kernel.jobs.add({
    id: 'accounts.sign-in-rules',
    schedule: { onceAfterStart: true },
    run: async () => {
      await rules.load();
      // A rule left under an account the file already turns down ends now (an edit made while the daemon was off).
      await core.retireTurnedDown().catch((error: unknown) => {
        kernel.log.warn('accounts: a turned-down account switch could not end its rule', {
          why: error instanceof Error ? error.message : String(error),
        });
      });
    },
  });
  // No approval survives a restart (I205): any card still presenting one is closed.
  kernel.jobs.add({
    id: 'accounts.phone-approvals-restore',
    schedule: { onceAfterStart: true },
    run: async () => phone.restore(),
  });
  // A grant card left open before a restart can never be answered (grants are memory only): close it as source-gone.
  kernel.jobs.add({
    id: 'accounts.just-in-time-orphans',
    schedule: { onceAfterStart: true },
    run: async () => justInTime.closeOrphans(),
  });
  // A stopped sign-in's request left open before a restart can never be answered (its window died with it): close it as source-gone.
  kernel.jobs.add({
    id: 'accounts.sign-in-stop-orphans',
    schedule: { onceAfterStart: true },
    run: async () => stops.closeOrphans(),
  });
  kernel.jobs.add({
    id: 'accounts.sweep-stages',
    schedule: { every: SWEEP_EVERY },
    run: async () => {
      copies.purge();
      rules.sweep();
      justInTime.sweep();
      await stops.sweep().catch(() => undefined);
      await passwordChanges.sweep().catch(() => undefined);
      await rules.sweepRules().catch(() => undefined);
    },
  });

  // A STOPPED SIGN-IN (W1-17): one request with the machine's picture; the picture lives in this memory until the request settles.
  const stops = new SignInStops({
    asks: new SignInStopAsksAdapter(asks, ctx.needs.asks),
    notifier: new AsksSignInStopNotifier(ctx.needs.asks),
    accountOf: async signIn => {
      const listing = await accounts.list();
      const account = listing.accounts.find(
        each => each.id === listing.signIns.find(item => item.id === signIn)?.account,
      );
      return account === undefined ? undefined : { id: account.id, label: account.label };
    },
    nowMs: () => kernel.clock.nowMs(),
    ids: () => `ss_${randomUUID().replaceAll('-', '').slice(0, 24)}` as SignInStopId,
  });
  core.stops.current = stops;
  const justInTime = new JustInTimeGrants({
    ledger: new JustInTimeLedger(),
    asks: new JustInTimeGrantAsksAdapter(asks, ctx.needs.asks),
    strength: core.signInApproval,
    switchOf: core.switchOf,
    nowMs: () => kernel.clock.nowMs(),
  });
  // A saved account's one press may be the whole sign-in only where the owner would be asked for it: the grants' own reading.
  core.whole.current = async ask => await justInTime.askedFirst(ask.ferret, ask.profile, ask.signIn, ask.account);
  // THE sign_in TOOL (W1-13): the first caller of the just-in-time grant's `need`. A ferret's cap is memory only.
  const signInCap = new CallCap(SIGN_IN_CALLS_PER_HOUR, SIGN_IN_CAP_WINDOW_MS, () => kernel.clock.nowMs());
  // DEVICE CODES (W3-2): RAM only; reads a ferret's terminal through the Vault's look, raises one ask a code.
  const deviceCodes = new DeviceCodeService({
    looks: new VaultTerminalLooks(() => ctx.needs.vault),
    asks: new DeviceCodeAsksAdapter(ctx.needs.asks),
    now: () => kernel.clock.nowMs(),
    pause: async ms => await kernel.clock.sleep(milliseconds(ms)),
    ids: () => randomUUID().replaceAll('-', '').slice(0, 24),
    nameOf: ferretNameOf(ctx.uses.ferrets),
  });
  kernel.jobs.add({
    id: 'accounts.device-codes-restore',
    schedule: { onceAfterStart: true },
    run: async () => deviceCodes.restore(),
  });
  const signIn = new SignInTool({
    deviceCodes,
    accounts: { listing: async () => await accounts.list() },
    links: core.links,
    choice: core.choice,
    switchOf: core.switchOf,
    profileOf: async ferret => await homeProfileOfFerret(ctx.uses.board, ctx.uses.projects, ferret),
    need: async (ferret, chain) => await justInTime.need(ferret, chain),
    cap: signInCap,
    // The machine's own window in the profile (W1-14): Browsers opens it, runs the sign-in there and closes it.
    machine: async ask => {
      const browser = ctx.uses.browsers.current()?.signIn;
      if (browser === undefined)
        return { status: 'stopped', why: 'Browsers is not available, so the machine cannot open a window to sign in.' };
      // Each cleared node's recipe is bound to exact hosts (W1-15); one that needs approval is bound to none, so it runs nothing.
      const listed = (await accounts.list()).signIns;
      const hosts = Object.fromEntries(
        ask.chain.nodes.map(({ signIn }) => {
          const found = listed.find(each => each.id === signIn);
          const binding = found === undefined ? undefined : recipeBinding(found);
          return [signIn, binding?.kind === 'bound' ? binding.hosts : []];
        }),
      );
      return await browser.run({
        ferret: ask.ferret as FerretId,
        profile: ask.profile,
        host: ask.host,
        cleared: { signIn: ask.chain.target, nodes: ask.chain.nodes.map(node => node.signIn), hosts },
      });
    },
    // No saved account signs in at the site: the machine's own window takes one sign-in to its end as one request (docs/input-requests.md).
    fresh: async ask => {
      const browser = ctx.uses.browsers.current()?.signIn;
      if (browser?.fresh === undefined)
        return { status: 'stopped', why: 'Browsers is not available, so the machine cannot open a window to sign in.' };
      return await browser.fresh({
        ferret: ask.ferret as FerretId,
        profile: ask.profile,
        url: ask.url,
        ...(ask.signIn === undefined ? {} : { signIn: ask.signIn }),
      });
    },
    // The one-request road for a saved account reads these two facts each time: the strength in effect and any live grant.
    strength: core.signInApproval,
    covered: (ferret, chain) => justInTime.covers(ferret, chain),
  });
  core.savedFor.current = async ask => await signIn.savedFor(ask);
  // CHANGE A PASSWORD (W4-1b): the owner's one yes, then the machine's own window. A ferret can only ask (the tool); the values reach
  // Browsers only as closures that type once, and the account keeps the old password current until a fresh sign-in proves the new.
  const passwordChanges = new PasswordChanges({
    asks: new PasswordChangeAsksAdapter(asks, ctx.needs.asks),
    notifier: new AsksSignInStopNotifier(ctx.needs.asks),
    accounts: {
      listing: async () => await accounts.keyedList(),
      beginPending: async (id, host, value, key, hold) => await accounts.beginPending(id, host, value, key, hold),
      promotePending: async (id, seal) => await accounts.promotePending(id, seal),
      releasePending: (id, seal) => accounts.releasePending(id, seal),
    },
    switchOf: core.switchOf,
    values: {
      password: async (id, which) => await core.vault?.passwordFor(id, which),
      username: async id => await core.vault?.usernameFor(id),
    },
    browsers: () => ctx.uses.browsers.current()?.signIn,
    profileOf: async ferret => await homeProfileOfFerret(ctx.uses.board, ctx.uses.projects, ferret),
    stopped: async ask => await stops.raise(ask),
    audit: async event =>
      await audit.record({
        event: 'secrets.changed',
        actor: { kind: 'host' },
        cause: 'daemon',
        subject: event.account,
        outcome: event.outcome === 'changed' ? 'succeeded' : event.outcome === 'declined' ? 'refused' : 'failed',
        detail: { change: 'password', host: event.host, result: event.outcome },
      }),
    cap: new CallCap(PASSWORD_CHANGE_CALLS_PER_HOUR, SIGN_IN_CAP_WINDOW_MS, () => kernel.clock.nowMs()),
    nowMs: () => kernel.clock.nowMs(),
    ids: () => `pc_${randomUUID().replaceAll('-', '').slice(0, 24)}` as PasswordChangeId,
  });
  kernel.jobs.add({
    id: 'accounts.password-change-orphans',
    schedule: { onceAfterStart: true },
    run: async () => passwordChanges.closeOrphans(),
  });
  // `fy account run npm|docker` (W3-3a): a registry token from an api-key account, in that one program.
  const registryRun = buildRegistryRun(ctx, core, justInTime, rules, audit, async () => await accounts.list());
  const half = halfB({
    rules,
    prepareAuto: core.prepareAuto,
    phone,
    deviceCodes,
    copies,
    accountSaves,
    secureCopyHook,
    secureCopyTools: tools,
    proposalTools: proposalTools({ recipes, redact, links: core.links }),
    signInTools: {
      sign_in: signInToolHandler(signIn, redact),
      change_password: changePasswordToolHandler(passwordChanges, redact),
    },
    sessionEnded: ferret => {
      signInCap.drop(ferret);
      copies.drop(ferret);
      pageRecords.drop(ferret);
      // Its just-in-time grants end with it (W1-8); a card that cannot be closed now is swept as source-gone later.
      void justInTime.ferretEnded(ferret).catch(() => undefined);
      void stops.ferretEnded(ferret).catch(() => undefined);
      void passwordChanges.ferretEnded(ferret).catch(() => undefined);
    },
    pasteRules,
    pasteRuleStages,
    purgeFailed: error =>
      kernel.log.warn('sign-in rules: a device purge failed', {
        why: error instanceof Error ? error.message : String(error),
      }),
  });
  return {
    ...half,
    applyProjectFill: async answer => await rules.applyProjectFill(answer),
    routes: {
      ...half.routes,
      ...routeHandlers([
        ...signInGrantRoutes(justInTime, core.signInApproval),
        ...signInStopRoutes(stops),
        ...passwordChangeRoutes(passwordChanges, accounts),
        ...registryRun.routes,
      ]),
    },
    recipes,
    grants,
    justInTime,
    ownerHold: ferret =>
      holdsOwner(
        {
          inputCardOpen: id => ctx.needs.vault.inputOpen?.(id as FerretId),
          phoneApprovalOpen: id => phone.hasOpen(id),
          signInStopOpen: id => stops.hasOpen(id),
          passwordChangeOpen: id => passwordChanges.hasOpen(id),
          heldSecrets: id => copies.heldCount(id),
        },
        ferret,
      ),
  };
}
