import { describe, it } from 'bun:test';
import type { AsksApiV2, OwnerReach } from '@ferretry/core-asks/contract/v2';
import should from 'should';
import { InputAsksAdapter, leadTellSendId } from '../../../../daemon/adapters/inputs/asks.ts';
import type { InputCard } from '../../../../daemon/lib/inputs/ports.ts';
import type { AgendaId } from '../../../../daemon/lib/inputs/wire.ts';
import { account, page, site, SESSION } from './grant-fixtures.ts';
import { padInputValue } from '../../../../daemon/lib/inputs/wire.ts';
import { OWNER, PAGE_LOGIN, PASSWORD, ruleLine, USERNAME, world } from './world.ts';

/**
 * A value, a code or a phone approval wanted by a ferret that works by itself (mode auto, a lead or none): the input card IS
 * Ferretry's one item, worded as Ferretry's (it names the ferret and the job it serves), and the nearest live lead hears of it
 * once. Nothing else is raised, so the owner has ONE item and none that takes free text. The value goes to its place as ever, and
 * a rule the owner approved in advance fills with no card and no message.
 */

const github = () => ({ accounts: [account()], signIns: [site()] });

describe("the card of a ferret that works by itself is Ferretry's own words", () => {
  it('should name the ferret and the job it serves, and keep the ferret\'s own words under "The agent says"', async () => {
    const w = world({ facts: page(), byItself: { name: 'Willow', job: 'card F12' } });
    await w.service.raise(SESSION, PAGE_LOGIN);
    should(w.cards).have.length(1);
    should(w.cards[0]?.ask.startsWith('Ferretry asks for Willow, working on &F12: ')).equal(true);
    should(w.cards[0]?.prompt).equal(PAGE_LOGIN.prompt);
  });

  it('should word a title that says what is needed with the ferret\'s name, and say "a ferret" when no name is known', async () => {
    const named = world({ facts: page(), byItself: { name: 'Willow' } });
    await named.service.raise(SESSION, PAGE_LOGIN);
    should(named.cards[0]?.title.startsWith('Willow ')).equal(true);
    const anonymous = world({ facts: page(), byItself: {} });
    await anonymous.service.raise(SESSION, PAGE_LOGIN);
    should(anonymous.cards[0]?.ask.startsWith('Ferretry asks for a ferret: ')).equal(true);
  });

  it("should leave the owner's own ferret's card exactly as it was", async () => {
    const own = world({ facts: page() });
    await own.service.raise(SESSION, PAGE_LOGIN);
    should(own.cards[0]?.ask.startsWith('Ferretry asks')).equal(false);
    should(own.cards[0]?.title.startsWith('Willow')).equal(false);
  });

  it("should carry no typed value anywhere a ferret, a lead or a log can read, from the raise to the owner's Send", async () => {
    const w = world({ facts: page(), byItself: { name: 'Willow', job: 'card F12' } });
    await w.service.raise(SESSION, PAGE_LOGIN);
    const request = await w.pending();
    const sent = await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, {
        fields: [
          { field: 'user', padded: padInputValue(USERNAME) },
          { field: 'pass', padded: padInputValue(PASSWORD) },
        ],
      }),
      OWNER,
    );
    // The value went to its place (it was typed), and appears in no card, no message, no event, no audit line, no answer.
    should(w.writes.length).be.above(0);
    const everything = JSON.stringify([w.cards, w.reached, w.events, w.audits, w.notes, w.told, sent]);
    should(everything).not.containEql(PASSWORD);
    should(everything).not.containEql(USERNAME);
  });
});

describe('the owner is really needed: the service tells the agenda only then', () => {
  it("should tell the agenda once when the card is the owner's from the start", async () => {
    const w = world({ facts: page(), byItself: { name: 'Willow' } });
    await w.service.raise(SESSION, PAGE_LOGIN);
    should(w.reached).have.length(1);
    should(w.reached[0]?.session).equal(SESSION);
    should(w.reached[0]?.ask.startsWith('Ferretry asks for Willow')).equal(true);
  });

  it('should tell the agenda nothing when a standing rule fills the sign-in (the value arrives, no message)', async () => {
    const w = world({ facts: page(), grants: [ruleLine()], accounts: github(), byItself: { name: 'Willow' } });
    const view = await w.service.raise(SESSION, PAGE_LOGIN);
    should(view.state).equal('delivered');
    should(w.writes).have.length(1);
    should(w.reached).eql([]);
  });

  it('should tell the agenda once when a rule was there but could not fill, so the card stays for the owner', async () => {
    // The rule names an account the machine no longer holds: it cannot fill, so the card is the owner's after all.
    const w = world({
      facts: page(),
      grants: [ruleLine()],
      accounts: { accounts: [], signIns: [] },
      byItself: { name: 'Willow' },
    });
    const view = await w.service.raise(SESSION, PAGE_LOGIN);
    should(view.state).equal('pending');
    should(w.reached).have.length(1);
  });
});

