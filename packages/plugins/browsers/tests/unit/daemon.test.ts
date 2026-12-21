import { afterEach, describe, it } from 'bun:test';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { AgentControlKind, AgentControlReader, FerretId } from '@ferretry/kernel/contract';
import type { FerretChangedPayload } from '@ferretry/core-ferrets/contract';
import { implementDaemon, type Needer } from '@ferretry/kernel/manifest';
import { ferret, type TestCaller, type TestHost, testHost } from '@ferretry/kernel/testing';
import should from 'should';
import { BrowsersPort } from '../../contract/port.ts';
import daemon, { buildBrowsers } from '../../daemon/index.ts';
import { TypedIdentities } from '../../daemon/target/sign-in/identities.ts';
import { Tabs } from '../support/tabs.ts';

/** A vault secret the stand-in redaction masks. */
const SECRET = 'hunter2-token';

/** The owner's switches with every kind on (the fixture default); a test names the kinds it leaves off. */
const ALL_ON: AgentControlReader = { allows: async () => true };
const only = (...on: readonly AgentControlKind[]): AgentControlReader => ({
  allows: async (_ferret, kind) => on.includes(kind),
});

/** The ferrets Browsers knows of: a page belongs to one, and a call about any other is refused. */
const FERRETS = { get: async (id: string) => (id === 'f1' || id === 'f2' ? { name: id } : undefined) };

/**
 * The daemon half exactly as `build` composes it, over a fake agent browser and a ledger the test can read. Gate's
 * stand-in admission stamps the standing a real daemon gives: a ferret's own token (the test host's privileged local
 * arrival, for the ferret `as` last named) or the owner's admin token.
 */
let calling = 'f1' as FerretId;
const as = (id: string): { readonly as: TestCaller } => {
  calling = id as FerretId;
  return { as: ferret(id) };
};

async function built(
  control: AgentControlReader | null = ALL_ON,
): Promise<{ host: TestHost; tabs: Tabs; identities: TypedIdentities; vault: FakeVault }> {
  const vault = new FakeVault();
  const tabs = new Tabs();
  const identities = new TypedIdentities(() => Date.parse('2026-11-07T10:00:00.000Z'));
  const half = implementDaemon(daemon.manifest, {
    build: ctx => buildBrowsers(ctx, { launcher: { launch: async () => tabs.automation }, identities }),
  });
  const gate = new StandInAdmission(request =>
    request.arrival.kind === 'local' && request.arrival.privileged ? ferretStanding(calling) : ownerStanding(),
  );
  const host = await testHost({
    plugins: [half],
    uses: { ferrets: FERRETS, ...(control === null ? {} : { agentControl: control }) },
    fakes: { vault, gate: new FakeGate() },
    gate,
    secrets: [SECRET],
  });
  return { host, tabs, identities, vault };
}

/** A needer of the Browsers port, named as the kernel names the plugin that asks. */
const needer = (id: string): Needer => ({
  id,
  permissions: { network: [], spawn: [], secrets: [] } as unknown as Needer['permissions'],
  ownedSecretReferences: () => new Set(),
});

/**
 * The daemon half as the kernel builds it: every route, socket and tool the manifest declares has its handler, and
 * building it starts nothing — no Chrome, no worker thread, no timer — until a page is opened.
 */
