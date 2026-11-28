import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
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
 * THE JOURNEY OF W-124 U6, AGAINST A REAL CHROME AND A SYNTHETIC IDENTITY PROVIDER (loopback only, ports 7480-7499).
 *
 * Alice signs into the IdP in the browser identity `work` with a saved password and a one-time code; then the site is
 * signed into THROUGH the IdP in the same identity. Everything on the Browsers side is production: the real launcher, a real
 * Chrome per identity, the host trail the agent tools keep; everything on the Accounts side is production too: the real
 * hook, observer and graph over in-memory stores. What stands in for the Vault is one function that gets a value from the hook
 * and types it into the page, outside what the agent is shown: the agent's own tool results are written to a transcript,
 * and the transcript is searched for every value that was typed.
 */

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
const WORKERS = REAL_WORKER();
const SESSION = 's1';
const PAGE = 'p';

let nextPort = Math.floor(Math.random() * 20);
async function inRange<T>(bind: (port: number) => T): Promise<T> {
  for (let step = 0; step < 20; step += 1) {
    try {
      return bind(7480 + (nextPort++ % 20));
    } catch (error) {
      if (!String(error).includes('EADDRINUSE')) throw error;
    }
  }
  throw new Error('no free port in 7480-7499');
}

let root = '';
let fixture: SyntheticIdp;
let pages: IdentityBrowsers;

/** What the agent was shown: every tool result, as the agent tools would answer it. */
const transcript: string[] = [];
/** Every value the Vault stand-in typed: the password and each code. */
const typed: string[] = [];
const reports: unknown[] = [];
let document: IdentityLinksDocument = { format: 1, links: [], proposals: [] };
let hook: AccountsSavedLogins;
let logins: LoginDirectory;
let trail: HostTrail;
let identities: TypedIdentities;
const pending: Promise<void>[] = [];

/** One act of the agent: its result is what the agent reads, and where the page is now is what the agent tools tell the trail. */
async function agent(action: Parameters<IdentityBrowsers['actOnPage']>[2]): Promise<string> {
  const answer = await pages.actOnPage(SESSION, PAGE, action);
  transcript.push(JSON.stringify(answer));
  const page = (await pages.status(SESSION)).pages.find(each => each.name === PAGE);
  if (page !== undefined) identities.landed(page.id, page.url);
  await Promise.all(pending.splice(0));
  return await text();
}
async function text(): Promise<string> {
  const read = await pages.actOnPage(SESSION, PAGE, { action: 'read' });
  transcript.push(JSON.stringify(read));
  return 'result' in read && 'text' in read.result ? String(read.result.text) : '';
}

/** The Vault's part: a saved value from the hook, typed into the page, never shown to the agent. */
async function typeSaved(selector: string, role: 'username' | 'password' | 'totp'): Promise<void> {
  const value = await hook.fill('ALICE', role, Date.now());
  if (role !== 'username') typed.push(value);
  await pages.actOnPage(SESSION, PAGE, { action: 'type', selector, text: value });
}

describe.if(process.platform === 'linux')('which identity a sign-in lives in, in a real Chrome (W-124 U6)', () => {
  beforeAll(async () => {
    if (chrome === null) throw new Error('this test needs a real Chrome on PATH (the dev shell has it)');
    root = await mkdtemp(join(tmpdir(), 'ferretry-identity-edges-'));
    fixture = await startSyntheticIdp(inRange);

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
      providerHosts: { google: [fixture.idpHost] },
    });
    hook = new AccountsSavedLogins({
      logins,
      vault: new AccountVault(index, sealed, cipher),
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
        cdpPort: async () => await inRange(port => port),
        ports: async () => ({
          kind: 'fixed',
          ports: {
            cdp: await inRange(port => port),
            relay: await inRange(port => port),
            vnc: await inRange(port => port),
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
          undefined,
          identity,
          quota,
        ),
    });
  }, 60_000);

  afterAll(async () => {
    await pages?.closeAll();
    fixture?.stop();
    if (root !== '') await rm(root, { recursive: true, force: true });
  });

  it('should record alice at the IdP in `work`, then the site through her as a provider round trip, with no value in the agent’s results or the records', async () => {
    // Act — alice signs into the IdP in the identity `work`: saved username and password, then the one-time code.
    const opened = await pages.openPage(SESSION, PAGE, { identity: 'work', url: fixture.idpUrl('/login') });
    identities.landed(opened.id, opened.url);
    await typeSaved('#username', 'username');
    await typeSaved('#password', 'password');
    should(await agent({ action: 'click', selector: '#submit' })).not.containEql('did not work');
    await typeSaved('#code', 'totp');
    await agent({ action: 'click', selector: '#submit' });
    const idpHome = await agent({ action: 'navigate', url: fixture.idpUrl('/home') });
    should(idpHome).containEql('IdP: signed in as alice');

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
    should(siteHome).containEql('Site: signed in as alice');

    // Assert — site ← via alice ← work, known as a provider round trip.
    should(document.links.map(each => [each.signIn, each.identity, each.how])).eql([
      [aliceSignIn?.id, 'work', 'filled'],
      [siteSignIn?.id, 'work', 'provider-round-trip'],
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
});