describe("a lead asks for its helper's place: the request is the helper's, the lead may wait on it", () => {
  const LEAD = 'lead-ferret-1';
  const names = { [LEAD]: 'Hadi', [SESSION]: 'Willow' };

  it("should bind the request to the helper's surface and say on the card who asks, naming both by their names", async () => {
    const w = world({ facts: page(), names });
    const view = await w.service.raise(SESSION, PAGE_LOGIN, LEAD);
    should(view.state).equal('pending');
    should(w.cards).have.length(1);
    should(w.cards[0]?.ask.startsWith('Ferretry asks for Willow, at the request of its lead Hadi: ')).equal(true);
    should(w.cards[0]?.askedBy).equal(LEAD);
  });

  it("should word the card for an autonomous helper in Ferretry's words with the lead named too", async () => {
    const w = world({ facts: page(), names, byItself: { name: 'Willow', job: 'card F12' } });
    await w.service.raise(SESSION, PAGE_LOGIN, LEAD);
    should(
      w.cards[0]?.ask.startsWith('Ferretry asks for Willow, at the request of its lead Hadi, working on &F12: '),
    ).equal(true);
  });

  it('should let the lead wait on it (state only) and read no value', async () => {
    const w = world({ facts: page(), names });
    const view = await w.service.raise(SESSION, PAGE_LOGIN, LEAD);
    const seen = await w.service.agentView(LEAD, view.id, 0);
    should(seen.state).equal('pending');
    should(JSON.stringify(seen)).not.containEql('hunter2');
  });

  it('should refuse any other ferret asking after it, and a lead that did not ask', async () => {
    const w = world({ facts: page(), names });
    const view = await w.service.raise(SESSION, PAGE_LOGIN, LEAD);
    let stranger: unknown;
    try {
      await w.service.agentView('some-stranger', view.id, 0);
    } catch (error) {
      stranger = error;
    }
    should(stranger).be.instanceOf(Error);
    const own = world({ facts: page(), names });
    const ownView = await own.service.raise(SESSION, PAGE_LOGIN);
    let notAsked: unknown;
    try {
      await own.service.agentView(LEAD, ownView.id, 0);
    } catch (error) {
      notAsked = error;
    }
    should(notAsked).be.instanceOf(Error);
  });

  it('should not tell the lead of its own ask', async () => {
    const w = world({ facts: page(), names, byItself: { name: 'Willow' } });
    await w.service.raise(SESSION, PAGE_LOGIN, LEAD);
    should(w.reached[0]?.askedBy).equal(LEAD);
  });
});

describe('nothing ends unseen: a card of a ferret by itself that runs out unanswered', () => {
  it('should tell the service so once, when the card expires, and only when the owner was really needed', async () => {
    const w = world({ facts: page(), byItself: { name: 'Willow' } });
    await w.service.raise(SESSION, PAGE_LOGIN);
    w.clock.ms += 3_600_000;
    await w.service.sweep();
    should(w.expiredCards).have.length(1);
    should(w.expiredCards[0]?.ask.startsWith('Ferretry asks for Willow')).equal(true);
    await w.service.sweep();
    should(w.expiredCards).have.length(1);
  });

  it("should say nothing for the owner's own ferret's card that expires", async () => {
    const w = world({ facts: page() });
    await w.service.raise(SESSION, PAGE_LOGIN);
    w.clock.ms += 3_600_000;
    await w.service.sweep();
    should(w.expiredCards).eql([]);
  });
});

