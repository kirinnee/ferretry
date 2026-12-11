import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { padInputValue } from '@ferretry/core-vault/contract';
import { InputRequestService } from '../../../../../core/vault/daemon/lib/inputs/service.ts';
import { SavedLoginsThroughHook } from '../../../../../core/vault/daemon/adapters/inputs/saved-logins.ts';
import { EphemeralValues } from '../../../../../core/vault/daemon/lib/inputs/ephemeral-values.ts';
import { QuarantineRegistry } from '../../../../../core/vault/daemon/lib/inputs/quarantine.ts';
import { type AccountList, AccountListSchema, type IdentityLinksDocument } from '../../../contract/routes/index.ts';
import { resolveIdentity } from '../../../daemon/lib/identity-graph.ts';
import { IdentityLinks } from '../../../daemon/lib/identity-links.ts';
import { IdentityObserver } from '../../../daemon/lib/identity-observer.ts';
import { AccountsSavedLogins } from '../../../daemon/lib/saved-logins-hook.ts';
import { totpCode } from '../../../daemon/lib/totp.ts';
// The one named exemption of `scripts/validate/context-imports.ts`: the REAL Browsers stack, a real Chrome per identity.
import { IdentityBrowsers } from '../../../../browsers/daemon/pages/identities.ts';
import { BrowserSessionService } from '../../../../browsers/daemon/pages/service.ts';
import { HostTrail } from '../../../../browsers/daemon/target/sign-in/host-trail.ts';
import { TypedIdentities } from '../../../../browsers/daemon/target/sign-in/identities.ts';
import { PageInputTarget } from '../../../../browsers/daemon/target/adapter.ts';
import { XvfbDisplay } from '../../../../browsers/daemon/worker/control/adapters/login-runtime.ts';
import { BrowserProfileStore } from '../../../../browsers/daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../../browsers/daemon/worker/launcher.ts';
import { unprovenListenerProver } from '../../../../browsers/tests/support/listener-prover.ts';
import { launcherPorts, loginProcesses, REAL_WORKER } from '../../../../browsers/tests/support/process-workers.ts';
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
 * THE JOURNEY OF W-124 U6, AGAINST A REAL CHROME AND A SYNTHETIC IDENTITY PROVIDER (loopback only, ports the system picks).
 *
 * Alice signs into the IdP in the browser identity `work` with a saved password and a one-time code; then the site is
 * signed into THROUGH the IdP in the same identity. Everything on the Browsers side is production: the real launcher, a real
 * Chrome per identity, the host trail the agent tools keep; everything on the Accounts side is production too: the real
 * hook, observer and graph over in-memory stores. The REAL Vault service and its hook adapter deliver saved credentials
 * through the REAL page target, which observes/rechecks the nodes in Chrome. Only agenda, journal and clocks are fixtures.
 * Every agent-visible response is written to a transcript and searched for the values that were typed.
 */

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
const WORKERS = REAL_WORKER();
const SESSION = 's1';
const PAGE = 'p';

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

/** What the agent was shown: every tool result, as the agent tools would answer it. */
const transcript: string[] = [];
/** Every synthetic credential the real Vault typed, captured inside the test's account vault seam only. */
const typed: string[] = [];
const reports: unknown[] = [];
let document: IdentityLinksDocument = { format: 1, links: [], proposals: [] };
let hook: AccountsSavedLogins;
let logins: LoginDirectory;
let trail: HostTrail;
let identities: TypedIdentities;
let inputs: InputRequestService;
const pending: Promise<void>[] = [];

/** One act of the agent: its result is what the agent reads, and where the page is now is what the agent tools tell the trail. */
async function agent(action: Parameters<IdentityBrowsers['actOnPage']>[2]): Promise<string> {
  const answer = await pages.actOnPage(SESSION, PAGE, action);
  transcript.push(inputs.scrub(SESSION, JSON.stringify(answer)));
  const page = (await pages.status(SESSION)).pages.find(each => each.name === PAGE);
  if (page !== undefined) {
    const lifetime = pages.pageLifetime(page.id);
    if (lifetime?.live === true) identities.landed(page.id, page.url, lifetime.id);
  }
  await Promise.all(pending.splice(0));
  return await text();
}
async function text(): Promise<string> {
  const read = await pages.actOnPage(SESSION, PAGE, { action: 'read' });
  transcript.push(inputs.scrub(SESSION, JSON.stringify(read)));
  return 'result' in read && 'text' in read.result ? String(read.result.text) : '';
}

