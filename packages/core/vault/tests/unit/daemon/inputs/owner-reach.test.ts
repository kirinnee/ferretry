import { describe, it } from 'bun:test';
import type { AsksApiV2, OwnerReach } from '@ferretry/core-asks/contract/v2';
import should from 'should';
import { InputAsksAdapter, leadTellSendId } from '../../../../daemon/adapters/inputs/asks.ts';
import type { InputCard } from '../../../../daemon/lib/inputs/ports.ts';
import type { AgendaId } from '../../../../daemon/lib/inputs/wire.ts';
import { account, page, site, SESSION } from './grant-fixtures.ts';
import { PAGE_LOGIN, ruleLine, world } from './world.ts';

/**
 * A value, a code or a phone approval wanted by a ferret that works by itself (mode auto, a lead or none): the owner is
 * really needed, so the need becomes Ferretry's OWN item and the nearest live lead hears of it once. The card is raised as
 * ever, so the value goes straight to its place and nothing hangs. A rule the owner approved in advance fills with none of it.
 */

const github = () => ({ accounts: [account()], signIns: [site()] });

describe('the owner is really needed: the service tells the agenda only then', () => {
  it("should tell the agenda once when the card is the owner's from the start", async () => {
    const w = world({ facts: page() });
    await w.service.raise(SESSION, PAGE_LOGIN);
    should(w.reached).have.length(1);
    should(w.reached[0]?.session).equal(SESSION);
    should(w.reached[0]?.prompt).equal(PAGE_LOGIN.prompt);
  });

  it('should tell the agenda nothing when a standing rule fills the sign-in (no card, no item, no message)', async () => {
    const w = world({ facts: page(), grants: [ruleLine()], accounts: github() });
    const view = await w.service.raise(SESSION, PAGE_LOGIN);
    should(view.state).equal('delivered');
    should(w.reached).eql([]);
  });

  it('should tell the agenda once when a rule was there but did not apply, so the card stays for the owner', async () => {
    // The rule names an account the machine no longer holds: it cannot fill, so the card is the owner's after all.
    const w = world({ facts: page(), grants: [ruleLine()], accounts: { accounts: [], signIns: [] } });
    const view = await w.service.raise(SESSION, PAGE_LOGIN);
    should(view.state).equal('pending');
    should(w.reached).have.length(1);
  });
});

describe("the adapter: Ferretry's own item and one message to the live lead", () => {
  const CARD: InputCard = {
    requestId: 'a'.repeat(32),
    title: 'Needs a login',
    ask: 'Type the password for sudo@dev.',
    prompt: 'sudo password for the deploy',
    blocking: true,
    expiresAt: '2099-01-01T00:00:00.000Z',
  };
  const ID = 'A7' as AgendaId;
  const byItself = (lead?: string): OwnerReach => ({
    allowed: false,
    sentence: 'x',
    ...(lead === undefined ? {} : { lead }),
    interactiveAbove: false,
  });

  function adapter(
    reach: OwnerReach | undefined,
    over: { passFails?: boolean; tellFails?: boolean; noPass?: boolean } = {},
  ) {
    const passed: { ferret: string; question: string }[] = [];
    const told: { ferret: string; text: string; sendId: string }[] = [];
    const asks = {
      ownerReach: async () => reach,
      ...(over.noPass === true
        ? {}
        : {
            passToOwner: async (ferret: string, question: string) => {
              if (over.passFails === true) throw new Error('refused');
              passed.push({ ferret, question });
              return { joined: false };
            },
          }),
      tell: async (ferret: string, text: string, sendId: string) => {
        if (over.tellFails === true) throw new Error('down');
        told.push({ ferret, text, sendId });
        return 'queued' as const;
      },
    };
    return { adapter: new InputAsksAdapter(asks as unknown as AsksApiV2, {} as never), passed, told };
  }

  it("should pass the need to the owner as Ferretry's own item AND tell the nearest live lead once, when a lead is above", async () => {
    const w = adapter(byItself('lead-1'));
    await w.adapter.reachOwner('helper-1', CARD, ID);
    should(w.passed).have.length(1);
    should(w.passed[0]?.ferret).equal('helper-1');
    should(w.passed[0]?.question).containEql('Type the password for sudo@dev.');
    should(w.told).have.length(1);
    should(w.told[0]?.ferret).equal('lead-1');
    should(w.told[0]?.sendId).equal(leadTellSendId('helper-1', CARD.requestId));
    should(w.told[0]?.text).containEql('helper-1');
    should(w.told[0]?.text).containEql('A7');
  });

  it('should pass the need to the owner and tell nobody when nothing above runs', async () => {
    const w = adapter(byItself(undefined));
    await w.adapter.reachOwner('helper-1', CARD, ID);
    should(w.passed).have.length(1);
    should(w.told).eql([]);
  });

  it("should do nothing for the owner's own ferret, or when the rule cannot be read at all", async () => {
    const own = adapter({ allowed: true });
    await own.adapter.reachOwner('f1', CARD, ID);
    should([own.passed, own.told]).eql([[], []]);
    const unread = adapter(undefined);
    await unread.adapter.reachOwner('f1', CARD, ID);
    should([unread.passed, unread.told]).eql([[], []]);
  });

  it('should still tell the lead when the item cannot be raised, and never throw when either fails', async () => {
    const noItem = adapter(byItself('lead-1'), { passFails: true });
    await noItem.adapter.reachOwner('helper-1', CARD, ID);
    should(noItem.told).have.length(1);
    const noTell = adapter(byItself('lead-1'), { tellFails: true });
    await noTell.adapter.reachOwner('helper-1', CARD, ID);
    should(noTell.passed).have.length(1);
    const neither = adapter(byItself('lead-1'), { noPass: true });
    await neither.adapter.reachOwner('helper-1', CARD, ID);
    should(neither.told).have.length(1);
  });

  it("should never carry a typed value: the words are the card's own ask and the ferret's prompt", async () => {
    const w = adapter(byItself('lead-1'));
    await w.adapter.reachOwner('helper-1', CARD, ID);
    should(w.passed[0]?.question).containEql('you never see it');
    for (const text of [w.passed[0]?.question ?? '', w.told[0]?.text ?? '']) should(text).not.containEql('hunter2');
  });
});