describe('the browsers daemon half', () => {
  let host: TestHost | undefined;
  afterEach(async () => {
    await host?.stop();
    host = undefined;
  });

  it('should clear host trails and report closed pages when a worker exits before its page ids are reused', async () => {
    const reports: unknown[] = [];
    const vault = Object.assign(new FakeVault(), { pageNoticed: async (report: unknown) => void reports.push(report) });
    let tabs = new Tabs();
    tabs.pageText = 'Sign in';
    const half = implementDaemon(daemon.manifest, {
      build: ctx => buildBrowsers(ctx, { launcher: { launch: async () => tabs.automation } }),
    });
    host = await testHost({
      plugins: [half],
      uses: {
        ferrets: FERRETS,
        agentControl: ALL_ON,
        connections: {
          advertisement: () => ({ appOrigin: 'https://app.test', allowedOrigins: [], advertisement: { kind: 'none' } }),
        },
        pairingWindow: { liveSince: () => false },
        shareWindow: { liveSince: () => false },
      },
      fakes: { vault, gate: new FakeGate() },
      gate: new StandInAdmission(() => ferretStanding('f1' as FerretId)),
    });
    await host.tool('browser_open', { name: 'app', url: 'https://plain.test/login' }, as('f1'));
    const read = await host.tool('browser_read', { name: 'app' }, as('f1'));
    should(read).not.have.property('isError', true);
    should(reports.at(-1)).containEql({ page: 'p1', moved: false });
    tabs.die();
    await Promise.resolve();
    should(reports.at(-1)).containEql({ page: 'p1', identity: 'agent', closed: true });
    tabs = new Tabs();
    tabs.pageText = 'Home';
    await host.tool('browser_open', { name: 'app', url: 'https://plain.test/home' }, as('f1'));
    await host.tool('browser_read', { name: 'app' }, as('f1'));
    should(reports.at(-1)).containEql({
      page: 'p1',
      identity: 'agent',
      host: 'plain.test',
      trail: ['plain.test'],
      moved: false,
    });
  });

  it('should build over the test host and answer the machine browser state with nothing running', async () => {
    // Arrange
    host = await testHost({ plugins: [daemon], fakes: { vault: new FakeVault(), gate: new FakeGate() } });

    // Act
    const state = await host.request('GET', '/v1/browser/state');

    // Assert
    should(state.status).equal(200);
    should(state.json()).containEql({ state: 'stopped' });
  });

  it('should tell Logins alone the host is shared while it has no read of the machine’s ports (GAP), so no other needer is told', async () => {
    // Arrange
    host = await testHost({ plugins: [daemon], fakes: { vault: new FakeVault(), gate: new FakeGate() } });

    // Act
    const forLogins = host.provided(BrowsersPort, needer('logins'));
    const forOthers = host.provided(BrowsersPort, needer('accounts'));

    // Assert — a fact it cannot read is answered `shared: true`, never a guess that a host is private (fails closed, lead
    // decision 19, L2).
    should(await forLogins.browserPorts?.()).deepEqual({ shared: true });
    should(forOthers.browserPorts).be.undefined();
    should(typeof forOthers.pagesOf).equal('function');
  });

  it('should give Accounts the profile scope of held regular pages only', async () => {
    // Arrange
    const setup = await built();
    host = setup.host;
    await host.tool('browser_open', { name: 'app' }, as('f1'));
    await host.tool('browser_open', { name: 'private', incognito: true }, as('f1'));
    const profiles = host.provided(BrowsersPort, needer('accounts')).profiles;

    // Act / Assert — no address, title or login value crosses this coordination seam.
    should(profiles).not.be.undefined();
    should(await profiles?.profileOf('f1' as FerretId, 'app')).equal('agent');
    should(await profiles?.profileOf('f1' as FerretId, 'private')).be.undefined();
    should(await profiles?.profileOf('f2' as FerretId, 'app')).be.undefined();
    should(host.provided(BrowsersPort, needer('logins')).profiles).be.undefined();
  });

  it('should show no loopback-firewall row in the doctor while it has no read of the machine’s ports (GAP)', async () => {
    // Arrange
    host = await testHost({ plugins: [daemon], fakes: { vault: new FakeVault(), gate: new FakeGate() } });

    // Act
    const finding = await host.doctor('browsers', 'loopback-firewall');

    // Assert
    should(finding).be.undefined();
  });

  it('should type into the ferret’s own page through browser_type, as one type act on the page, and answer Done', async () => {
    // Arrange
    const world = await built();
    host = world.host;
    const opened = await host.tool('browser_open', { name: 'app', url: 'https://example.test/login' }, as('f1'));

    // Act
    const typed = await host.tool('browser_type', { name: 'app', selector: '#user', text: 'alice' }, as('f1'));

    // Assert
    should(opened.isError).not.be.true();
    should(typed).deepEqual({ text: 'Done on %browser:app.' });
    should(world.tabs.typed).deepEqual([{ pageId: 'p1', text: 'alice' }]);
    should(host.acts.filter(act => act.op === 'type').map(act => act.target)).deepEqual([{ kind: 'page', key: 'p1' }]);
  });

  it('I100 should tell the Vault of a ferret’s page act before it runs, and place it on the page and the hosts it was on once it ends', async () => {
    // Arrange
    const world = await built();
    host = world.host;
    await host.tool('browser_open', { name: 'app', url: 'https://accounts.example.test/login' }, as('f1'));
    const before = world.vault.pageActs.length;

    // Act — a navigation (one of today's 25 tools) and a type (one of the four page tools), by the ferret.
    await host.tool('browser_navigate', { name: 'app', url: 'https://mail.example.test/' }, as('f1'));
    await host.tool('browser_type', { name: 'app', selector: '#user', text: 'alice' }, as('f1'));
    await host.tool('browser_read', { name: 'app' }, as('f1'));

    // Assert — both acts were told and placed on page p1 with the hosts around them; a read tells nothing.
    const acts = world.vault.pageActs.slice(before);
    should(acts.map(act => [act.ferret, act.script, act.placed?.id])).deepEqual([
      ['f1', false, 'p1'],
      ['f1', false, 'p1'],
    ]);
    should(acts[0]?.placed?.hosts).containEql('mail.example.test');
    should(world.vault.scriptedHosts).deepEqual([]);
  });

  it('I99 should still tell the Vault of an act a ferret aimed at a page that turned out not to be theirs, placed nowhere', async () => {
    // Arrange
    const world = await built();
    host = world.host;
    await host.tool('browser_open', { name: 'app', url: 'https://example.test/login' }, as('f1'));
    const before = world.vault.pageActs.length;

    // Act — another ferret aims at a name that is not in its session.
    const refused = await host.tool('browser_click', { name: 'app', selector: '#go' }, as('f2'));

    // Assert — told before it ran; no page could be looked up, so it counts on every page (null).
    should(refused.isError).be.true();
    should(world.vault.pageActs.slice(before).map(act => [act.ferret, act.placed])).deepEqual([['f2', null]]);
  });

  it('should refuse browser_type on a page of another ferret, naming no page of theirs', async () => {
    // Arrange
    const world = await built();
    host = world.host;
    await host.tool('browser_open', { name: 'app', url: 'https://example.test/login' }, as('f1'));

    // Act
    const typed = await host.tool('browser_type', { name: 'app', selector: '#user', text: 'alice' }, as('f2'));

    // Assert
    should(typed.isError).be.true();
    should(typed.text).containEql('There is no %browser:app in this session');
    should(world.tabs.typed).deepEqual([]);
  });

  it('AC1 refuses a ferret browser_open with today’s sentence when "What agents may control › Browsers" is off', async () => {
    // Arrange
    const world = await built(only('files', 'scripts'));
    host = world.host;

    // Act
    const refused = await host.tool('browser_open', { name: 'app', url: 'https://example.test/' }, as('f1'));

    // Assert
    should(refused.isError).be.true();
    should(refused.text).containEql(
      'This machine does not let agents control browsers: "What agents may control › Browsers" is off',
    );
  });

  it('AC3 refuses a ferret browser_open when Ferrets is not serving the agent-control port (fails closed)', async () => {
    // Arrange
    const world = await built(null);
    host = world.host;

    // Act
    const refused = await host.tool('browser_open', { name: 'app', url: 'https://example.test/' }, as('f1'));

    // Assert
    should(refused.isError).be.true();
    should(refused.text).containEql(
      'This machine does not let agents control browsers: "What agents may control › Browsers" is off',
    );
  });

  it('I155 should keep the one ledger: a ferret’s type into an identifier box is kept, and the runtime clears it on a toolbar act', async () => {
    // Arrange
    const world = await built();
    host = world.host;
    world.tabs.typeAnswer = { identifierHost: 'example.test' };
    await host.tool('browser_open', { name: 'app', url: 'https://example.test/login' }, as('f1'));
    await host.tool('browser_type', { name: 'app', selector: '#user', text: 'alice@example.test' }, as('f1'));
    const kept = world.identities.at('f1', 'p1', 'example.test');

    // Act: the person's toolbar reloads the page this ferret's session is viewing.
    await host.request('POST', '/v1/ferrets/f1/browser', { body: { action: 'activate-page', pageId: 'p1' } });
    const reloaded = await host.request('POST', '/v1/ferrets/f1/browser', { body: { action: 'reload' } });

    // Assert
    should(kept).equal('alice@example.test');
    should(reloaded.status).equal(200);
    should(world.identities.at('f1', 'p1', 'example.test')).be.undefined();
  });

  it('S16 should mask the error of a page that failed to load in its status, as it masks the address', async () => {
    // Arrange
    const world = await built();
    host = world.host;
    await host.tool('browser_open', { name: 'app', url: 'https://example.test/' }, as('f1'));
    const page = world.tabs.pages.find(each => each.id === 'p1');
    if (page === undefined) throw new Error('the page should be open');
    page.pageState = 'error';
    page.url = `https://login.example.test/?token=${SECRET}`;
    world.tabs.pageError = `page.goto: net::ERR_NAME_NOT_RESOLVED at https://login.example.test/?token=${SECRET}`;
    await host.request('POST', '/v1/ferrets/f1/browser', { body: { action: 'activate-page', pageId: 'p1' } });

    // Act
    const status = await host.request('GET', '/v1/ferrets/f1/browser');

    // Assert
    should(status.status).equal(200);
    should(status.body).not.containEql(SECRET);
    should(status.json<{ pageError?: string }>().pageError).equal(
      'page.goto: net::ERR_NAME_NOT_RESOLVED at https://login.example.test/?token=*************',
    );
  });

  it('SF3 should publish PageChanged driving when a ferret acts on a page, so the typing chip shows at once', async () => {
    // Arrange
    const world = await built();
    host = world.host;

    // Act
    await host.tool('browser_open', { name: 'app', url: 'https://example.test/' }, as('f1'));
    const drivings = host.published
      .filter(entry => entry.event === 'browsers.page-changed')
      .map(entry => entry.payload as { change: string; page: string; ferret: string })
      .filter(change => change.change === 'driving');

    // Assert
    should(drivings).deepEqual([{ ferret: 'f1', page: 'p1', change: 'driving' }]);
  });

  it('should close the whole browser a ferret alone used when it ends, and leave it alone on any other change, a live replacement included', async () => {
    const tabs = new Tabs();
    let changed: ((payload: FerretChangedPayload) => unknown) | undefined;
    const half = implementDaemon(daemon.manifest, {
      build: ctx => {
        const made = buildBrowsers(ctx, { launcher: { launch: async () => tabs.automation } });
        changed = made.hooks?.['ferret.changed'] as typeof changed;
        return made;
      },
    });
    host = await testHost({
      plugins: [half],
      uses: { ferrets: FERRETS, agentControl: ALL_ON },
      fakes: { vault: new FakeVault(), gate: new FakeGate() },
      gate: new StandInAdmission(() => ferretStanding(calling)),
    });
    await host.tool('browser_open', { name: 'app', url: 'https://example.test/' }, as('f1'));
    const closed = () =>
      host?.published
        .filter(entry => entry.event === 'browsers.page-changed')
        .map(entry => entry.payload as { change: string; ferret: string })
        .filter(change => change.change === 'closed')
        .map(change => change.ferret);

    await changed?.({ ferret: 'f1' as FerretId, state: 'idle', change: 'state' });
    should(closed()).deepEqual([]);

    // A live move stops the pane and relaunches the SAME ferret: that stop says so and is not an end.
    await changed?.({ ferret: 'f1' as FerretId, state: 'stopped', change: 'stopped', replacing: true });
    should(closed()).deepEqual([]);

    await changed?.({ ferret: 'f1' as FerretId, state: 'stopped', change: 'stopped' });
    should(closed()).deepEqual(['f1']);
  });

  it('should keep the whole browser, every page open, when the ferret stops after the owner used its toolbar', async () => {
    const tabs = new Tabs();
    let changed: ((payload: FerretChangedPayload) => unknown) | undefined;
    const half = implementDaemon(daemon.manifest, {
      build: ctx => {
        const made = buildBrowsers(ctx, { launcher: { launch: async () => tabs.automation } });
        changed = made.hooks?.['ferret.changed'] as typeof changed;
        return made;
      },
    });
    host = await testHost({
      plugins: [half],
      uses: { ferrets: FERRETS, agentControl: ALL_ON },
      fakes: { vault: new FakeVault(), gate: new FakeGate() },
      gate: new StandInAdmission(request =>
        request.arrival.kind === 'local' && request.arrival.privileged ? ferretStanding(calling) : ownerStanding(),
      ),
    });
    await host.tool('browser_open', { name: 'app', url: 'https://example.test/' }, as('f1'));
    // The owner opens a tab in that ferret's browser from the toolbar (the host's own credential, no agent named).
    const toolbar = await host.request('POST', '/v1/ferrets/f1/browser', {
      body: { action: 'new-page', url: 'https://owner.example.test/' },
    });
    should(toolbar.status).equal(200);

    await changed?.({ ferret: 'f1' as FerretId, state: 'stopped', change: 'stopped' });

    const left = (await tabs.automation.location()).pages.map(page => page.url);
    should(left).containEql('https://owner.example.test/');
    should(left).containEql('https://example.test/');
    should(tabs.calls).not.containEql('close');
  });

  /** The daemon half with its `ferret.changed` hook, a browser one ferret opened, and the owner's own credential. */
  async function endedFerretWorld() {
    const tabs = new Tabs();
    let changed: ((payload: FerretChangedPayload) => unknown) | undefined;
    const half = implementDaemon(daemon.manifest, {
      build: ctx => {
        const made = buildBrowsers(ctx, { launcher: { launch: async () => tabs.automation } });
        changed = made.hooks?.['ferret.changed'] as typeof changed;
        return made;
      },
    });
    host = await testHost({
      plugins: [half],
      uses: { ferrets: FERRETS, agentControl: ALL_ON },
      fakes: { vault: new FakeVault(), gate: new FakeGate() },
      gate: new StandInAdmission(request =>
        request.arrival.kind === 'local' && request.arrival.privileged ? ferretStanding(calling) : ownerStanding(),
      ),
    });
    await host.tool('browser_open', { name: 'app', url: 'https://example.test/' }, as('f1'));
    const end = async (): Promise<void> => {
      await changed?.({ ferret: 'f1' as FerretId, state: 'stopped', change: 'stopped' });
    };
    return { tabs, host, end };
  }

  it('should keep the whole browser when the owner drove a ferret’s page through the browser tools route, with no viewer or take-over', async () => {
    const { tabs, host: running, end } = await endedFerretWorld();
    const navigated = await running.request('POST', '/v1/ferrets/f1/surfaces/browser/tools', {
      body: { tool: 'browser.navigate', name: 'app', url: 'https://owner.example.test/' },
    });
    should(navigated.status).equal(200);

    await end();

    should(tabs.calls).not.containEql('close');
  });

  it('should keep the whole browser when the owner opened a page through the browser tools route', async () => {
    const { tabs, host: running, end } = await endedFerretWorld();
    const opened = await running.request('POST', '/v1/ferrets/f1/surfaces/browser/tools', {
      body: { tool: 'browser.open', name: 'mine', url: 'https://owner.example.test/' },
    });
    should(opened.status).equal(200);

    await end();

    should(tabs.calls).not.containEql('close');
  });

  it('should keep the whole browser when a person took a page over and handed it back without driving it', async () => {
    const { tabs, host: running, end } = await endedFerretWorld();
    const control = '/v1/ferrets/f1/surfaces/browser/control';
    should((await running.request('POST', control, { body: { action: 'takeover', key: 'app' } })).status).equal(200);
    should((await running.request('POST', control, { body: { action: 'handback', key: 'app' } })).status).equal(200);

    await end();

    should(tabs.calls).not.containEql('close');
  });

  it('should reclaim the browser after the machine’s own sign-in window, which no person touched', async () => {
    const { tabs, host: running, end } = await endedFerretWorld();
    const signIn = running.provided(BrowsersPort, needer('accounts')).signIn;
    should(signIn).not.be.undefined();
    const answer = await signIn?.run({
      ferret: 'f1' as FerretId,
      profile: 'agent',
      host: 'plain.test',
      cleared: {} as never,
    });
    should(answer?.status).equal('stopped');
    should(tabs.calls.filter(call => call.startsWith('new'))).have.length(2);
    should(tabs.calls).not.containEql('close');

    await end();

    should(tabs.calls).containEql('close');
  });

  it('should publish PageChanged closed when a ferret closes its page, and for every page its session ends with', async () => {
    // Arrange
    const world = await built();
    host = world.host;
    await host.tool('browser_open', { name: 'app', url: 'https://example.test/' }, as('f1'));
    await host.tool('browser_open', { name: 'docs', url: 'https://example.test/docs' }, as('f1'));
    const closes = () =>
      host?.published
        .filter(entry => entry.event === 'browsers.page-changed')
        .map(entry => entry.payload as { change: string; page: string; ferret: string })
        .filter(change => change.change === 'closed');

    // Act
    const closed = await host.tool('browser_close', { name: 'app' }, as('f1'));
    const afterClose = closes();
    const stopped = await host.request('POST', '/v1/ferrets/f1/browser', { body: { action: 'stop' } });

    // Assert
    should(closed.isError).not.be.true();
    should(stopped.status).equal(200);
    should(afterClose).deepEqual([{ ferret: 'f1', page: 'p1', change: 'closed' }]);
    should(closes()).deepEqual([
      { ferret: 'f1', page: 'p1', change: 'closed' },
      { ferret: 'f1', page: 'p2', change: 'closed' },
    ]);
  });
});
