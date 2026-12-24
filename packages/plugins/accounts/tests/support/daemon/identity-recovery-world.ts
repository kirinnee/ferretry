import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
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
} from '../../../contract/routes/index.ts';
import { IdentityLinks } from '../../../daemon/lib/identity-links.ts';
import { IdentityObserver } from '../../../daemon/lib/identity-observer.ts';
import { IdentityRecovery } from '../../../daemon/lib/recovery.ts';
import { SignInGrantLedger } from '../../../daemon/lib/sign-in-grants/ledger.ts';
import { RuleSignInGrants } from '../../../daemon/lib/sign-in-grants/rules.ts';
import { identityOf } from '../../../daemon/lib/vault-inputs.ts';
import { AccountsSavedLogins } from '../../../daemon/lib/saved-logins-hook.ts';
// The one named exemption of `scripts/validate/context-imports.ts`: the REAL Browsers stack, a real Chrome per identity.
import { IdentityBrowsers } from '../../../../browsers/daemon/pages/identities.ts';
import { BrowserSessionService } from '../../../../browsers/daemon/pages/service.ts';
import { HostTrail } from '../../../../browsers/daemon/target/sign-in/host-trail.ts';
import { TypedIdentities } from '../../../../browsers/daemon/target/sign-in/identities.ts';
import { PageInputTarget } from '../../../../browsers/daemon/target/adapter.ts';
import { nodeStagedFiles } from '../../../../browsers/daemon/tools/adapters/staged-files.ts';
import { SurfaceControl } from '../../../../browsers/daemon/tools/control.ts';
import { rootFiles } from '../../../../browsers/daemon/tools/files.ts';
import { LoginRecovery } from '../../../../browsers/daemon/tools/recovery.ts';
import { BrowserTools, type BrowserToolPorts } from '../../../../browsers/daemon/tools/service.ts';
import { XvfbDisplay } from '../../../../browsers/daemon/worker/control/adapters/login-runtime.ts';
import { BrowserProfileStore } from '../../../../browsers/daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../../browsers/daemon/worker/launcher.ts';
import { wallClock } from '../../../../browsers/tests/support/wall-clock.ts';
import { browserKernel } from '../../../../browsers/tests/support/kernel.ts';
import { quietProtection } from '../../../../browsers/tests/support/no-pairing-screen.ts';
import { unprovenListenerProver } from '../../../../browsers/tests/support/listener-prover.ts';
import { launcherPorts, loginProcesses, REAL_WORKER } from '../../../../browsers/tests/support/process-workers.ts';
import { workRoots } from '../../../../browsers/tests/support/work-root.ts';
import { CLOCK, CountingSealed, FakeSecretCipher, MemoryLoginIndex } from '../../unit/daemon/support.ts';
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
export const SESSION = 's1';
export const PAGE = 'p';
export const agent = { kind: 'agent', sessionId: SESSION } as const;
export const owner = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' } as const;

/** Binds on a port the system picks (port 0), so no other test can be holding it. */
const onSystemPort = async <T>(bind: (port: number) => T): Promise<T> => bind(0);

/** A loopback port the system picks and releases at once, for a launch that must be told its port. */
const systemPickedPort = (): number => {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
};

/** What a test changes while the world runs: the owner's rules, the graph, and what happens in the middle of a step. */
interface WorldState {
  document: IdentityLinksDocument;
  ruleRecords: SignInRuleRecord[];
  claimsHttps: boolean;
  fillOutcome: TypeResult | undefined;
  duringDecision: (() => Promise<void>) | undefined;
  duringGuard: (() => Promise<void>) | undefined;
  duringFill: ((page: string) => Promise<void>) | undefined;
}

const cleanState = (): WorldState => ({
  document: { format: 1, links: [], proposals: [] },
  ruleRecords: [],
  claimsHttps: false,
  fillOutcome: undefined,
  duringDecision: undefined,
  duringGuard: undefined,
  duringFill: undefined,
});

export const state: WorldState = cleanState();
/** The profile turns a recovery holds now: it lets go only when it is over, the owner's part included. */
const turns = new Set<object>();
export const recoveriesRunning = (): number => turns.size;

/** Waits until every recovery has let go of its profile turn (it notices a hand-back on its next poll). */
export async function recoveriesOver(): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (turns.size > 0) {
    if (Date.now() > deadline) throw new Error('a sign-in recovery still holds its profile turn');
    await Bun.sleep(20);
  }
}

let root = '';
export let fixture: SyntheticIdp;
export let pages: IdentityBrowsers;
export let tools: BrowserTools;
export let control: SurfaceControl;
export const surfaceEvents: { type: string; data: unknown }[] = [];

