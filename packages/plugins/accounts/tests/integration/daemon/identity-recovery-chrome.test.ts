import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { createElement } from 'react';
import { interact, mount, must, unregisterDom } from '@ferretry/app/testing';
import { padInputValue, type TypeResult } from '@ferretry/core-vault/contract';
import type { BrowserIdentityGuide } from '@ferretry/plugin-browsers/contract';
import { InputRequestService } from '../../../../../core/vault/daemon/lib/inputs/service.ts';
import { SavedLoginsThroughHook } from '../../../../../core/vault/daemon/adapters/inputs/saved-logins.ts';
import { SignInGrantsThroughHook } from '../../../../../core/vault/daemon/adapters/inputs/grants.ts';
import { LoginObserver } from '../../../../../core/vault/daemon/lib/inputs/login-observer.ts';
import { EphemeralValues } from '../../../../../core/vault/daemon/lib/inputs/ephemeral-values.ts';
import {
  type AccountKey,
  type AccountList,
  AccountListSchema,
  type IdentityLink,
  type IdentityLinksDocument,
  type SignInRuleRecord,
  factorFingerprint,
  GeneratePasswordRequestSchema,
  proposedOrder,
  RecipeStepsSchema,
  stepsRecipe,
} from '../../../contract/routes/index.ts';
import { AccountPassword } from '../../../app/features/accounts/account-password.tsx';
import { fakeClient } from '../../support/app/fake-client.ts';
import { IdentityLinks } from '../../../daemon/lib/identity-links.ts';
import { IdentityObserver } from '../../../daemon/lib/identity-observer.ts';
import { IdentityRecovery } from '../../../daemon/lib/recovery.ts';
import { SignInGrantLedger } from '../../../daemon/lib/sign-in-grants/ledger.ts';
import { RuleSignInGrants } from '../../../daemon/lib/sign-in-grants/rules.ts';
import { identityOf } from '../../../daemon/lib/vault-inputs.ts';
import { AccountsSavedLogins } from '../../../daemon/lib/saved-logins-hook.ts';
import { totpCode } from '../../../daemon/lib/totp.ts';
// The one named exemption of `scripts/validate/context-imports.ts`: the REAL Browsers stack, a real Chrome per identity.
import { IdentityBrowsers } from '../../../../browsers/daemon/pages/identities.ts';
import { BrowserSessionService } from '../../../../browsers/daemon/pages/service.ts';
import { HostTrail } from '../../../../browsers/daemon/target/sign-in/host-trail.ts';
import { TypedIdentities } from '../../../../browsers/daemon/target/sign-in/identities.ts';
import { PageInputTarget } from '../../../../browsers/daemon/target/adapter.ts';
import { PASSWORD_RULES_MAX } from '../../../../browsers/daemon/challenges/recognise.ts';
import { nodeStagedFiles } from '../../../../browsers/daemon/tools/adapters/staged-files.ts';
import { SurfaceControl } from '../../../../browsers/daemon/tools/control.ts';
import { rootFiles } from '../../../../browsers/daemon/tools/files.ts';
import { LoginRecovery } from '../../../../browsers/daemon/tools/recovery.ts';
import { BrowserTools, type BrowserToolPorts } from '../../../../browsers/daemon/tools/service.ts';
import { XvfbDisplay } from '../../../../browsers/daemon/worker/control/adapters/login-runtime.ts';
import { BrowserProfileStore } from '../../../../browsers/daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../../browsers/daemon/worker/launcher.ts';
import { browserKernel } from '../../../../browsers/tests/support/kernel.ts';
import { quietProtection } from '../../../../browsers/tests/support/no-pairing-screen.ts';
import { unprovenListenerProver } from '../../../../browsers/tests/support/listener-prover.ts';
import { launcherPorts, loginProcesses, REAL_WORKER } from '../../../../browsers/tests/support/process-workers.ts';
import { workRoots } from '../../../../browsers/tests/support/work-root.ts';
import { CLOCK, CountingSealed, daemonOver, FakeSecretCipher, MemoryLoginIndex } from '../../unit/daemon/support.ts';
import { AccountVault, LoginDirectory } from '../../unit/daemon/lib.ts';
import {
  IDP_PASSWORD,
  IDP_TOTP_PARAMETERS,
  IDP_TOTP_SEED,
  IDP_USERNAME,
  type SyntheticIdp,
  startSyntheticIdp,
} from '../../support/synthetic-idp.ts';

/**
 * THE JOURNEY OF W-124 U7, AGAINST A REAL CHROME AND A SYNTHETIC IDENTITY PROVIDER (loopback only, ports the system picks):
 * logged out → back in, automatically, with the agent never seeing a value.
 *
 * Alice signs into the IdP in the browser identity `work`, then the site through the IdP (the setup of U6). The site logs out.
 * An agent opens the site naming no identity: the graph says `work`, the real tools open it there, Browsers reads the login
 * page and Accounts' recovery presses the provider's button and alice on the chooser, with no owner card. Then the IdP logs
 * out too: with a standing rule the owner approved for alice the Vault fills her password and code on the page itself;
 * without one, ONE owner card is raised and nothing is typed. With alice in two identities the agent is told which, and
 * nothing is opened or pressed.
 *
 * Everything on the Browsers and Accounts sides is production (real launcher, real tools, real recovery loop, real hook, graph and
 * grant source), and so is the Vault's input service. Fixtures: agenda, journal, clocks, and one seam: the loopback page is
 * `http`, which the matcher's https check (docs/input-requests.md, check 10) refuses for ANY grant, so the page target claims
 * `https` for `*.localhost` while a grant is in force (the page it types into is the real one).
 */

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
const WORKERS = REAL_WORKER();
const SESSION = 's1';
const PAGE = 'p';
const agent = { kind: 'agent', sessionId: SESSION } as const;
const owner = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' } as const;

/** Binds on a port the system picks (port 0), so no other test can be holding it. */
const onSystemPort = async <T>(bind: (port: number) => T): Promise<T> => bind(0);

