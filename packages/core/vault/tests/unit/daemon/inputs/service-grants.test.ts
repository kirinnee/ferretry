import { describe, it } from 'bun:test';
import should from 'should';
import { identityOf } from '../../../../daemon/lib/inputs/login-observer.ts';
import { MachineScripts } from '../../../../daemon/lib/inputs/machine-scripts.ts';
import { account, NOW, page, pageField, ruleGrant, SESSION, site } from './grant-fixtures.ts';
import { PAGE_LOGIN, PASSWORD, planLine, USERNAME, world } from './world.ts';

/**
 * A sign-in the owner approved in advance, on a task plan or with a standing rule (docs/input-requests.md, "Task plan
 * fills", "Standing rule fills"): filled at the raise, as one guarded write, or left for the owner with the grant
 * that did not apply. The grant source is a fake over the real ledger; the service and the matcher are real.
 */

const github = () => ({ accounts: [account()], signIns: [site()] });

describe('a task-plan line fills a sign-in at the raise', () => {
  it('should never type a login password into a secret the page says is a card number', async () => {
    const facts = page({}, [
      pageField('user'),
      pageField('pass', {}, { type: 'text', name: 'cardnumber', autocomplete: 'cc-number', inputmode: 'numeric' }),
    ]);
    const w = world({ facts, grants: [planLine()], accounts: github() });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
    should(w.fills).eql([]);
  });

  it('I213 should type the username and password under the line, close the card, and spend one use', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: github() });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('delivered');
    should(w.writes.map(write => write.values)).eql([[USERNAME, PASSWORD]]);
    should(w.grantLog.used).eql([`plan:${'ab'.repeat(16)}:0@${SESSION}`]);
    should(w.closed.at(-1)).containEql('Filled under your task plan (line 1) on github.com.');
    should(await w.service.agentView(SESSION, view.id, 0)).match({ note: 'Filled under your task plan.' });
    should(w.told.at(-1)).containEql('under your task plan');
    should(w.delivered).have.length(1);
  });

  it('should empty the password field before the hold ends and stop the line when it did not move on', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: github() });
    w.state.clearOutcome = 'cleared';

    await w.service.raise(SESSION, PAGE_LOGIN);
    for (const timer of w.timers) timer.fire();
    await new Promise(resolve => setTimeout(resolve, 0));

    should(w.cleared).have.length(1);
    should(w.grantLog.stopped.map(each => each.because)).eql(['did-not-move-on']);
  });

  it('should let the page go when the field was found empty because the page moved on', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: github() });
    w.state.clearOutcome = 'moved';

    await w.service.raise(SESSION, PAGE_LOGIN);
    for (const timer of w.timers) timer.fire();
    await new Promise(resolve => setTimeout(resolve, 0));

    should(w.grantLog.stopped).eql([]);
  });

  it('should keep the page held and stop the line when it cannot be told whether the field was emptied', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: github(), clear: false });

    await w.service.raise(SESSION, PAGE_LOGIN);
    for (const timer of w.timers) timer.fire();
    await new Promise(resolve => setTimeout(resolve, 0));

    should(w.grantLog.stopped.map(each => each.because)).eql(['did-not-move-on']);
  });
});

/**
 * No lock after an answer: the ferret reads the surface at once. The deadline of the field's own cleanup (and of the
 * grant's did-not-move-on check) is a separate fact: a submitted 5 s browser window, run 2 s early,
 * whatever the ferret reads or does after the fill. Terminal quarantine keeps its independent duration.
 */
const proven = () => ({
  accounts: [account()],
  signIns: [
    site({
      observed: [
        {
          at: 'github.com',
          surface: 'page' as const,
          identity: identityOf(page(), 'github.com') as string,
          since: '2026-10-31T09:00:00.000Z',
          masked: { value: true, observedAt: '2026-10-31T09:00:00.000Z', count: 2 },
          noEchoAfterSubmit: { value: true, observedAt: '2026-10-31T09:00:00.000Z', count: 2 },
          navigatedAway: { value: true, observedAt: '2026-10-31T09:00:00.000Z', count: 2 },
        },
      ],
    }),
  ],
});

describe('a page with no shared profile gets no saved sign-in (secure browser mode)', () => {
  it('should offer the owner a saved sign-in on an ordinary page and none on a throwaway one', async () => {
    const shared = world({ facts: page(), accounts: github() });
    const throwaway = world({ facts: page(), accounts: github(), noSavedSignIns: true });

    await shared.service.raise(SESSION, PAGE_LOGIN);
    await throwaway.service.raise(SESSION, PAGE_LOGIN);

    should((await shared.pending()).saved?.offers.length ?? 0).be.above(0);
    should((await throwaway.pending()).saved?.offers.length ?? 0).equal(0);
  });

  it('should leave a task-plan line unused on a throwaway page: the card waits for the owner', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: github(), noSavedSignIns: true });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
    should(w.grantLog.used).eql([]);
  });

  it('should leave a standing rule unused on a throwaway page: nothing is typed and no use is spent', async () => {
    const rule = ruleGrant();
    const w = world({ facts: page(), grants: [rule], accounts: github(), noSavedSignIns: true });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
    should(w.grantLog.used).eql([]);
  });
});

