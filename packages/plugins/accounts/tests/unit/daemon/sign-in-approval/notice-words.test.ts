import { describe, it } from 'bun:test';
import { checkNoticeWords, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { deviceCodeAskWords } from '../../../../contract/routes/device-codes.ts';
import { phoneApprovalWords } from '../../../../contract/routes/phone-approval.ts';
import { IdentityRelink } from '../../../../daemon/lib/identity-relink.ts';
import {
  DeviceCodeAsksAdapter,
  JustInTimeGrantAsksAdapter,
  PhoneApprovalAsksAdapter,
  SignInApprovalAsks,
  SignInStopAsksAdapter,
} from '../../../../daemon/lib/sign-in-approval/asks.ts';
import { SignInStops } from '../../../../daemon/lib/sign-in-stop/service.ts';
import { SshGrantAsksAdapter } from '../../../../daemon/lib/ssh-keys/asks.ts';
import { SshGrants } from '../../../../daemon/lib/ssh-keys/grants.ts';

/**
 * THE WORDS OF EVERY APPROVAL ACCOUNTS RAISES, with the worst input there is: a ferret named with forty words, a site, an account
 * and a server as long as a name can be, and a ferret nobody named. The stub every raise goes through (`StubAsksV2`) refuses a
 * daemon notice whose title is over 50 characters, holds an id or says a word of the code, so a raise that returns is words the
 * owner can read. What these tests add: the OWNER still gets the whole site, account or server (it is whole in the details, only
 * cut at a word in the one sentence), and the ferret is named in the title.
 */

const LONG_NAME = 'a-very-long-callsign-that-keeps-going-and-going-for-a-whole-line';
const LONG_HOST = `${'a'.repeat(40)}.${'b'.repeat(40)}.${'c'.repeat(63)}.example.com`;
const view = () => {
  const store = new StubAsksV2Store();
  return { store, view: store.view('accounts') };
};
const first = (store: StubAsksV2Store) => [...store.asks.values()][0]?.full;

describe('the words of an approval', () => {
  it('should name the ferret in the title, cut at a word, and a ferret nobody named as "A ferret"', async () => {
    const named = view();
    await new SshGrants({
      asks: new SshGrantAsksAdapter(new SignInApprovalAsks(named.view, async () => LONG_NAME), named.view),
      nowMs: () => 0,
    }).need({ ferret: 'f1', account: 'DEPLOY', server: 'ss_00000001', target: 'deploy@box' });
    const title = first(named.store)?.title ?? '';
    should(title.length).be.belowOrEqual(50);
    should(title).endWith('wants to use an SSH key');
    should(title).startWith('A-very-long');

    const unnamed = view();
    await new SshGrants({
      asks: new SshGrantAsksAdapter(new SignInApprovalAsks(unnamed.view), unnamed.view),
      nowMs: () => 0,
    }).need({ ferret: 'f1', account: 'DEPLOY', server: 'ss_00000001', target: 'deploy@box' });
    should(first(unnamed.store)?.title).equal('A ferret wants to use an SSH key');
  });

  it('should keep the whole server in the details of an SSH key request whose name is too long for the sentence', async () => {
    const { store, view: asks } = view();
    await new SshGrants({
      asks: new SshGrantAsksAdapter(new SignInApprovalAsks(asks, async () => 'Willow'), asks),
      nowMs: () => 0,
    }).need({ ferret: 'f1', account: 'DEPLOY', server: 'ss_00000001', target: `deploy@${LONG_HOST}` });
    const held = first(store);
    should(held?.why.length).be.belowOrEqual(160);
    should(held?.context).containEql(`Server: deploy@${LONG_HOST}`);
    should(held?.why).containEql('8 hours');
  });

  it('should keep the whole site of a stopped sign-in in the details', async () => {
    const { store, view: asks } = view();
    const stops = new SignInStops({
      asks: new SignInStopAsksAdapter(new SignInApprovalAsks(asks, async () => LONG_NAME), asks),
      notifier: { tell: async () => undefined },
      accountOf: async () => undefined,
      nowMs: () => 1_000_000,
      ids: () => `ss_${'1'.repeat(24)}` as never,
    });
    await stops.raise({
      ferret: 'f1',
      identity: 'work',
      host: LONG_HOST,
      signIn: 'si_0000000000000001',
      step: 'unknown',
      why: 'the page shows nothing this sign-in can read as a step',
    } as never);
    const held = first(store);
    should(held?.title.length).be.belowOrEqual(50);
    should(held?.why.length).be.belowOrEqual(160);
    should(held?.context).containEql(`Site: ${LONG_HOST}`);
  });

  it('should keep the whole place of a phone approval in the details, and no account in any of it', async () => {
    const { store, view: asks } = view();
    const approval = {
      surface: 'browser' as const,
      origin: `https://${LONG_HOST}`,
      account: { id: 'CLICKUP', label: 'ClickUp' },
      username: 'a@gmail.com',
      agentName: LONG_NAME,
    };
    const words = phoneApprovalWords(approval as never);
    await new PhoneApprovalAsksAdapter(asks).raise('f1', {
      approvalId: `pa_${'f'.repeat(24)}`,
      title: words.title,
      ferretDoes: words.ferretDoes,
      agentName: approval.agentName,
      why: words.agendaWhy,
      context: [`Asked by ${approval.agentName}.`, words.placeLine, words.warning].join('\n'),
      howToResolve: 'h',
    });
    const held = first(store);
    should(held?.title.length).be.belowOrEqual(50);
    should(held?.why.length).be.belowOrEqual(160);
    should(held?.context).containEql(LONG_HOST);
    should(JSON.stringify(held)).not.containEql('ClickUp').and.not.containEql('a@gmail.com');
  });

  it('should word a device sign-in with the ferret and the service, and keep the service whole in the details', async () => {
    const { store, view: asks } = view();
    const label = 'A service whose name is long enough to need cutting in the sentence under the title';
    await new DeviceCodeAsksAdapter(asks).raise('f1', {
      id: `dc_${'a'.repeat(24)}`,
      ...deviceCodeAskWords({ agentName: LONG_NAME, terminal: 'dev', program: 'aws', service: 'aws' } as never, label),
      agentName: LONG_NAME,
      agendaContext: 'The code is in the window.',
    });
    const held = first(store);
    should(held?.title.length).be.belowOrEqual(50);
    should(held?.title).endWith('needs a device sign-in');
    should(held?.why.length).be.belowOrEqual(160);
    should(held?.context).containEql(label);
  });

  it('should raise a just-in-time card whose title names the ferret and whose sentence says what a yes does', async () => {
    const { store, view: asks } = view();
    await new JustInTimeGrantAsksAdapter(new SignInApprovalAsks(asks, async () => 'Willow'), asks).raise('f1', {
      profile: 'work',
      root: `si_${'a'.repeat(16)}` as never,
      episode: '1-0',
      generation: 0,
      ferretDoes: 'needs your OK to sign in',
      why: 'One yes lets it sign in on github.com, for up to 8 hours.',
      context: 'Browser profile: work\nSites: github.com',
      howToResolve: 'Open the request and answer yes or no.',
    });
    should(first(store)?.title).equal('Willow needs your OK to sign in');
  });

  it('should keep a registry request within 50 characters for a ferret named with the most letters a name keeps', async () => {
    const { store, view: asks } = view();
    const callsign = 'a'.repeat(22);
    await new JustInTimeGrantAsksAdapter(new SignInApprovalAsks(asks, async () => callsign), asks).raise('f1', {
      profile: 'work',
      root: `si_${'b'.repeat(16)}` as never,
      episode: '1-0',
      generation: 0,
      ferretDoes: 'needs access to a registry',
      why: 'A yes sends the saved token to registry.example.com, for up to 8 hours.',
      context: 'Browser profile: work\nRegistry: registry.example.com',
      howToResolve: 'Open the request and answer yes or no.',
    });
    const held = first(store);
    should(held?.title.length).be.belowOrEqual(50);
    checkNoticeWords({ title: held?.title ?? '', why: held?.why ?? '', context: held?.context });
  });

  it('should say a forgotten link with the whole site in the details, never the account', async () => {
    const { store, view: asks } = view();
    const relink = new IdentityRelink({
      asks: new SignInApprovalAsks(asks),
      board: async () => 'owner-ferret',
      links: { forgotten: async () => [] },
    });
    await relink.ask(
      [
        {
          signIn: `si_${'3'.repeat(16)}` as never,
          identity: 'a-long-identity-name-of-31-chars',
          forgottenAt: '2026-12-09T00:00:00.000Z' as never,
        },
      ],
      () => [LONG_HOST],
    );
    const held = first(store);
    should(held?.title).equal('Link a saved sign-in again?');
    should(held?.why.length).be.belowOrEqual(160);
    should(held?.context).containEql(`Site: ${LONG_HOST}`);
  });
  it('should say a sign-in to a service Ferretry does not know, and to a known one, as whole sentences', () => {
    const base = { agentName: 'wren', terminal: 'dev', program: 'gh' } as const;
    const unknown = deviceCodeAskWords({ ...base, service: 'other' }, 'a service Ferretry does not know');
    const known = deviceCodeAskWords({ ...base, service: 'github' } as never, 'GitHub');
    should(unknown.why).equal('Approve the sign-in on your phone only if you asked for it.');
    should(known.why).equal('Approve the sign-in to GitHub on your phone only if you asked for it.');
    should(unknown.context).containEql('a service Ferretry does not know');
    checkNoticeWords({ title: 'wren needs a device sign-in', why: unknown.why, context: unknown.context });
    checkNoticeWords({ title: 'wren needs a device sign-in', why: known.why, context: known.context });
  });
});