/** A loopback port the system picks and releases at once, for a launch that must be told its port. */
const systemPickedPort = (): number => {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
};

let root = '';
let fixture: SyntheticIdp;
let pages: IdentityBrowsers;
let tools: BrowserTools;
let control: SurfaceControl;
const surfaceEvents: { type: string; data: unknown }[] = [];
let duringDecision: (() => Promise<void>) | undefined;
let duringGuard: (() => Promise<void>) | undefined;
let duringFill: ((page: string) => Promise<void>) | undefined;

/** What the agent was shown: every tool result and card view, as the agent tools would answer it. */
const transcript: string[] = [];
/** Every synthetic credential the real Vault typed, captured inside the test's account vault seam only. */
const typed: string[] = [];
const presses: unknown[] = [];
let document: IdentityLinksDocument = { format: 1, links: [], proposals: [] };
let hook: AccountsSavedLogins;
let logins: LoginDirectory;
let trail: HostTrail;
let identities: TypedIdentities;
let inputs: InputRequestService;
let pageTarget: PageInputTarget;
let fillOutcome: TypeResult | undefined;
let listing: AccountList;
let ruleRecords: SignInRuleRecord[] = [];
let claimsHttps = false;
const pending: Promise<void>[] = [];

/** One act of the agent through the setup path: the result is what the agent reads. */
async function act(action: Parameters<IdentityBrowsers['actOnPage']>[2]): Promise<string> {
  const answer = await pages.actOnPage(SESSION, PAGE, action);
  transcript.push(inputs.scrub(SESSION, JSON.stringify(answer)));
  const page = (await pages.status(SESSION)).pages.find(each => each.name === PAGE);
  if (page !== undefined) {
    const lifetime = pages.pageLifetime(page.id);
    if (lifetime?.live === true) identities.landed(page.id, page.url, lifetime.id);
  }
  await Promise.all(pending.splice(0));
  const read = await pages.actOnPage(SESSION, PAGE, { action: 'read' });
  transcript.push(inputs.scrub(SESSION, JSON.stringify(read)));
  return 'result' in read && 'text' in read.result ? String(read.result.text) : '';
}

/** The tool an agent calls: what comes back is what it reads, so it joins the transcript. */
async function tool(call: Parameters<BrowserTools['call']>[1]): Promise<string> {
  const answer = await tools.call(agent, call);
  const said = inputs.scrub(SESSION, JSON.stringify(answer));
  transcript.push(said);
  return said;
}

/** What a page shows, as an agent's read of it. */
const pageText = async (name: string): Promise<string> =>
  await tool({ tool: 'browser.read', name }).then(said => JSON.parse(said).summary + (JSON.parse(said).output ?? ''));

const pendingCards = async () => (await inputs.list(owner, SESSION)).filter(each => each.state === 'pending');

/** The normal Vault card path, setup only: the agent raises by selector, the synthetic owner chooses the saved account. */
async function typeSaved(selector: string, role: 'username' | 'password' | 'totp'): Promise<void> {
  transcript.push(
    JSON.stringify(
      await inputs.raise(SESSION, {
        target: { kind: 'page', key: PAGE },
        prompt: 'Sign in to the synthetic IdP',
        fields: [
          {
            id: 'value',
            label: role,
            sensitivity: role === 'username' ? 'plain' : role === 'totp' ? 'code' : 'secret',
            element: { kind: 'selector', selector },
          },
        ],
        submit: 'agent',
      }),
    ),
  );
  const request = (await pendingCards()).at(-1);
  if (request === undefined) throw new Error('no synthetic input card');
  // This fixture uses HTTP loopback, where production refuses an automatic saved code: the synthetic owner supplies it.
  const code = role === 'totp' ? fixture.currentCode() : undefined;
  if (code !== undefined) typed.push(code);
  const delivered = await inputs.deliver(
    SESSION,
    request.id,
    {
      deliveryId: crypto.randomUUID(),
      observedDigest: request.observedDigest ?? '',
      submit: false,
      ...(code === undefined ? { entry: 'ALICE' as never } : { padded: padInputValue(code) }),
    },
    owner,
  );
  should(delivered.state).equal('delivered');
  transcript.push(JSON.stringify(delivered), JSON.stringify(await inputs.agentView(SESSION, request.agendaItemId, 0)));
}

/** The loopback page's facts as an https page's (and back): the one seam of this test, see the header. */
function scheme<T>(facts: T, to: 'http' | 'https'): T {
  const page = facts as unknown as {
    kind?: string;
    origin?: string;
    secure?: boolean;
    fields?: { frameOrigin: string }[];
  };
  if (page?.kind !== 'page' || page.origin === undefined || page.fields === undefined) return facts;
  const swapped = (origin: string): string => origin.replace(/^https?:/u, `${to}:`);
  return {
    ...page,
    secure: to === 'https',
    origin: swapped(page.origin),
    fields: page.fields.map(each => ({ ...each, frameOrigin: swapped(each.frameOrigin) })),
  } as unknown as T;
}

/** The graph's edges for alice's IdP sign-in in `identity` (the setup: she signed in there by hand). */
const aliceIn = (identity: string): IdentityLink => {
  const sign = listing.signIns.find(each => each.account === 'ALICE');
  return { signIn: sign?.id as never, identity, seenAt: new Date().toISOString() as never, how: 'filled' };
};

/** The form a sign-in page shows, as the matcher pins it: observed on a page opened at `path` of the IdP, in `work`. */
async function identityAtIdp(path: string, selectors: Readonly<Record<string, string>>): Promise<string> {
  const opened = await pages.openPage(SESSION, `identity-${Object.keys(selectors).join('-')}`, {
    identity: 'work',
    url: fixture.idpUrl(path),
    openedBy: { by: 'agent', sessionId: SESSION },
  });
  try {
    const fields = Object.entries(selectors).map(([id, selector]) => ({
      id,
      sensitivity: 'secret' as const,
      element: { kind: 'selector' as const, selector },
    }));
    const observed = await pageTarget.observe(SESSION as never, { kind: 'page', key: opened.id }, fields);
    if (!observed.ok) throw new Error('expected a live synthetic page');
    return identityOf(scheme(observed.facts, 'https'), fixture.idpHost) as string;
  } finally {
    await pages.closePage(SESSION, opened.id);
  }
}