describe('the adapter tells the nearest live lead once and raises nothing else', () => {
  const CARD: InputCard = {
    requestId: 'a'.repeat(32),
    title: 'Willow needs a login',
    ask: 'Ferretry asks for Willow, working on &F12: Type the password for sudo@dev.',
    prompt: 'sudo password for the deploy',
    blocking: true,
    expiresAt: '2099-01-01T00:00:00.000Z',
  };
  const ID = 'A7' as AgendaId;
  /** A lead whose call name is not its id: `tell` must get the id. */
  const byItself = (lead?: string): OwnerReach => ({
    allowed: false,
    sentence: 'x',
    ...(lead === undefined ? {} : { lead: `name-of-${lead}`, leadId: lead }),
    interactiveAbove: false,
  });

  function adapter(reach: OwnerReach | undefined, over: { tellFails?: boolean } = {}) {
    const told: { ferret: string; text: string; sendId: string }[] = [];
    const raised: string[] = [];
    const passed: { ferret: string; question: string }[] = [];
    const asks = {
      ownerReach: async () => reach,
      // Anything that would put a second item on the owner's list: reachOwner must never call it (only an expiry with nobody above may).
      passToOwner: async (ferret: string, question: string) => {
        raised.push('passToOwner');
        passed.push({ ferret, question });
      },
      raise: async () => void raised.push('raise'),
      notify: async () => void raised.push('notify'),
      oneOff: async () => void raised.push('oneOff'),
      tell: async (ferret: string, text: string, sendId: string) => {
        if (over.tellFails === true) throw new Error('down');
        told.push({ ferret, text, sendId });
        return 'queued' as const;
      },
    };
    return { adapter: new InputAsksAdapter(asks as unknown as AsksApiV2, {} as never), told, raised, passed };
  }

  it('should tell the lead once, naming the helper by its name and the card, and raise nothing', async () => {
    const w = adapter(byItself('lead-1'));
    await w.adapter.reachOwner('helper-1', CARD, ID);
    should(w.raised).eql([]);
    should(w.told).have.length(1);
    should(w.told[0]?.ferret).equal('lead-1');
    should(w.told[0]?.sendId).equal(leadTellSendId('helper-1', CARD.requestId));
    should(w.told[0]?.text).containEql('Willow');
    should(w.told[0]?.text).containEql('A7');
    should(w.told[0]?.text).containEql('you need do nothing');
    // The ferret's own words are not said twice: the card's ask is the one statement of the need.
    should(w.told[0]?.text).not.containEql('The ferret said');
    should(w.told[0]?.text).not.containEql(CARD.prompt);
  });

  it("should tell nobody and raise nothing when no live ferret is above, or the ferret is the owner's own, or nothing can be read", async () => {
    for (const reach of [byItself(undefined), { allowed: true } as OwnerReach, undefined]) {
      const w = adapter(reach);
      await w.adapter.reachOwner('f1', CARD, ID);
      should([w.told, w.raised]).eql([[], []]);
    }
  });

  it('should not tell a lead that asked for the place itself', async () => {
    const w = adapter(byItself('lead-1'));
    await w.adapter.reachOwner('helper-1', { ...CARD, askedBy: 'lead-1' }, ID);
    should([w.told, w.raised]).eql([[], []]);
  });

  it('should say how long the card stands, and that a password or code is never shown to the lead', async () => {
    const w = adapter(byItself('lead-1'));
    await w.adapter.reachOwner('helper-1', CARD, ID, 600_000);
    should(w.told[0]?.text).containEql('it stands for 10 minutes');
    should(w.told[0]?.text).containEql('never shown to you');
    should(w.told[0]?.text).not.containEql('neither of you sees it');
  });

  it('should tell the lead once when the card runs out, naming the card, and never carry a value', async () => {
    const w = adapter(byItself('lead-1'));
    await w.adapter.expired('helper-1', CARD, ID);
    should(w.told).have.length(1);
    should(w.told[0]?.ferret).equal('lead-1');
    should(w.told[0]?.sendId).equal(`${leadTellSendId('helper-1', CARD.requestId)}:expired`);
    should(w.told[0]?.text).containEql('Nobody answered in time');
    should(w.raised).eql([]);
  });

  it("should put the expiry in Ferretry's own item, in words, when nobody live is above, and do nothing for an allowed ferret or a lead's own ask", async () => {
    const none = adapter(byItself(undefined));
    await none.adapter.expired('helper-1', CARD, ID);
    should(none.told).eql([]);
    should(none.passed).have.length(1);
    should(none.passed[0]?.question).containEql('has NOT been done');
    const allowed = adapter({ allowed: true } as OwnerReach);
    await allowed.adapter.expired('helper-1', CARD, ID);
    should([allowed.told, allowed.passed]).eql([[], []]);
    const asked = adapter(byItself('lead-1'));
    await asked.adapter.expired('helper-1', { ...CARD, askedBy: 'lead-1' }, ID);
    should([asked.told, asked.passed]).eql([[], []]);
  });

  it('should never throw when the lead cannot be told', async () => {
    const w = adapter(byItself('lead-1'), { tellFails: true });
    await w.adapter.reachOwner('helper-1', CARD, ID);
    should(w.raised).eql([]);
  });
});