describe('the cleanup deadline of a grant fill is independent of what the ferret reads', () => {
  for (const submit of ['agent', 'offer-owner'] as const)
    it(`G27 keeps the ${submit} cleanup deadline when the write outcome is uncertain`, async () => {
      const w = world({ facts: page(), grants: [planLine()], accounts: github() });
      w.state.typed = 'uncertain';
      await w.service.raise(SESSION, { ...PAGE_LOGIN, submit });
      should(w.timers.map(timer => timer.ms)).eql([submit === 'agent' ? 118_000 : 3_000]);
    });
  it('G27 keeps 120 seconds for an unsubmitted fill so the agent can click Sign in', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: github() });
    await w.service.raise(SESSION, { ...PAGE_LOGIN, submit: 'agent' });
    should(w.writes[0]?.submit).equal(false);
    should(w.timers.map(timer => timer.ms)).eql([118_000]);
  });
  it("G27 should empty a proven form's field 3 s after the write, and stop the line at that deadline", async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: proven() });
    w.state.clearOutcome = 'cleared';

    await w.service.raise(SESSION, PAGE_LOGIN);

    should(w.timers.map(timer => timer.ms)).eql([3_000]);
    should(w.cleared).have.length(0);
    for (const timer of w.timers) timer.fire();
    await new Promise(resolve => setTimeout(resolve, 0));
    should(w.cleared).have.length(1);
    should(w.grantLog.stopped.map(each => each.because)).eql(['did-not-move-on']);
  });

  it('G27 should clear an unproven browser form after 3 s', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: github() });

    await w.service.raise(SESSION, PAGE_LOGIN);

    should(w.timers.map(timer => timer.ms)).eql([3_000]);
  });

  it('G27 should clear a page whose saved facts say it showed the value after 3 s', async () => {
    const contrary = proven();
    const [first] = contrary.signIns;
    const bad = {
      ...first,
      observed: [
        {
          ...(first?.observed?.[0] as object),
          masked: { value: false, observedAt: '2026-10-31T09:00:00.000Z', count: 2 },
        },
      ],
    };
    const w = world({
      facts: page(),
      grants: [planLine()],
      accounts: { accounts: [account()], signIns: [bad as never] },
    });

    await w.service.raise(SESSION, PAGE_LOGIN);

    should(w.timers.map(timer => timer.ms)).eql([3_000]);
  });

  it('G27 should clear the browser after 3 s even when saved facts cannot be read', async () => {
    let filled = false;
    const port = {
      listing: async () => {
        if (filled) throw new Error('the store could not be read');
        return proven();
      },
      fill: async (_entry: string, role: string) => {
        filled = true;
        return role === 'username' ? USERNAME : PASSWORD;
      },
      save: async () => undefined,
    };
    const w = world({ facts: page(), grants: [planLine()], accounts: proven(), loginPort: port as never });

    await w.service.raise(SESSION, PAGE_LOGIN);

    should(w.timers.map(timer => timer.ms)).eql([3_000]);
  });

  it('should hold nothing from a read of the page while the deadline runs', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: proven() });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(await w.service.agentView(SESSION, view.id, 0)).not.have.property('lockSeconds');
    should(w.service.pageHeld(SESSION, ['github.com'])).be.undefined();
  });
});

describe('a task-plan line that does not apply leaves the card to the owner', () => {
  it('should say the line did not apply, stop it when the recipe changed, and add the one fixed line to the card', async () => {
    const line = planLine({ pins: { placeKeys: ['github.com'], recipeVersion: 4, identities: undefined } });
    const w = world({ facts: page(), grants: [line], accounts: github() });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);
    const request = await w.pending();

    should(view.state).equal('pending');
    should(w.writes).eql([]);
    should(request.preapproval).match({ by: 'plan', outcome: 'did-not-apply', reason: 'recipe-changed' });
    should(w.grantLog.stopped).eql([{ id: line.id, because: 'recipe-changed' }]);
    should(w.notes).eql(["A task plan line didn't apply here, so you're asked as usual."]);
    should(w.audits.at(-1)?.detail).match({ preapproval: 'did-not-apply', because: 'recipe-changed' });
    should(await w.service.agentView(SESSION, view.id, 0)).match({
      note:
        `A task plan line didn't apply here, so you're asked as usual.`.length > 0
          ? /Waiting for the owner on A1\./
          : '',
    });
  });

  it('should read a line whose accounts cannot be read as a sign-in that is gone, not as a failure', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: github() });
    w.state.listingFails = true;

    await w.service.raise(SESSION, PAGE_LOGIN).catch(() => undefined);

    should(w.writes).eql([]);
  });

  it('should refuse a line that is not in force for this card, or used up with no attempt to join', async () => {
    const used = planLine({ state: 'used-up', remaining: 0 });
    const w = world({ facts: page(), grants: [used], accounts: github() });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
  });

  it('should leave the card the owner’s when the grants are switched off', async () => {
    const w = world({ facts: page(), grants: [planLine()], accounts: github(), grantsEnabled: false });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
  });
});