/** The `next` the site's own sign-in sends the IdP: a form's action carries it, so the pinned form must too. */
const recoveryNext = (): string =>
  encodeURIComponent(
    `/authorize?client_id=site&redirect_uri=${encodeURIComponent(fixture.siteUrl('/callback'))}&state=s1`,
  );

/** A standing rule the owner approved for alice at the IdP, as the synthetic owner would have, pinning the forms it names. */
function aliceRule(
  fields: readonly ('username' | 'password' | 'totp')[],
  identities: readonly string[],
): SignInRuleRecord {
  const alice = listing.accounts.find(each => each.id === 'ALICE');
  const signIn = listing.signIns.find(each => each.account === 'ALICE');
  const factor = alice?.factors[0];
  if (alice === undefined || signIn === undefined) throw new Error('expected alice in the synthetic listing');
  return {
    body: {
      v: 1,
      id: 'sr_0123456789abcdef01234567' as never,
      revision: 1,
      signIn: signIn.id,
      surface: 'page',
      fields: [...fields],
      // W1-19b: a rule types a code only with the owner's signed opt-in.
      ...(fields.includes('totp') ? { codes: true as const } : {}),
      scope: { kind: 'any' },
      pins: {
        accountKey: undefined as never,
        account: alice.id,
        username: alice.username,
        placeKeys: [fixture.idpHost],
        factors: factorFingerprint(alice.factors),
        ...(fields.includes('totp') && factor !== undefined ? { factor: factor.id } : {}),
        identities: [...identities],
      },
      createdAt: new Date(Date.now() - 1_000).toISOString() as never,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString() as never,
      approvedBy: { deviceId: 'synthetic-owner' as never },
    },
    proof: {} as never,
    usage: { count: 0 },
  } as SignInRuleRecord;
}