/** The normal Vault card path: the agent raises by selector, the synthetic owner chooses the saved account. */
async function typeSaved(selector: string, role: 'username' | 'password' | 'totp'): Promise<void> {
  const owner = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' } as const;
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
  const request = (await inputs.list(owner, SESSION)).find(each => each.state === 'pending');
  if (request === undefined) throw new Error('no synthetic input card');
  // This fixture uses HTTP loopback. Production correctly refuses automatic saved codes on HTTP; the synthetic owner
  // supplies its code through the same Vault card. The HTTPS automatic-code path is covered by Vault's integration test.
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
  const echo = await pages.actOnPage(SESSION, PAGE, { action: 'read' });
  const shown = inputs.scrub(SESSION, JSON.stringify(echo));
  transcript.push(shown);
  for (const value of typed) should(shown).not.containEql(value);
}

describe.if(process.platform === 'linux')('which identity a sign-in lives in, in a real Chrome (W-124 U6)', () => {
  beforeAll(async () => {
    if (chrome === null) throw new Error('this test needs a real Chrome on PATH (the dev shell has it)');
    root = await mkdtemp(join(tmpdir(), 'ferretry-identity-edges-'));
    fixture = await startSyntheticIdp(onSystemPort);

    // Accounts: the real store over memory, alice at the IdP (password + a one-time-code key) and the site that goes through her.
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
    const links = new IdentityLinks({
      store: {
        read: async () => document,
        write: async next => {
          document = next;
        },
      },
      accounts: { listing: async () => await logins.accounts.list() },
      clock: CLOCK,
      redact: async text => text,
    });
    // The provider host table is the test's: the product's real table names real providers.
    const observer = new IdentityObserver({
      links,
      accounts: logins.accounts,
      nowMs: Date.now,
    });
    const accountVault = new AccountVault(index, sealed, cipher);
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
    });

    // Browsers: the real launcher and a real Chrome per identity; the trail tells Accounts as the daemon tells it through the Vault.
    trail = new HostTrail(
      report => {
        reports.push(report);
        pending.push(observer.noticed(report));
      },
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
    const pageTarget = new PageInputTarget(
      {
        inputOnPage: (ferret, key, work) => pages.inputOnPage(ferret, key, work),
        isTakenOver: async () => false,
      },
      { allows: async () => true },
    );
    const clock = { now: Date.now };
    const values = new EphemeralValues(clock);
    const saved = new SavedLoginsThroughHook(() => hook);
    let card = 0;
    inputs = new InputRequestService({
      target: {
        observe: async (session, targetSpec, fields) => await pageTarget.observe(session as never, targetSpec, fields),
        type: async (session, targetSpec, fields, submit, expected, options) =>
          await pageTarget.type(session as never, targetSpec, fields, submit, expected, options),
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
        quarantine: async () => undefined,
        quarantines: async () => [],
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
      quarantine: new QuarantineRegistry(clock),
      redact: async text => values.scrubAll(text),
      logins: saved,
      choice: saved,
    });
  }, 60_000);

  afterAll(async () => {
    await pages?.closeAll();
    fixture?.stop();
    if (root !== '') await rm(root, { recursive: true, force: true });
  });

  it('should record alice in work after real Vault delivery, and refuse to infer a provider edge even when the site signed in', async () => {
    // Act — alice signs into the IdP in the identity `work`: saved username and password, then the one-time code.
    const opened = await pages.openPage(SESSION, PAGE, { identity: 'work', url: fixture.idpUrl('/login') });
    const lifetime = pages.pageLifetime(opened.id);
    if (lifetime === undefined) throw new Error('expected the opened page lifetime');
    identities.landed(opened.id, opened.url, lifetime.id);
    await typeSaved('#username', 'username');
    await typeSaved('#password', 'password');
    should(await agent({ action: 'click', selector: '#submit' })).not.containEql('did not work');
    await typeSaved('#code', 'totp');
    await agent({ action: 'click', selector: '#submit' });
    const idpHome = await agent({ action: 'navigate', url: fixture.idpUrl('/home') });
    should(idpHome).containEql('IdP: signed in as');

    // Assert — the graph holds alice's IdP sign-in in `work`, noticed from the fill and the page moving on.
    const list = await logins.accounts.list();
    const aliceSignIn = list.signIns.find(each => each.account === 'ALICE');
    const siteSignIn = list.signIns.find(each => each.account === 'THE_SITE');
    should(document.links.map(each => [each.signIn, each.identity, each.how])).eql([
      [aliceSignIn?.id, 'work', 'filled'],
    ]);

    // Act — the site is signed into through the IdP: its button, the chooser (alice is already signed in), the callback.
    await agent({ action: 'navigate', url: fixture.siteUrl('/') });
    await agent({ action: 'click', selector: '#signin' });
    await agent({ action: 'click', selector: '#choose-alice' });
    const siteHome = await agent({ action: 'read' });
    should(siteHome).containEql('Site: signed in as');

    // A real site session is not a daemon proof source. U6 must not claim a provider round trip from a host trail.
    should(document.links.map(each => [each.signIn, each.identity, each.how])).eql([
      [aliceSignIn?.id, 'work', 'filled'],
    ]);
    // `via.signIn` is the listing's own word, from the real provider table; the test's provider is not in it, so it is named here.
    const named: AccountList = AccountListSchema.parse({
      v: 1,
      health: 'ready',
      accounts: list.accounts,
      signIns: list.signIns.map(each =>
        each.id === siteSignIn?.id ? { ...each, via: { ...each.via, signIn: aliceSignIn?.id } } : each,
      ),
    });
    should(resolveIdentity(document.links, named, fixture.siteHost)).eql({ identity: 'work', via: ['ALICE'] });

    // Assert — the reports are keys, hosts and times only; no value reached the agent or the records.
    const everything = [transcript.join('\n'), JSON.stringify(reports), JSON.stringify(document)].join('\n');
    should(typed.length).be.aboveOrEqual(2);
    for (const value of [
      ...typed,
      IDP_PASSWORD,
      IDP_TOTP_SEED,
      totpCode(IDP_TOTP_SEED, IDP_TOTP_PARAMETERS, Date.now()) ?? '?',
    ])
      should(everything).not.containEql(value);
    should(JSON.stringify(reports)).not.containEql('code=');
    should(JSON.stringify(reports)).not.containEql('/authorize');
    should(reports.length).be.aboveOrEqual(4);
  }, 120_000);

  it('should invalidate a page immediately when Chrome closes it, without refreshing status', async () => {
    const opener = await pages.openPage(SESSION, 'close-proof', { identity: 'work', url: fixture.idpUrl('/home') });
    await pages.scriptOnPage(SESSION, 'close-proof', { source: '() => { window.open("about:blank"); }' });
    const opened = (await pages.status(SESSION)).pages.find(page => page.openerId === opener.id);
    if (opened === undefined) throw new Error('expected a script-opened popup');
    const lifetime = pages.pageLifetime(opened.id);
    if (lifetime === undefined) throw new Error('expected a page lifetime');
    // A script-opened tab may close itself. Its world can disappear before the script answers.
    // No daemon close call or subsequent page snapshot may discover this close for us.
    await pages.scriptOnPage(SESSION, opened.id, { source: '() => window.close()' }).catch(() => undefined);
    const deadline = Date.now() + 5_000;
    while (lifetime.live && Date.now() < deadline) await Bun.sleep(10);
    should(lifetime.live).equal(false);
    should(reports.at(-1)).match({ closed: true, page: opened.id, lifetime: lifetime.id });
    await Promise.all(pending.splice(0));
  }, 15_000);
});