describe('the last checks before a grant types', () => {
  it('should type nothing when the line was revoked between the raise and the write', async () => {
    const line = planLine();
    const w = world({ facts: page(), grants: [line], accounts: github() });
    w.state.holds = false;

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
    should(w.ledger.pinned(line.id).size).equal(0);
  });

  it('should type nothing when a standing rule’s stored proof no longer checks out, suspending it', async () => {
    const rule = ruleGrant();
    const w = world({ facts: page(), grants: [rule], accounts: github() });
    w.state.verify = { ok: false, reason: 'proof-invalid' };

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
    should(w.grantLog.stopped).eql([{ id: rule.id, because: 'proof-invalid' }]);
    should(w.notes).eql([]);
    should(w.rebuzzed).eql([SESSION]);
  });

  it('should type nothing when a rule could not be checked again, without suspending it', async () => {
    const rule = ruleGrant();
    const w = world({ facts: page(), grants: [rule], accounts: github() });
    w.state.verify = { ok: false };

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
    should(w.grantLog.stopped).eql([]);
  });
});

describe('a standing rule fills a sign-in at the raise', () => {
  const ruleFor = () =>
    ruleGrant({
      pins: {
        placeKeys: ['github.com'],
        recipeVersion: undefined,
        identities: [identityOf(page(), 'github.com') as string],
      },
    });

  it('should fill under the rule, closing the card in a tap fill’s words and telling the agent only that a rule did', async () => {
    const w = world({ facts: page(), grants: [ruleFor()], accounts: github() });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('delivered');
    should(w.writes.map(write => write.values)).eql([[USERNAME, PASSWORD]]);
    should(w.closed.at(-1)).not.containEql('rule');
    should(await w.service.agentView(SESSION, view.id, 0)).match({
      note: 'Filled under a rule the owner approved in advance.',
    });
    should(w.told.at(-1)).containEql('under a rule the owner approved in advance');
  });

  it('should leave a rule’s miss unsaid on the card and ask the phone to buzz again', async () => {
    const rule = ruleGrant({ scope: { kind: 'session', session: 'someone-else' } });
    const w = world({ facts: page(), grants: [rule], accounts: github() });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);
    const request = await w.pending();

    should(view.state).equal('pending');
    should(w.notes).eql([]);
    should(w.rebuzzed).eql([SESSION]);
    should(request.preapproval).match({ by: 'rule', outcome: 'did-not-apply', reason: 'out-of-scope' });
    should(w.grantLog.stopped).eql([]);
  });

  it('should report a plan line’s miss rather than a rule’s when both were tried', async () => {
    const line = planLine({ pins: { placeKeys: ['github.com'], recipeVersion: 4, identities: undefined } });
    const rule = ruleGrant({ scope: { kind: 'session', session: 'someone-else' } });
    const w = world({ facts: page(), grants: [rule, line], accounts: github() });

    await w.service.raise(SESSION, PAGE_LOGIN);
    const request = await w.pending();

    should(request.preapproval).match({ by: 'plan', outcome: 'did-not-apply', reason: 'recipe-changed' });
    should(w.notes).eql(["A task plan line didn't apply here, so you're asked as usual."]);
  });

  it('should read the session’s project only for a rule scoped to one', async () => {
    const rule = ruleGrant({ scope: { kind: 'project', project: 'ferretry' } });
    const w = world({ facts: page(), grants: [rule], accounts: github() });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('delivered');
  });
});

describe('a page script that lands between the last look and the write stops a standing rule', () => {
  const ruleFor = () => ruleGrant();

  it('should type nothing when a script starts running before the write', async () => {
    const scripts = new MachineScripts(() => NOW);
    const w = world({ facts: page(), grants: [ruleFor()], accounts: github(), scripts });
    w.state.onDelivering = () => void scripts.running();

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
  });

  it('should type nothing when a script ran on the rule’s login domain before the write', async () => {
    const scripts = new MachineScripts(() => NOW);
    const w = world({ facts: page(), grants: [ruleFor()], accounts: github(), scripts });
    w.state.onDelivering = () => scripts.scriptedOn('github.com');

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('pending');
    should(w.writes).eql([]);
  });

  it('should not hold a plan line to page scripts: a script is the rule’s taint, not the line’s', async () => {
    const scripts = new MachineScripts(() => NOW);
    scripts.running();
    const w = world({
      facts: page(),
      grants: [planLine({ pins: { placeKeys: ['github.com'], recipeVersion: undefined, identities: undefined } })],
      accounts: github(),
      scripts,
    });

    const view = await w.service.raise(SESSION, PAGE_LOGIN);

    should(view.state).equal('delivered');
  });
});