describe.if(process.platform === 'linux')('logged out → back in, with no value reaching the agent (W-124 U7)', () => {
  beforeAll(async () => {
    if (chrome === null) throw new Error('this test needs a real Chrome on PATH (the dev shell has it)');
    root = await mkdtemp(join(tmpdir(), 'ferretry-identity-recovery-'));
    await mkdir(join(root, 'work', '.fy'), { recursive: true });
    fixture = await startSyntheticIdp(onSystemPort);

    // Accounts: alice at the IdP (password + a one-time-code key) and the site that goes through her.
    const index = new MemoryLoginIndex();
    const sealed = new CountingSealed();
    const cipher = new FakeSecretCipher();
    logins = new LoginDirectory(index, sealed, cipher, CLOCK);
    await logins.accounts.putAccount('ALICE', {
      label: 'Alice at the IdP',
      username: IDP_USERNAME,
      password: IDP_PASSWORD,
    });
    const target = await logins.accounts.seedTarget('ALICE');
    await logins.accounts.addSeed(target.key, IDP_TOTP_SEED, { params: IDP_TOTP_PARAMETERS });
    await logins.accounts.addSignIn('ALICE', {
      place: { kind: 'site', domains: [fixture.idpHost], match: [fixture.idpHost] },
    });
    await logins.accounts.putAccount('THE_SITE', { label: 'The site, with the IdP' });
    await logins.accounts.addSignIn('THE_SITE', {
      place: { kind: 'site', domains: [fixture.siteHost], match: [fixture.siteHost] },
      method: { kind: 'google', via: 'ALICE' },
    });
    const real = await logins.accounts.list();
    const aliceSignIn = real.signIns.find(each => each.account === 'ALICE');
    // `via.signIn` is the listing's own word, from the real provider table; the test's provider is not in it, so it is named here.
    listing = AccountListSchema.parse({
      v: 1,
      health: 'ready',
      accounts: real.accounts,
      signIns: real.signIns.map(each =>
        each.account === 'THE_SITE' ? { ...each, via: { ...each.via, signIn: aliceSignIn?.id } } : each,
      ),
    });
    const links = new IdentityLinks({
      store: {
        read: async () => document,
        write: async next => {
          document = next;
        },
      },
      accounts: { listing: async () => listing },
      clock: CLOCK,
      redact: async text => text,
    });
    const observer = new IdentityObserver({ links, accounts: { list: async () => listing }, nowMs: Date.now });
    const accountVault = new AccountVault(index, sealed, cipher);
    const ledger = new SignInGrantLedger();
    // Synthetic owner approvals only: the real rule grant source reads an in-memory rule/proof service.
    const ruleGrants = new RuleSignInGrants({
      // W1-12: a page rule fills only while its account reads Use automatically; this world has that switch on.
      switchAuto: () => true,
      ledger,
      keys: async account =>
        (await logins.accounts.seedTarget(account).catch(() => undefined))?.key as AccountKey | undefined,
      clock: { now: Date.now },
      stampedProject: async () => undefined,
      rules: {
        fillable: () => ruleRecords,
        verified: () => true,
        fillCheck: async () => 'ok',
        used: async () => undefined,
        suspend: async (id, because) => {
          ruleRecords = ruleRecords.map(each =>
            each.body.id === id ? { ...each, suspended: { at: new Date().toISOString() as never, because } } : each,
          );
        },
        scriptedOn: async () => undefined,
        scriptedEverywhere: async () => undefined,
      },
    });
    const grants = ruleGrants;
    hook = new AccountsSavedLogins({
      logins,
      vault: {
        fill: async (...args) => {
          const value = await accountVault.fill(...args);
          if (args[1] !== 'username') typed.push(value);
          return value;
        },
      },
      choice: { of: async () => ({ defaults: {} }) },
      identities: observer,
      grants,
    });
    // The recovery Accounts hands Browsers; its provider-host table is the test's, the product's names real providers.
    const recovery = new IdentityRecovery({
      links,
      accounts: { list: async () => listing },
      audit: async press => void presses.push(press),
      providerHosts: { google: [fixture.idpHost] },
      // The owner's standing approval covers this chain: the press is theirs already.
      chainCovered: async () => true,
      signedIn: async ask => observer.signedIn(ask),
      walled: async ask => observer.walled(ask),
    });

    // Browsers: the real launcher and a real Chrome per identity.
    trail = new HostTrail(
      report => void pending.push(observer.noticed(report)),
      () => new Date().toISOString(),
    );
    identities = new TypedIdentities(Date.now, trail);
    const launcher = new NodeSessionBrowserLauncher(
      new BrowserProfileStore(root),
      WORKERS.start,
      launcherPorts(),
      {
        FY_CHROME_BIN: chrome,
        PATH: process.env.PATH,
        HOME: join(root, 'home'),
        FONTCONFIG_FILE: process.env.FONTCONFIG_FILE,
      },
      undefined,
      {
        stageDirectory: join(root, 'stage'),
        listenerProver: unprovenListenerProver(),
        mode: async () => 'headless',
        cdpPort: async () => systemPickedPort(),
        ports: async () => ({
          kind: 'fixed',
          ports: {
            cdp: systemPickedPort(),
            relay: systemPickedPort(),
            vnc: systemPickedPort(),
          },
        }),
        proxy: async () => undefined,
        identityDisplay: () =>
          new XvfbDisplay({
            executable: () => undefined,
            authorityDirectory: join(root, 'display'),
            processes: loginProcesses(),
          }),
        display: new XvfbDisplay({
          executable: () => undefined,
          authorityDirectory: join(root, 'display'),
          processes: loginProcesses(),
        }),
      },
    );
    pages = new IdentityBrowsers({
      maxRunning: () => 2,
      configured: () => true,
      make: (identity, quota) =>
        new BrowserSessionService(
          { get: async id => (id === SESSION ? {} : undefined) },
          launcher,
          () => Date.now(),
          undefined,
          undefined,
          { closed: (_session, page, lifetime) => identities.closed(page, lifetime) },
          identity,
          quota,
        ),
    });
    let filling = false;
    pageTarget = new PageInputTarget(
      {
        inputOnPage: (ferret, key, work) =>
          pages.inputOnPage(ferret, key, async (port, page, lifetime) => {
            const intervene = filling ? duringFill : undefined;
            if (filling) duringFill = undefined;
            await intervene?.(page);
            return await work(port, page, lifetime);
          }),
        isTakenOver: (ferret, page) => tools.isTakenOver(ferret, page),
      },
      { allows: async () => true },
    );
    const clock = { now: Date.now };
    const values = new EphemeralValues(clock);
    const saved = new SavedLoginsThroughHook(() => hook);
    let card = 0;
    // The Vault's real login observer: it hears what the agent does to a page (below), as the daemon wires it.
    const watcher = new LoginObserver({
      sink: { observeSignIn: async () => undefined },
      probe: { where: async () => undefined, shows: async () => undefined },
      now: Date.now,
      sleep: async ms => await Bun.sleep(ms),
    });
    inputs = new InputRequestService({
      observer: watcher,
      target: {
        observe: async (session, targetSpec, fields) => {
          const looked = await pageTarget.observe(session as never, targetSpec, fields);
          return claimsHttps && looked.ok ? { ...looked, facts: scheme(looked.facts, 'https') } : looked;
        },
        type: async (session, targetSpec, fields, submit, expected, options) => {
          filling = true;
          try {
            fillOutcome = await pageTarget.type(
              session as never,
              targetSpec,
              fields,
              submit,
              scheme(expected, 'http'),
              options,
            );
            return fillOutcome;
          } finally {
            filling = false;
          }
        },
      },
      agenda: {
        raise: async () => ({ ok: true, id: `A${++card}` as never }),
        close: async () => undefined,
        promptOf: async () => 'Synthetic IdP',
      },
      notifier: {
        tell: async (_session, _card, message) => {
          transcript.push(message);
        },
      },
      journal: {
        publish: async (_session, event) => {
          transcript.push(JSON.stringify(event));
        },
        history: async () => [],
      },
      audit: {
        record: async entry => {
          transcript.push(JSON.stringify(entry));
        },
        saved: async () => undefined,
        stored: async () => undefined,
      },
      clock,
      ids: { requestId: () => crypto.randomUUID().replaceAll('-', '') },
      timers: { after: async () => await new Promise<void>(() => undefined) },
      sessions: { ended: async session => session !== SESSION, all: async () => [SESSION] },
      values,
      redact: async text => values.scrubAll(text),
      logins: saved,
      choice: saved,
      grants: new SignInGrantsThroughHook(() => hook),
    });

    // The real agent tools over the real pages, with the recovery wired as the daemon wires it.
    const kernel = browserKernel({ secrets: [] });
    const work = join(root, 'work');
    control = new SurfaceControl(
      { publish: async (_session, type, data) => void surfaceEvents.push({ type, data }), history: async () => [] },
      { now: () => Date.now() },
    );
    tools = new BrowserTools({
      browser: pages as unknown as BrowserToolPorts['browser'],
      control,
      kernel: kernel.kernel,
      policy: { allows: async () => true },
      files: rootFiles(workRoots(work, join(work, '.fy')), nodeStagedFiles(join(root, 'upload'), clock as never)),
      binaryName: 'fy',
      protection: quietProtection(),
      typedIdentities: identities,
      pageActs: { acted: (session, script) => watcher.acted(session, 'browser', script) },
      recovery: new LoginRecovery({
        guide: () =>
          ({
            identityFor: async host => await recovery.identityFor(host),
            names: async ask => await recovery.names(ask),
            // What W1-14 added to the guide: the page's sign-in proof, the log of a sign-back-in and the profile's turn.
            root: async ask => await recovery.root(ask),
            beginSignIn: async ask => await recovery.beginSignIn(ask),
            signedBack: async ask => await recovery.signedBack(ask),
            signedIn: async ask => await recovery.signedIn(ask),
            walled: async ask => await recovery.walled(ask),
            next: async ask => {
              const next = await recovery.next(ask);
              // The read-only probe (does this page need a sign-in at all?) is not the decision the test interrupts.
              if (ask.probe === true) return next;
              const intervene = duringDecision;
              duringDecision = undefined;
              await intervene?.();
              return next;
            },
          }) satisfies BrowserIdentityGuide,
        browser: {
          pageLifetime: page => pages.pageLifetime(page),
          status: session => pages.status(session),
          actOnPage: (session, key, action, guard) =>
            pages.actOnPage(
              session,
              key,
              action,
              async page =>
                await guard?.({
                  ...page,
                  login: async names => {
                    const facts = await page.login?.(names);
                    if (action.action === 'click') {
                      const intervene = duringGuard;
                      duringGuard = undefined;
                      await intervene?.();
                    }
                    return facts;
                  },
                }),
            ),
        },
        act: kernel.kernel.act,
        nowMs: () => Date.now(),
        sleep: async ms => await Bun.sleep(ms),
        profileOf: async (session, key) => await pages.profileOf(session, key),
        // As Browsers wires it: the recovery's own page reads go to the host trail.
        landed: (page, url, lifetime) => identities.landed(page, url, lifetime),
        raise: async (ferret, raise) => {
          const view = await inputs.raise(ferret, raise);
          transcript.push(JSON.stringify(view));
          if (view.state === 'delivered') return { outcome: 'filled', settled: Promise.resolve('refused' as const) };
          if (view.state !== 'pending') return { outcome: 'refused', settled: Promise.resolve('refused' as const) };
          // As the product wires it: the recovery waits for the OWNER's card to leave `pending`, and only a delivered one is an answer.
          const settled = (async (): Promise<'answered' | 'refused'> => {
            for (;;) {
              const state = await inputs.requestState(view.id);
              if (state !== 'pending' && state !== 'delivering') return state === 'delivered' ? 'answered' : 'refused';
              await Bun.sleep(50);
            }
          })();
          return { outcome: 'asked', settled, request: view.id };
        },
      }),
    });
  }, 60_000);

  afterAll(async () => {
    await pages?.closeAll();
    fixture?.stop();
    if (root !== '') await rm(root, { recursive: true, force: true });
  });

  it.serial(
    'should press the chooser, with no owner card, and say it could not confirm the sign-in, when the site logs out and the agent names no identity',
    async () => {
      // Arrange — the setup of U6: alice signs into the IdP in the identity `work` (saved password, then her code), then the site through it.
      const opened = await pages.openPage(SESSION, PAGE, { identity: 'work', url: fixture.idpUrl('/login') });
      const lifetime = pages.pageLifetime(opened.id);
      if (lifetime === undefined) throw new Error('expected the opened page lifetime');
      identities.landed(opened.id, opened.url, lifetime.id);
      await typeSaved('#username', 'username');
      await typeSaved('#password', 'password');
      await act({ action: 'click', selector: '#submit' });
      await typeSaved('#code', 'totp');
      await act({ action: 'click', selector: '#submit' });
      should(await act({ action: 'navigate', url: fixture.idpUrl('/home') })).containEql('IdP: signed in as');
      should(document.links.map(each => each.identity)).eql(['work']);
      await act({ action: 'navigate', url: fixture.siteUrl('/') });
      await act({ action: 'click', selector: '#signin' });
      should(await act({ action: 'click', selector: '#choose-alice' })).containEql('Site: signed in as');

      // Act — the site logs out; the agent opens it naming no identity.
      await act({ action: 'navigate', url: fixture.siteUrl('/logout') });
      const opening = await tool({ tool: 'browser.open', name: 'site', url: fixture.siteUrl('/') });

      // Assert — it landed in `work` and was signed back in through the provider's button and alice on the chooser; no card.
      should(opening).containEql('in identity work');
      // W1-14: "signed back in" is logged only on the identity observer's proof, which is a saved login the Vault typed into this
      // page. A chooser round trip through a provider session that is still live types nothing, so it is NOT proof: the page is
      // signed in (read below), recovery says it could not confirm that and logs nothing (fail closed, a declared gap).
      should(opening).containEql('could not confirm you are signed in');
      should(opening).not.containEql('signed back in');
      should(await pageText('site')).containEql('Site: signed in as');
      should((await pages.status(SESSION)).pages.find(each => each.name === 'site')?.identity).equal('work');
      should(await pendingCards()).eql([]);
      should(presses.map(each => (each as { step: string }).step)).eql(['provider-button', 'account-chooser']);
      should(JSON.stringify(presses)).not.containEql(IDP_PASSWORD);
    },
    180_000,
  );

  it.serial(
    'should raise ONE owner card and type nothing when the IdP is logged out too and no standing rule covers alice',
    async () => {
      // Arrange — the IdP logs out (in `work`) and the site too; no rule.
      const typedBefore = typed.length;
      await act({ action: 'navigate', url: fixture.idpUrl('/logout') });
      await act({ action: 'navigate', url: fixture.siteUrl('/logout') });

      // Act
      const opening = await tool({ tool: 'browser.open', name: 'site2', url: fixture.siteUrl('/') });

      // Assert — recovery reached the IdP's login, raised the Vault's card for the owner and typed nothing.
      should(opening).containEql('No standing rule covers it');
      const cards = await pendingCards();
      should(cards).have.length(1);
      should(typed.length).equal(typedBefore);
      const username = await pages.scriptOnPage(SESSION, 'site2', {
        source: '() => document.querySelector("#username").value',
      });
      should(username.text).equal('""');
      await inputs.cancel(SESSION, (cards[0] as { id: string }).id, owner);
    },
    120_000,
  );

  it.serial(
    'should fill alice’s password and code through the Vault under a standing rule, and the agent sees no value',
    async () => {
      // Arrange — the owner approved alice's IdP sign-in as a standing rule (password and code); still logged out at the IdP.
      claimsHttps = true;
      const key = (await logins.accounts.seedTarget('ALICE')).key as AccountKey;
      const rule = aliceRule(
        ['username', 'password', 'totp'],
        [
          await identityAtIdp(`/login?next=${recoveryNext()}`, { username: '#username', password: '#password' }),
          await identityAtIdp(`/totp?next=${recoveryNext()}`, { totp: '#code' }),
        ],
      );
      ruleRecords = [{ ...rule, body: { ...rule.body, pins: { ...rule.body.pins, accountKey: key } } }];
      const typedBefore = typed.length;
      await act({ action: 'navigate', url: fixture.siteUrl('/logout') });

      // Act
      const opening = await tool({ tool: 'browser.open', name: 'site3', url: fixture.siteUrl('/') });
      claimsHttps = false;

      // Assert — signed back in at the site, her password and a code were typed by the Vault, and none reached the agent.
      should(await pageText('site3')).containEql('Site: signed in as');
      should(opening).containEql('signed back in');
      should(typed.length).be.aboveOrEqual(typedBefore + 2);
      should(await pendingCards()).eql([]);
      const everything = [transcript.join('\n'), JSON.stringify(presses), JSON.stringify(document)].join('\n');
      for (const value of [
        IDP_PASSWORD,
        IDP_TOTP_SEED,
        ...typed,
        totpCode(IDP_TOTP_SEED, IDP_TOTP_PARAMETERS, Date.now()) ?? '?',
      ])
        should(everything).not.containEql(value);
    },
    180_000,
  );

  it.serial(
    'should leave signed-in pages and provider username links alone',
    async () => {
      for (const path of ['/signed-in-provider-link', '/provider-profile', '/prefix']) {
        const before = presses.length;
        const handed = surfaceEvents.filter(each => each.type === 'surface.asked').length;
        const cards = (await pendingCards()).length;
        await tool({ tool: 'browser.open', name: 'unrelated', url: fixture.siteUrl(path) });
        should(presses.length).equal(before);
        should((await pendingCards()).length).equal(cards);
        should(surfaceEvents.filter(each => each.type === 'surface.asked').length).equal(handed);
        await pages.closePage(SESSION, 'unrelated');
      }
    },
    120_000,
  );

  it.serial(
    'should stop after a provider click whose real landing origin or path differs from its declared destination',
    async () => {
      for (const path of ['/wrong-destination', '/wrong-path', '/hijacked']) {
        const before = presses.length;
        const typedBefore = typed.length;
        const opening = await tool({ tool: 'browser.open', name: 'misdirected', url: fixture.siteUrl(path) });
        should(opening).containEql('outside the authorized sign-in destination');
        should(presses.length).equal(before + 1);
        should(typed.length).equal(typedBefore);
        should(await pendingCards()).eql([]);
        await pages.closePage(SESSION, 'misdirected');
      }
    },
    120_000,
  );

  it.serial(
    'should deliver verification to the existing owner handoff without a form or an automated tap',
    async () => {
      const before = presses.length;
      const askedBefore = surfaceEvents.filter(each => each.type === 'surface.asked').length;
      const opening = await tool({ tool: 'browser.open', name: 'verification', url: fixture.siteUrl('/verify') });
      should(opening).containEql('handed to the owner');
      should(surfaceEvents.filter(each => each.type === 'surface.asked').length).equal(askedBefore + 1);
      should(presses.length).equal(before);
      should(await pendingCards()).eql([]);
      // The owner gives the page back: the recovery holds this profile's turn until they do, and the next test needs it free.
      const row = (await pages.status(SESSION)).pages.find(each => each.name === 'verification');
      if (row === undefined) throw new Error('expected the handed-over page');
      await control.handback(SESSION, { surface: 'browser', id: row.id });
      await pages.closePage(SESSION, 'verification');
      // The recovery notices the hand-back on its next poll (HAND_BACK_POLL_MS, 2 s), re-reads the closed page and lets go.
      await Bun.sleep(8_000);
    },
    120_000,
  );

  it.serial(
    'should refuse a queued recovery press after owner takeover',
    async () => {
      await act({ action: 'navigate', url: fixture.siteUrl('/logout') });
      duringDecision = async () => {
        const row = (await pages.status(SESSION)).pages.find(each => each.name === 'taken');
        if (row === undefined) throw new Error('expected recovery page');
        await control.takeover(SESSION, { surface: 'browser', id: row.id }, { by: 'local' });
      };
      await should(tool({ tool: 'browser.open', name: 'taken', url: fixture.siteUrl('/') })).be.rejectedWith(
        /taken over/,
      );
      const read = await pages.actOnPage(SESSION, 'taken', { action: 'read' });
      should('result' in read ? read.result.url : '').equal(fixture.siteUrl('/'));
      should(await pendingCards()).eql([]);
      await pages.closePage(SESSION, 'taken');
    },
    120_000,
  );

  it.serial(
    'should press nothing when takeover lands during the live login re-read',
    async () => {
      duringGuard = async () => {
        const row = (await pages.status(SESSION)).pages.find(each => each.name === 'guard-taken');
        if (row === undefined) throw new Error('expected recovery page');
        await control.takeover(SESSION, { surface: 'browser', id: row.id }, { by: 'local' });
      };
      await should(tool({ tool: 'browser.open', name: 'guard-taken', url: fixture.siteUrl('/') })).be.rejectedWith(
        /taken over/,
      );
      const read = await pages.actOnPage(SESSION, 'guard-taken', { action: 'read' });
      should('result' in read ? read.result.url : '').equal(fixture.siteUrl('/'));
      should(await pendingCards()).eql([]);
      await pages.closePage(SESSION, 'guard-taken');
    },
    120_000,
  );

  it.serial(
    'should type nothing when an ordinary agent login grant is taken over after its page check but before the queued fill',
    async () => {
      await pages.openPage(SESSION, 'fill-taken', {
        identity: 'work',
        url: fixture.idpUrl('/login'),
        openedBy: { by: 'agent', sessionId: SESSION },
      });
      const aliceSignIn = listing.signIns.find(each => each.account === 'ALICE');
      claimsHttps = true;
      const checked = await tools.pageFor(agent, 'fill-taken');
      // The owner's standing rule for alice's password form here: the grant the takeover lands in the middle of.
      const passwordField = [
        { id: 'password', sensitivity: 'secret', element: { kind: 'selector', selector: '#password' } },
      ] as const;
      const seen = await pageTarget.observe(SESSION as never, { kind: 'page', key: checked.id }, passwordField);
      if (!seen.ok) throw new Error('expected live synthetic login');
      const rule = aliceRule(['password'], [identityOf(scheme(seen.facts, 'https'), fixture.idpHost) as string]);
      const aliceKey = (await logins.accounts.seedTarget('ALICE')).key as AccountKey;
      ruleRecords = [{ ...rule, body: { ...rule.body, pins: { ...rule.body.pins, accountKey: aliceKey } } }];
      duringFill = async page => {
        await control.takeover(SESSION, { surface: 'browser', id: page }, { by: 'local' });
      };
      // Raise is the ordinary agent card path. Takeover lands inside the grant write's queue turn, after observation.
      const view = await inputs.raise(SESSION, {
        prompt: 'Sign in at the synthetic provider',
        submit: 'agent',
        target: { kind: 'page', key: checked.id },
        secretHint: aliceSignIn?.id,
        fields: [{ id: 'password', sensitivity: 'secret', element: { kind: 'selector', selector: '#password' } }],
      });
      claimsHttps = false;
      should(duringFill).equal(undefined);
      should(await tools.isTakenOver(SESSION, checked.id)).be.true();
      should(view.state).not.equal('delivered');
      const value = await pages.scriptOnPage(SESSION, 'fill-taken', {
        source: '() => document.querySelector("#password").value.length',
      });
      should(value.text).equal('0');
      for (const card of await pendingCards()) await inputs.cancel(SESSION, card.id, owner);
      ruleRecords = [];
      await pages.closePage(SESSION, 'fill-taken');
    },
    120_000,
  );

  it.serial(
    'should leave the rule approval intact after takeover, and fill on a later retry',
    async () => {
      const alice = listing.accounts.find(each => each.id === 'ALICE');
      const signIn = listing.signIns.find(each => each.account === 'ALICE');
      if (alice === undefined || signIn === undefined) throw new Error('expected synthetic approval');
      const opened = await pages.openPage(SESSION, 'retry-rule', {
        identity: 'work',
        url: fixture.idpUrl('/login'),
        openedBy: { by: 'agent', sessionId: SESSION },
      });
      const fields = [
        { id: 'password', sensitivity: 'secret', element: { kind: 'selector', selector: '#password' } },
      ] as const;
      const target = { kind: 'page', key: opened.id } as const;
      const observed = await pageTarget.observe(SESSION as never, target, fields);
      if (!observed.ok) throw new Error('expected live synthetic login');
      const key = (await logins.accounts.seedTarget('ALICE')).key as AccountKey;
      const rule = aliceRule(['password'], [identityOf(scheme(observed.facts, 'https'), fixture.idpHost) as string]);
      ruleRecords = [{ ...rule, body: { ...rule.body, pins: { ...rule.body.pins, accountKey: key } } }];
      const request: Parameters<InputRequestService['raise']>[1] = {
        prompt: 'Synthetic provider',
        submit: 'agent',
        target,
        secretHint: signIn.id,
        fields: [...fields],
      };
      claimsHttps = true;
      duringFill = async page => {
        await control.takeover(SESSION, { surface: 'browser', id: page }, { by: 'local' });
      };
      fillOutcome = undefined;
      try {
        const refused = await inputs.raise(SESSION, request);
        should(duringFill).equal(undefined);
        should(fillOutcome).equal('target_changed');
        should(refused.state).equal('pending');
        should(ruleRecords[0]?.suspended).equal(undefined);
        const value = await pages.scriptOnPage(SESSION, opened.id, {
          source: '() => document.querySelector("#password").value.length',
        });
        should(value.text).equal('0');
        for (const card of await pendingCards()) await inputs.cancel(SESSION, card.id, owner);
        await control.handback(SESSION, { surface: 'browser', id: opened.id });
        fillOutcome = undefined;
        await inputs.raise(SESSION, request);
        should(fillOutcome).equal('typed');
      } finally {
        claimsHttps = false;
        for (const card of await pendingCards()) await inputs.cancel(SESSION, card.id, owner);
        await pages.closePage(SESSION, opened.id);
        ruleRecords = [];
      }
    },
    120_000,
  );

  it.serial(
    'should refuse a decision after the document changes or its page name is reused',
    async () => {
      for (const replace of [false, true]) {
        duringDecision = async () => {
          if (replace) {
            await pages.closePage(SESSION, 'changed');
            await pages.openPage(SESSION, 'changed', { identity: 'work', url: fixture.siteUrl('/escaped') });
          } else await pages.actOnPage(SESSION, 'changed', { action: 'navigate', url: fixture.siteUrl('/escaped') });
        };
        await should(tool({ tool: 'browser.open', name: 'changed', url: fixture.siteUrl('/') })).be.rejected();
        should(await pendingCards()).eql([]);
        const read = await pages.actOnPage(SESSION, 'changed', { action: 'read' });
        should('result' in read ? read.result.url : '').equal(fixture.siteUrl('/escaped'));
        await pages.closePage(SESSION, 'changed');
      }
    },
    120_000,
  );

  it.serial(
    'should tell the agent which identities hold alice, and open and press nothing, when two do',
    async () => {
      // Arrange — alice is signed into the IdP in a second identity as well.
      document = { ...document, links: [...document.links, aliceIn('other')] };
      const before = presses.length;
      const pagesBefore = (await pages.status(SESSION)).pages.length;

      // Act
      const opening = await tool({ tool: 'browser.open', name: 'site4', url: fixture.siteUrl('/') });

      // Assert
      should(opening).containEql('more than one browser identity (other, work)');
      should(presses.length).equal(before);
      should((await pages.status(SESSION)).pages.length).equal(pagesBefore);
    },
    120_000,
  );

  it.serial(
    'should carry HTML bounds and late passwordrules through a real browser and approved recipe into generation, preserving the seal on refusal',
    async () => {
      const click = async (element: Element | null) =>
        await interact(() => (must(element, 'generator button') as HTMLElement).click());
      for (const { minimum, rulesOnly, oversize } of [
        { minimum: 10, rulesOnly: false, oversize: false },
        { minimum: 10000, rulesOnly: false, oversize: false },
        { minimum: 10, rulesOnly: true, oversize: false },
        { minimum: 10000, rulesOnly: true, oversize: false },
        // A rule too long to read whole: the page sends no text and no limits, only a refusal.
        { minimum: 10, rulesOnly: true, oversize: true },
      ]) {
        // The site's effective length and alphabet clauses follow more than 128 characters of valid rules.
        const rules = oversize
          ? `${' '.repeat(PASSWORD_RULES_MAX + 1)}maxlength: 12; allowed: digit`
          : rulesOnly
            ? `${'required: digit; '.repeat(12)}minlength: ${String(minimum)}; maxlength: 12; allowed: digit`
            : 'allowed: lower, upper, digit';
        const bounds = rulesOnly ? '' : `minlength="${String(minimum)}" ${minimum === 10 ? 'maxlength="12"' : ''}`;
        const server = Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          fetch: () =>
            new Response(
              `<form><label>Password<input type="password" autocomplete="current-password" ${bounds} passwordrules="${rules}"></label></form>`,
              { headers: { 'content-type': 'text/html' } },
            ),
        });
        const url = new URL(server.url);
        const opened = await pages.openPage(SESSION, 'limits', { identity: 'work', url: url.href });
        const index = new MemoryLoginIndex();
        const sealed = new CountingSealed();
        const w = daemonOver(index, sealed);
        await w.directory.putAccount('LIMITED', { label: 'Limited site', password: 'prior-working-password' });
        const signIn = await w.directory.addSignIn('LIMITED', {
          place: { kind: 'site', domains: [url.hostname], match: [url.hostname] },
        });
        let observed = false;
        const guide: BrowserIdentityGuide = {
          identityFor: async () => ({ identity: 'work' }),
          names: async () => [],
          beginSignIn: async () => ({ release: () => undefined }),
          next: async () => ({ do: 'hand-over' }),
          seen: async ask => {
            const steps = RecipeStepsSchema.parse(proposedOrder(undefined, ask.steps));
            if (oversize) should(steps[0]?.limits).eql({ unreadable: true });
            else {
              should(steps[0]?.limits?.minLength).equal(minimum);
              should(steps[0]?.limits?.classes).eql(rulesOnly ? ['digit'] : ['upper', 'lower', 'digit']);
              if (rulesOnly || minimum === 10) should(steps[0]?.limits?.maxLength).equal(12);
            }
            await w.directory.proposeSignIn(signIn.id, {
              id: 'rp_0000000000000001',
              recipe: stepsRecipe(steps),
              steps,
              why: 'Observed sign-in steps',
              sessionId: SESSION,
              proposedAt: CLOCK.now(),
            });
            await w.directory.decideSignIn(signIn.id, 'rp_0000000000000001', 'approve');
            observed = true;
          },
        };
        let view: Awaited<ReturnType<typeof mount>> | undefined;
        try {
          const recovery = new LoginRecovery({
            guide: () => guide,
            browser: pages,
            act: browserKernel().kernel.act,
            raise: async () => {
              throw new Error('no input is needed to read limits');
            },
            sleep: async () => undefined,
            nowMs: Date.now,
            profileOf: async () => 'work',
          });
          await recovery.recover(
            { sessionId: SESSION, page: opened.id, identity: 'work', from: url.host, origin: url.origin },
            {
              lifetime: pages.pageLifetime(opened.id),
              guard: () => undefined,
              handOver: async () => undefined,
            },
          );
          should(observed).be.true();
          const listing = await w.directory.list();
          const before = JSON.stringify(index.accounts);
          const beforeSealed = JSON.stringify(await sealed.read());
          const transport = fakeClient(call =>
            w.directory.generatePassword('LIMITED', GeneratePasswordRequestSchema.parse(call.body)),
          );
          view = await mount(
            createElement(AccountPassword, {
              account: must(listing.accounts[0], 'limited account'),
              signIns: listing.signIns,
              client: transport.client,
              busy: false,
              onSaved: () => undefined,
            }),
          );
          // Open, make, confirm replacement. No owner types a bound or a rule, and the daemon really generates and seals.
          await click(view.container.querySelector('[data-accounts-generator-open]'));
          await click(view.container.querySelector('[data-accounts-generator-make]'));
          await click(view.container.querySelector('[data-accounts-generator-make]'));
          await interact(async () => await new Promise(resolve => setTimeout(resolve, 0)));
          should(transport.calls.length).equal(oversize ? 0 : 1);
          if (oversize) {
            should(view.container.textContent).containEql('could not be read in full');
            should(JSON.stringify(index.accounts)).equal(before);
            should(JSON.stringify(await sealed.read())).equal(beforeSealed);
            should(await w.vault.fill('LIMITED', 'password', 0)).equal('prior-working-password');
          } else if (minimum === 10) {
            const password = await w.vault.fill('LIMITED', 'password', 0);
            should(password.length).be.within(10, 12);
            should(password).match(rulesOnly ? /^\d+$/u : /^[A-Za-z0-9]+$/u);
            should(view.container.textContent).containEql('12 characters');
          } else {
            should(view.container.textContent).containEql('more than 1024 characters');
            should(JSON.stringify(index.accounts)).equal(before);
            should(JSON.stringify(await sealed.read())).equal(beforeSealed);
            should(await w.vault.fill('LIMITED', 'password', 0)).equal('prior-working-password');
          }
        } finally {
          await view?.unmount();
          await unregisterDom();
          await pages.closePage(SESSION, opened.id);
          server.stop(true);
        }
      }
    },
    120_000,
  );
});