/** What the agent was shown: every tool result and card view, as the agent tools would answer it. */
export const transcript: string[] = [];
/** Every synthetic credential the real Vault typed, captured inside the test's account vault seam only. */
export const typed: string[] = [];
export const presses: unknown[] = [];
let hook: AccountsSavedLogins;
export let logins: LoginDirectory;
let trail: HostTrail;
export let identities: TypedIdentities;
export let inputs: InputRequestService;
export let pageTarget: PageInputTarget;
export let listing: AccountList;
const pending: Promise<void>[] = [];

/** One act of the agent through the setup path: the result is what the agent reads. */
export async function act(action: Parameters<IdentityBrowsers['actOnPage']>[2]): Promise<string> {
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
export async function tool(call: Parameters<BrowserTools['call']>[1]): Promise<string> {
  const answer = await tools.call(agent, call);
  const said = inputs.scrub(SESSION, JSON.stringify(answer));
  transcript.push(said);
  return said;
}

/** What a page shows, as an agent's read of it. */
export const pageText = async (name: string): Promise<string> =>
  await tool({ tool: 'browser.read', name }).then(said => JSON.parse(said).summary + (JSON.parse(said).output ?? ''));

export const pendingCards = async () => (await inputs.list(owner, SESSION)).filter(each => each.state === 'pending');

/** The normal Vault card path, setup only: the agent raises by selector, the synthetic owner chooses the saved account. */
export async function typeSaved(selector: string, role: 'username' | 'password' | 'totp'): Promise<void> {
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
export function scheme<T>(facts: T, to: 'http' | 'https'): T {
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
export const aliceIn = (identity: string): IdentityLink => {
  const sign = listing.signIns.find(each => each.account === 'ALICE');
  return { signIn: sign?.id as never, identity, seenAt: new Date().toISOString() as never, how: 'filled' };
};

/** The form a sign-in page shows, as the matcher pins it: observed on a page opened at `path` of the IdP, in `work`. */
export async function identityAtIdp(path: string, selectors: Readonly<Record<string, string>>): Promise<string> {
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
export const recoveryNext = (): string =>
  encodeURIComponent(
    `/authorize?client_id=site&redirect_uri=${encodeURIComponent(fixture.siteUrl('/callback'))}&state=s1`,
  );

/** A standing rule the owner approved for alice at the IdP, as the synthetic owner would have, pinning the forms it names. */
export function aliceRule(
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

/**
 * Starts the world: the synthetic provider and site, Accounts, the Vault's inputs, and the real browser stack. It starts CLEAN: this
 * module is shared by every test file of one Bun process, and a link left by the file before names an alice who is gone.
 */
export async function startWorld(): Promise<void> {
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH (the dev shell has it)');
  Object.assign(state, cleanState());
  for (const kept of [transcript, typed, presses, surfaceEvents, pending]) kept.length = 0;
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
      read: async () => state.document,
      write: async next => {
        state.document = next;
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
      fillable: () => state.ruleRecords,
      verified: () => true,
      fillCheck: async () => 'ok',
      used: async () => undefined,
      suspend: async (id, because) => {
        state.ruleRecords = state.ruleRecords.map(each =>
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
          const intervene = filling ? state.duringFill : undefined;
          if (filling) state.duringFill = undefined;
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
        return state.claimsHttps && looked.ok ? { ...looked, facts: scheme(looked.facts, 'https') } : looked;
      },
      type: async (session, targetSpec, fields, submit, expected, options) => {
        filling = true;
        try {
          state.fillOutcome = await pageTarget.type(
            session as never,
            targetSpec,
            fields,
            submit,
            scheme(expected, 'http'),
            options,
          );
          return state.fillOutcome;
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

  const wall = wallClock();
  // The real agent tools over the real pages, with the recovery wired as the daemon wires it.
  const kernel = browserKernel({
    secrets: [],
    // The recovery polls for the owner's hand-back every 2 s; here it looks ten times a second.
    clock: { ...wall, sleep: async (ms, signal) => await wall.sleep(Math.min(ms, 100) as typeof ms, signal) },
  });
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
          beginSignIn: async ask => {
            const lease = await recovery.beginSignIn(ask);
            if ('refused' in lease) return lease;
            const turn = {};
            turns.add(turn);
            return {
              ...lease,
              release: () => {
                turns.delete(turn);
                lease.release();
              },
            };
          },
          signedBack: async ask => await recovery.signedBack(ask),
          signedIn: async ask => await recovery.signedIn(ask),
          walled: async ask => await recovery.walled(ask),
          next: async ask => {
            const next = await recovery.next(ask);
            // The read-only probe (does this page need a sign-in at all?) is not the decision the test interrupts.
            if (ask.probe === true) return next;
            const intervene = state.duringDecision;
            state.duringDecision = undefined;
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
                    const intervene = state.duringGuard;
                    state.duringGuard = undefined;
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
}

export async function stopWorld(): Promise<void> {
  await pages?.closeAll();
  fixture?.stop();
  if (root !== '') await rm(root, { recursive: true, force: true });
}
