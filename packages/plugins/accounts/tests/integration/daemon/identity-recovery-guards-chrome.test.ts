import { afterAll, beforeAll, describe, it } from 'bun:test';
import should from 'should';
import type { AccountKey } from '../../../contract/routes/index.ts';
import { identityOf } from '../../../daemon/lib/vault-inputs.ts';
import {
  SESSION,
  PAGE,
  agent,
  owner,
  state,
  recoveriesRunning,
  recoveriesOver,
  fixture,
  pages,
  tools,
  control,
  surfaceEvents,
  typed,
  presses,
  logins,
  inputs,
  pageTarget,
  listing,
  act,
  tool,
  pendingCards,
  scheme,
  aliceIn,
  aliceRule,
  startWorld,
  stopWorld,
} from '../../support/daemon/identity-recovery-world.ts';

/** Where a sign-in recovery must stop: another destination, a takeover, a page that changed. The world is in `identity-recovery-world.ts`. */
describe.if(process.platform === 'linux')('a sign-in recovery stops where it must (W-124 U7)', () => {
  beforeAll(async () => {
    await startWorld();
    // Alice signed into the provider in `work` before: the journey file proves that part.
    state.document = { ...state.document, links: [aliceIn('work')] };
    await pages.openPage(SESSION, PAGE, { identity: 'work', url: fixture.siteUrl('/') });
  }, 60_000);

  afterAll(stopWorld);

  it('should leave signed-in pages and provider username links alone', async () => {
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
  }, 120_000);

  it('should stop after a provider click whose real landing origin or path differs from its declared destination', async () => {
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
  }, 120_000);

  it('should deliver verification to the existing owner handoff without a form or an automated tap', async () => {
    const before = presses.length;
    const askedBefore = surfaceEvents.filter(each => each.type === 'surface.asked').length;
    const opening = await tool({ tool: 'browser.open', name: 'verification', url: fixture.siteUrl('/verify') });
    should(opening).containEql('handed to the owner');
    should(surfaceEvents.filter(each => each.type === 'surface.asked').length).equal(askedBefore + 1);
    should(presses.length).equal(before);
    should(await pendingCards()).eql([]);
    should(recoveriesRunning()).equal(1);
    // The owner gives the page back: the recovery holds this profile's turn until they do, and the next test needs it free.
    const row = (await pages.status(SESSION)).pages.find(each => each.name === 'verification');
    if (row === undefined) throw new Error('expected the handed-over page');
    await control.handback(SESSION, { surface: 'browser', id: row.id });
    await pages.closePage(SESSION, 'verification');
    await recoveriesOver();
  }, 120_000);

  it('should refuse a queued recovery press after owner takeover', async () => {
    await act({ action: 'navigate', url: fixture.siteUrl('/logout') });
    state.duringDecision = async () => {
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
  }, 120_000);

  it('should press nothing when takeover lands during the live login re-read', async () => {
    state.duringGuard = async () => {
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
  }, 120_000);

  it('should type nothing when an ordinary agent login grant is taken over after its page check but before the queued fill', async () => {
    await pages.openPage(SESSION, 'fill-taken', {
      identity: 'work',
      url: fixture.idpUrl('/login'),
      openedBy: { by: 'agent', sessionId: SESSION },
    });
    const aliceSignIn = listing.signIns.find(each => each.account === 'ALICE');
    state.claimsHttps = true;
    const checked = await tools.pageFor(agent, 'fill-taken');
    // The owner's standing rule for alice's password form here: the grant the takeover lands in the middle of.
    const passwordField = [
      { id: 'password', sensitivity: 'secret', element: { kind: 'selector', selector: '#password' } },
    ] as const;
    const seen = await pageTarget.observe(SESSION as never, { kind: 'page', key: checked.id }, passwordField);
    if (!seen.ok) throw new Error('expected live synthetic login');
    const rule = aliceRule(['password'], [identityOf(scheme(seen.facts, 'https'), fixture.idpHost) as string]);
    const aliceKey = (await logins.accounts.seedTarget('ALICE')).key as AccountKey;
    state.ruleRecords = [{ ...rule, body: { ...rule.body, pins: { ...rule.body.pins, accountKey: aliceKey } } }];
    state.duringFill = async page => {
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
    state.claimsHttps = false;
    should(state.duringFill).equal(undefined);
    should(await tools.isTakenOver(SESSION, checked.id)).be.true();
    should(view.state).not.equal('delivered');
    const value = await pages.scriptOnPage(SESSION, 'fill-taken', {
      source: '() => document.querySelector("#password").value.length',
    });
    should(value.text).equal('0');
    for (const card of await pendingCards()) await inputs.cancel(SESSION, card.id, owner);
    state.ruleRecords = [];
    await pages.closePage(SESSION, 'fill-taken');
  }, 120_000);

  it('should leave the rule approval intact after takeover, and fill on a later retry', async () => {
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
    state.ruleRecords = [{ ...rule, body: { ...rule.body, pins: { ...rule.body.pins, accountKey: key } } }];
    const request: Parameters<typeof inputs.raise>[1] = {
      prompt: 'Synthetic provider',
      submit: 'agent',
      target,
      secretHint: signIn.id,
      fields: [...fields],
    };
    state.claimsHttps = true;
    state.duringFill = async page => {
      await control.takeover(SESSION, { surface: 'browser', id: page }, { by: 'local' });
    };
    state.fillOutcome = undefined;
    try {
      const refused = await inputs.raise(SESSION, request);
      should(state.duringFill).equal(undefined);
      should(state.fillOutcome).equal('target_changed');
      should(refused.state).equal('pending');
      should(state.ruleRecords[0]?.suspended).equal(undefined);
      const value = await pages.scriptOnPage(SESSION, opened.id, {
        source: '() => document.querySelector("#password").value.length',
      });
      should(value.text).equal('0');
      for (const card of await pendingCards()) await inputs.cancel(SESSION, card.id, owner);
      await control.handback(SESSION, { surface: 'browser', id: opened.id });
      state.fillOutcome = undefined;
      await inputs.raise(SESSION, request);
      should(state.fillOutcome).equal('typed');
    } finally {
      state.claimsHttps = false;
      for (const card of await pendingCards()) await inputs.cancel(SESSION, card.id, owner);
      await pages.closePage(SESSION, opened.id);
      state.ruleRecords = [];
    }
  }, 120_000);

  it('should refuse a decision after the document changes or its page name is reused', async () => {
    for (const replace of [false, true]) {
      state.duringDecision = async () => {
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
  }, 120_000);
});

describe.if(process.platform === 'linux')('the world of these tests', () => {
  it('should start with no link, press or typed value of the world before it, whichever file ran first', async () => {
    // Arrange
    await startWorld();
    state.document = { ...state.document, links: [aliceIn('work')] };
    presses.push({ step: 'provider-button' });
    typed.push('synthetic');
    await stopWorld();

    // Act
    await startWorld();

    // Assert
    try {
      should(state.document.links).eql([]);
      should(presses).eql([]);
      should(typed).eql([]);
    } finally {
      await stopWorld();
    }
  }, 60_000);
});
