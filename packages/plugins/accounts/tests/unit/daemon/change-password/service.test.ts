import { describe, it } from 'bun:test';
import { ferretInTitle } from '@ferretry/core-asks/contract/v2';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { meetsRules, parsePasswordRules } from '../../../../daemon/lib/generator.ts';
import type { PasswordChanges } from '../../../../daemon/lib/change-password/service.ts';
import { changePasswordToolHandler, changePasswordWords } from '../../../../daemon/lib/change-password/tool.ts';
import { type OwnerReachView } from '@ferretry/core-vault/contract';
import { account, everything, GITHUB, listing, OLD, settle, world } from './world.ts';

describe('a ferret asks', () => {
  it('should raise ONE request naming the account, site and who asked, and change nothing', async () => {
    const w = world();
    const answer = await w.service.ask('ferret-1', 'GitHub work');
    should(answer).eql({ status: 'waiting', request: 'A1' });
    should(w.calls.change).eql([]);
    should(w.pending).eql([]);
    should(w.state).eql({ current: OLD, promoted: 0, typed: [] });
    const [card] = w.service.cards();
    should(card?.account).eql({ id: GITHUB, label: 'GitHub work' });
    should(card?.host).equal('github.com');
    should(card?.askedBy).eql({ kind: 'ferret', ferret: 'ferret-1' });
    should(w.service.hasOpen('ferret-1')).be.true();
    should(w.service.hasOpen('ferret-2')).be.false();
  });

  it('should answer the open request again, not raise a second one, and find an account by its handle too', async () => {
    const w = world();
    await w.service.ask('ferret-1', 'github work');
    should(await w.service.ask('ferret-1', GITHUB)).eql({ status: 'waiting', request: 'A1' });
    should(w.raised).have.length(1);
  });

  it('should refuse an unknown account, Never, no password, and an account at several sites with none named', async () => {
    should((await world().service.ask('f', 'Nope')).status).equal('stopped');
    const never = await world({ switchOf: 'never' }).service.ask('f', 'GitHub work');
    should(never.status === 'stopped' && never.why).match(/Never/u);
    const bare = await world({ list: listing([account({ fields: { password: false } })]) }).service.ask(
      'f',
      'GitHub work',
    );
    should(bare.status === 'stopped' && bare.why).match(/no password/u);
    const many = await world({ list: listing(undefined, ['a.example.com', 'b.example.com']) }).service.ask(
      'f',
      'GitHub work',
    );
    should(many.status === 'stopped' && many.why).match(/several sites/u);
    const named = world({ list: listing(undefined, ['a.example.com', 'b.example.com']) });
    should(await named.service.ask('f', 'GitHub work', 'b.example.com')).eql({ status: 'waiting', request: 'A1' });
    should(named.service.cards()[0]?.host).equal('b.example.com');
  });

  it('should never offer an SSH key account or a Git account for a website password change', async () => {
    // An SSH key account is refused even if it somehow carried a password and a website sign-in; the ferret and the owner both.
    const ssh = world({ list: listing([account({ kind: 'ssh-key', label: 'Deploy key' })]) });
    const asked = await ssh.service.ask('f', 'Deploy key');
    should(asked.status === 'stopped' && asked.why).match(/SSH key/u);
    const started = await ssh.service.start('f', 'Deploy key');
    should(started.status === 'stopped' && started.why).match(/SSH key/u);
    should(ssh.raised).have.length(0);
    should(ssh.service.cards()).have.length(0);
    // A Git account is not in the account list at all (it lives in Git accounts), so naming one finds nothing to change.
    const git = world();
    for (const named of ['GitHub · octo', 'octo', 'git-accounts']) {
      const answer = await git.service.ask('f', named);
      should(answer.status === 'stopped' && answer.why).match(/No account like that/u);
      should((await git.service.start('f', named)).status).equal('stopped');
    }
    should(git.raised).have.length(0);
    // A login account stays eligible.
    should((await world({ list: listing([account({ kind: 'login' })]) }).service.ask('f', 'GitHub work')).status).equal(
      'waiting',
    );
  });

  it('should be capped, and say so', async () => {
    const answer = await world({ cap: false }).service.ask('f', 'GitHub work');
    should(answer.status === 'stopped' && answer.why).match(/10 times/u);
  });

  it('should never raise for a terminal-only or provider-only account', async () => {
    const w = world({ list: { accounts: [account()], signIns: [] } as never });
    const answer = await w.service.ask('f', 'GitHub work');
    should(answer.status === 'stopped' && answer.why).match(/no password sign-in on a website/u);
  });
});

describe('the owner answers', () => {
  it('returns the saved outcome before the cap, without spending another request, only for its caller and account', async () => {
    const options = { cap: true };
    const w = world(options);
    await w.service.ask('f', GITHUB);
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    options.cap = false;
    should((await w.service.ask('other-ferret', GITHUB)).status).equal('stopped');
    should((await w.service.ask('f', 'missing')).status).equal('stopped');
    should(await w.service.ask('f', 'GitHub work')).eql({
      status: 'changed',
      account: { id: GITHUB, label: 'GitHub work' },
      host: 'github.com',
    });
    const next = await w.service.ask('f', GITHUB);
    should(next.status === 'stopped' && next.why).match(/10 times/u);
  });

  it('returns a pending attempt outcome after live sign-in eligibility ends, then gates a new attempt', async () => {
    for (const gate of ['sign-in', 'never', 'password', 'key'] as const) {
      const options = {
        list: listing(),
        switchOf: 'ask-first' as 'ask-first' | 'never',
        verify: async () => ({
          status: 'stopped' as const,
          step: 'password' as const,
          why: 'verification failed',
          typed: true,
        }),
      };
      const w = world(options);
      await w.service.ask('f', GITHUB);
      await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
      await settle(() => w.told.length > 0);
      if (gate === 'sign-in') options.list = { ...listing(), signIns: [] };
      if (gate === 'never') options.switchOf = 'never';
      if (gate === 'password') options.list = listing([account({ fields: { password: false } })]);
      if (gate === 'key') options.list = listing([account({ key: undefined })]);
      const ended = await w.service.ask('f', GITHUB);
      should(ended.status === 'stopped' && ended.why).match(/verification failed/u);
      const next = await w.service.ask('f', GITHUB);
      should(next.status === 'stopped' && next.why).not.match(/verification failed/u);
      should(w.raised).have.length(1);
    }
  });

  it('should change nothing on a no, and tell the ferret once', async () => {
    const w = world();
    await w.service.ask('ferret-1', 'GitHub work');
    const id = w.service.cards()[0]?.id as never;
    should(await w.service.answer(id, 'no')).eql({ kind: 'answered', choice: 'no' });
    should(w.calls.change).eql([]);
    should(w.pending).eql([]);
    should(w.told.join(' ')).match(/chose not to change/u);
    should(w.audited).eql([{ account: GITHUB, host: 'github.com', outcome: 'declined' }]);
    should(await w.service.answer(id, 'yes')).eql({ kind: 'no-request' });
    const next = await w.service.ask('ferret-1', 'GitHub work');
    should(next.status).equal('stopped');
  });

  it('should run the change on a yes: find the page, type, verify, and only then make the new one current', async () => {
    const w = world();
    await w.service.ask('ferret-1', 'GitHub work');
    const id = w.service.cards()[0]?.id as never;
    should(await w.service.answer(id, 'yes')).eql({ kind: 'answered', choice: 'yes' });
    await settle(() => w.told.length > 0);
    should(w.calls.change).eql([{ url: 'https://github.com/.well-known/change-password' }]);
    should(w.calls.verify).eql([{ url: 'https://github.com/' }]);
    should(w.pending).have.length(1);
    should(w.state.promoted).equal(1);
    should(w.state.current).equal(w.pending[0]?.value);
    should(w.state.current).not.equal(OLD);
    should(w.told.join(' ')).match(/was changed/u);
    should(w.audited).eql([{ account: GITHUB, host: 'github.com', outcome: 'changed' }]);
    should(w.service.running()).eql([]);
    should(w.service.cards()).eql([]);
    // The ferret reads how it ended ONCE.
    const ended = await w.service.ask('ferret-1', 'GitHub work');
    should(ended).eql({ status: 'changed', account: { id: GITHUB, label: 'GitHub work' }, host: 'github.com' });
    should((await w.service.ask('ferret-1', 'GitHub work')).status).equal('waiting');
  });

  it("should make the new password to the SITE'S OWN rules, inside the daemon", async () => {
    const w = world();
    await w.service.ask('f', 'GitHub work');
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    const value = w.pending[0]?.value as string;
    should(
      meetsRules(value, parsePasswordRules('minlength: 12; maxlength: 20; allowed: lower, upper, digit')),
    ).be.true();
    should(value.length).be.within(12, 20);
  });

  it('should keep the old password current and the new one pending when the verifying sign-in fails', async () => {
    const w = world({
      verify: async () => ({
        status: 'stopped',
        step: 'password',
        why: 'the sign-in with the new password did not complete',
        typed: true,
        picture: 'UElDVFVSRQ==',
      }),
    });
    await w.service.ask('ferret-1', 'GitHub work');
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    should(w.state.current).equal(OLD);
    should(w.state.promoted).equal(0);
    should(w.state.pending).equal(w.pending[0]?.value);
    should(w.told.join(' ')).match(/kept as pending/u);
    should(w.told.join(' ')).match(/check the site/u);
    should(w.stops).have.length(1);
    should(w.stops[0]?.host).equal('github.com');
    should(w.stops[0]?.picture).equal('UElDVFVSRQ==');
    should(w.audited).eql([{ account: GITHUB, host: 'github.com', outcome: 'stopped' }]);
    const ended = await w.service.ask('ferret-1', 'GitHub work');
    should(ended.status).equal('stopped');
  });

  it('should leave nothing pending and the old current when the change window stops before typing', async () => {
    const w = world({
      change: async () => ({
        status: 'stopped',
        step: 'host',
        why: 'the page moved to another site, so nothing was typed',
        typed: false,
        picture: 'UElD',
      }),
    });
    await w.service.ask('f', 'GitHub work');
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    should(w.pending).eql([]);
    should(w.calls.verify).eql([]);
    should(w.state.current).equal(OLD);
    should(w.told.join(' ')).match(/moved to another site/u);
    should(w.told.join(' ')).match(/nothing was changed/u);
  });

  it('should say the site may hold the new password when it stopped after typing', async () => {
    const w = world({
      change: async values => {
        await values.next(undefined);
        return {
          status: 'stopped',
          step: 'password',
          why: 'the page could not be written to cleanly: part of it may have been typed',
          typed: true,
        };
      },
    });
    await w.service.ask('f', 'GitHub work');
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    should(w.state.pending).not.be.undefined();
    should(w.told.join(' ')).match(/may already hold the new password/u);
    should(w.state.current).equal(OLD);
  });

  it("should make nothing when the site's rules could not be read", async () => {
    const w = world({
      change: async values => {
        const next = await values.next({ unreadable: true });
        return next === undefined
          ? {
              status: 'stopped',
              step: 'password',
              why: "the site's password rules could not be read in full, so no password was made",
              typed: false,
            }
          : { status: 'submitted' };
      },
    });
    await w.service.ask('f', 'GitHub work');
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    should(w.pending).eql([]);
    should(w.calls.verify).eql([]);
  });

  it('should say what to record when the well-known page is no change form and none is recorded', async () => {
    const w = world({
      change: async () => ({ status: 'stopped', step: 'unknown', why: 'no form', typed: false, noForm: true }),
    });
    await w.service.ask('f', 'GitHub work');
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    should(w.calls.change).eql([{ url: 'https://github.com/.well-known/change-password' }]);
    should(w.told.join(' ')).match(/no change page is recorded/u);
    should(w.calls.verify).eql([]);
  });

  it('should hand the recorded page to the machine as the one behind the well-known address, and refuse one on another host', async () => {
    const recorded = world({ list: listing([account({ changeUrl: 'https://github.com/settings/security' })]) });
    await recorded.service.ask('f', 'GitHub work');
    await recorded.service.answer(recorded.service.cards()[0]?.id as never, 'yes');
    await settle(() => recorded.told.length > 0);
    should(recorded.calls.change).eql([
      { url: 'https://github.com/.well-known/change-password', fallback: 'https://github.com/settings/security' },
    ]);
    const other = world({ list: listing([account({ changeUrl: 'https://evil.example.com/x' })]) });
    await other.service.ask('f', 'GitHub work');
    await other.service.answer(other.service.cards()[0]?.id as never, 'yes');
    await settle(() => other.told.length > 0);
    should(other.calls.change).eql([{ url: 'https://github.com/.well-known/change-password' }]);
  });

  it('should refuse a second change of an account that is already running', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>(resolve => (release = resolve));
    const w = world({
      change: async () => {
        await hold;
        return { status: 'submitted' };
      },
    });
    await w.service.ask('f', 'GitHub work');
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.calls.change.length > 0);
    should(w.service.running()).eql([GITHUB]);
    const busy = await w.service.ask('f', 'GitHub work');
    should(busy.status === 'stopped' && busy.why).match(/already running/u);
    release();
    await settle(() => w.told.length > 0);
    should(w.service.running()).eql([]);
  });
});

describe('the owner asks themselves', () => {
  it('should start at once with no card, and keep what it made for the owner to read on the account', async () => {
    const w = world();
    const started = await w.service.start('ferret-1', 'GitHub work');
    should(started).eql({ status: 'started', account: { id: GITHUB, label: 'GitHub work' }, host: 'github.com' });
    should(w.raised).eql([]);
    await settle(() => w.audited.length > 0);
    should(w.state.promoted).equal(1);
    should(w.audited).eql([{ account: GITHUB, host: 'github.com', outcome: 'changed' }]);
  });

  it('should refuse the same things a ferret is refused', async () => {
    should((await world({ switchOf: 'never' }).service.start('f', 'GitHub work')).status).equal('stopped');
    should((await world().service.start('f', 'Nope')).status).equal('stopped');
  });
});

describe('housekeeping', () => {
  it("should close a ferret's open request when it ends, and tell nobody", async () => {
    const w = world();
    await w.service.ask('ferret-1', 'GitHub work');
    await w.service.ferretEnded('ferret-1');
    should(w.service.cards()).eql([]);
    should(w.closed).eql([{ id: 'A1', reason: 'source-gone' }]);
    should(w.told).eql([]);
  });

  it('should close a request the owner left too long and tell the ferret', async () => {
    const now = { ms: 1_000 };
    const w = world({ now });
    await w.service.ask('ferret-1', 'GitHub work');
    now.ms += 31 * 60_000;
    await w.service.sweep();
    should(w.service.cards()).eql([]);
    should(w.closed.map(each => each.reason)).eql(['expired']);
    should(w.told.join(' ')).match(/did not answer/u);
  });

  it('should close the requests a restart left open', async () => {
    const w = world();
    await w.service.closeOrphans();
    should(w.closed).eql([{ id: 'A99', reason: 'source-gone' }]);
  });
});

describe('nothing secret leaves', () => {
  it('should hold neither the old nor the new password in any word, audit line, card, stop or tool answer', async () => {
    const w = world({
      verify: async () => ({ status: 'stopped', step: 'password', why: 'not proven', typed: true, picture: 'UElD' }),
    });
    const tool = changePasswordToolHandler(w.service, async text => text, ALLOWED);
    const call = { credential: { tokenClass: 'ferret', ferret: 'ferret-1' } } as never;
    const waiting = await tool(call, { account: 'GitHub work' });
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    const ended = await tool(call, { account: 'GitHub work' });
    const value = w.pending[0]?.value as string;
    const all = everything(w, [waiting, ended]);
    should(all).not.containEql(OLD);
    should(all).not.containEql(value);
    should(all).not.containEql('octo');
  });
});

const ALLOWED = async (): Promise<OwnerReachView> => ({ allowed: true });

describe('the tool, for a ferret that works by itself', () => {
  const FERRET = { credential: { tokenClass: 'ferret', ferret: 'ferret-1' } } as never;
  const byItself: OwnerReachView = {
    allowed: false,
    sentence:
      'You work by yourself, so you do not ask the owner. Tell your lead, with the whole question: fy send lead-1 "…"',
    lead: 'lead-1',
    interactiveAbove: true,
  };

  it("should refuse with the lead's command and the words to say, and raise nothing", async () => {
    const w = world();
    const answer = await changePasswordToolHandler(
      w.service,
      async text => text,
      async () => byItself,
    )(FERRET, { account: 'GitHub work', site: 'github.com' });
    should(answer.isError).be.true();
    should(answer.text).containEql('fy send lead-1');
    should(answer.text).containEql('GitHub work');
    should(answer.text).containEql('github.com');
    should(w.raised).eql([]);
    should(w.service.cards()).eql([]);
  });

  it("should pass the ask on as Ferretry's own item with no lead above, tell the ferret so, and pass nothing on when a lead is above", async () => {
    const passed: { ferret: string; question: string }[] = [];
    const pass = async (ferret: string, question: string) => void passed.push({ ferret, question });
    const w = world();
    const alone = async (): Promise<OwnerReachView> => ({
      allowed: false,
      sentence: 'You work by yourself, and no ferret above you can pass it on.',
      interactiveAbove: false,
    });
    const answer = await changePasswordToolHandler(
      w.service,
      async text => text,
      alone,
      pass,
    )(FERRET, {
      account: 'GitHub work',
    });
    should(answer.isError).be.true();
    should(answer.text).equal('You work by yourself, and no ferret above you can pass it on.');
    should(passed).have.length(1);
    should(passed[0]?.question).containEql('GitHub work');
    should(w.raised).eql([]);
    const lead = async (): Promise<OwnerReachView> => ({
      allowed: false,
      sentence: 'Tell your lead: fy send lead-1 "…"',
      lead: 'lead-1',
      interactiveAbove: true,
    });
    await changePasswordToolHandler(w.service, async text => text, lead, pass)(FERRET, { account: 'GitHub work' });
    should(passed).have.length(1);
  });

  it('should refuse with no lead above, and when the rule cannot be read or throws', async () => {
    const alone: OwnerReachView = {
      allowed: false,
      sentence: 'You work by yourself, and no ferret above you can pass it on.',
      interactiveAbove: false,
    };
    for (const reach of [
      async () => alone,
      async () => undefined,
      async (): Promise<OwnerReachView> => {
        throw new Error('down');
      },
    ]) {
      const w = world();
      const answer = await changePasswordToolHandler(
        w.service,
        async text => text,
        reach,
      )(FERRET, { account: 'GitHub work' });
      should(answer.isError).be.true();
      should(w.raised).eql([]);
    }
  });
});

describe('the tool', () => {
  const FERRET = { credential: { tokenClass: 'ferret', ferret: 'ferret-1' } } as never;
  const PERSON = { credential: { tokenClass: 'admin' } } as never;

  it('should only raise the request, and say so in words and data', async () => {
    const w = world();
    const answer = await changePasswordToolHandler(
      w.service,
      async text => text,
      ALLOWED,
    )(FERRET, { account: 'GitHub work' });
    should(answer.isError).be.false();
    should(answer.text).match(/Waiting on the owner/u);
    should(answer.data).eql({ status: 'waiting', request: 'A1' });
    should(w.calls.change).eql([]);
    should(w.state).eql({ current: OLD, promoted: 0, typed: [] });
  });

  it('should refuse a person and a call that names a password', async () => {
    const w = world();
    const tool = changePasswordToolHandler(w.service, async text => text, ALLOWED);
    should((await tool(PERSON, { account: 'GitHub work' })).isError).be.true();
    should((await tool(FERRET, { account: 'GitHub work', password: 'hunter2-hunter2' })).isError).be.true();
    should((await tool(FERRET, {})).isError).be.true();
    should(w.raised).eql([]);
  });

  it('should send its words through the redactor and mark a stop as an error', async () => {
    const w = world({ switchOf: 'never' });
    const answer = await changePasswordToolHandler(
      w.service,
      async text => text.replace('Never', '[masked]'),
      ALLOWED,
    )(FERRET, {
      account: 'GitHub work',
    });
    should(answer.isError).be.true();
    should(answer.text).containEql('[masked]');
  });
});

describe('what the service does when something under it breaks', () => {
  it("should stop a ferret's ask, saying so, when the account list cannot be read", async () => {
    const w = world({ listThrows: true });
    const answer = await w.service.ask('ferret-1', 'GitHub work');
    should(answer.status).equal('stopped');
    should(w.service.cards()).have.length(0);
  });

  it("should stop the owner's own ask the same way", async () => {
    const w = world({ listThrows: true });
    should((await w.service.start('ferret-1', 'GitHub work')).status).equal('stopped');
  });

  it('should stop with its words when no browser can change a password, typing nothing', async () => {
    const w = world({ noBrowsers: true });
    await w.service.start('ferret-1', 'GitHub work');
    await settle(() => w.audited.length > 0);
    should(w.state.promoted).equal(0);
    should(w.state.typed).eql([]);
  });

  it('should type no new password when it cannot be sealed, and promote nothing', async () => {
    const w = world({ beginThrows: true });
    await w.service.start('ferret-1', 'GitHub work');
    await settle(() => w.audited.length > 0);
    should(w.state.promoted).equal(0);
    should(w.pending).eql([]);
    should(w.state.typed).eql([`${OLD}|`]);
  });
});

describe('the words a ferret reads', () => {
  it('should say each outcome, none of them holding a value', () => {
    const account = { id: GITHUB, label: 'GitHub work' };
    should(changePasswordWords({ status: 'started', account, host: 'github.com' })).match(
      /Started for GitHub work on github.com/u,
    );
    should(changePasswordWords({ status: 'changed', account, host: 'github.com' })).match(
      /fresh sign-in with it worked/u,
    );
    should(changePasswordWords({ status: 'stopped', why: 'No.' })).equal('Stopped: No.');
    should(changePasswordWords({ status: 'waiting', request: 'A7' as never })).match(/request A7/u);
  });
});

describe('approval use is live', () => {
  it('returns the finished stopped outcome once before refusing another pending attempt', async () => {
    const w = world({
      verify: async () => ({ status: 'stopped', step: 'password', why: 'ambiguous-session', typed: true }),
    });
    await w.service.ask('f', 'GitHub work');
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    const pending = w.state.pending;
    const other = await w.service.ask('another-ferret', GITHUB);
    should(other.status === 'stopped' && other.why).match(/Resolve the pending/u);
    const ended = await w.service.ask('f', GITHUB);
    should(ended.status === 'stopped' && ended.why).match(/ambiguous-session/u);
    const again = await w.service.ask('f', 'GitHub work');
    should(again.status === 'stopped' && again.why).match(/Resolve the pending/u);
    should(w.state.pending).equal(pending);
    should(w.calls.change).have.length(1);
    should(w.raised).have.length(1);
  });

  it('rechecks Never when an open approval is answered', async () => {
    const options = { switchOf: 'ask-first' as 'ask-first' | 'never' };
    const w = world(options);
    await w.service.ask('f', 'GitHub work');
    options.switchOf = 'never';
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    should(w.calls.change).eql([]);
    should(w.pending).eql([]);
  });
  it('rechecks the eligible host when an open approval is answered', async () => {
    const list = listing();
    const w = world({ list });
    await w.service.ask('f', 'GitHub work');
    (list.signIns as unknown[]).splice(0);
    await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
    await settle(() => w.told.length > 0);
    should(w.calls.change).eql([]);
  });
  it('refuses another attempt while a potentially working password is pending', async () => {
    const w = world({ verify: async () => ({ status: 'stopped', step: 'password', why: 'ambiguous', typed: true }) });
    await w.service.start('f', 'GitHub work');
    await settle(() => w.audited.length > 0);
    const first = w.state.pending;
    should((await w.service.start('f', 'GitHub work')).status).equal('stopped');
    should(w.pending).have.length(1);
    should(w.state.pending).equal(first);
  });
  it('rechecks Never before releasing the current or newly made password', async () => {
    const released: unknown[] = [];
    const options: NonNullable<Parameters<typeof world>[0]> = {
      switchOf: 'ask-first',
      change: async values => {
        options.switchOf = 'never';
        released.push(await values.current(), await values.next(undefined));
        return { status: 'stopped', step: 'password', why: 'revoked', typed: false };
      },
    };
    const w = world(options);
    await w.service.start('f', 'GitHub work');
    await settle(() => w.audited.length > 0);
    should(w.pending).eql([]);
    should(released).eql([undefined, undefined]);
  });
});

it('does not reuse approval after the same handle is replaced by another account identity', async () => {
  const original = account();
  const w = world({ list: listing([original]) });
  await w.service.ask('f', 'GitHub work');
  original.key = 'another-immutable-key';
  await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
  await settle(() => w.told.length > 0);
  should(w.calls.change).eql([]);
});

it('refuses stale approval if the saved account username changes before use', async () => {
  const original = account();
  const w = world({ list: listing([original]) });
  await w.service.ask('f', 'GitHub work');
  original.username = 'other-person';
  await w.service.answer(w.service.cards()[0]?.id as never, 'yes');
  await settle(() => w.told.length > 0);
  should(w.calls.change).eql([]);
});

it('rechecks approval after opening the profile, before starting any change window', async () => {
  const options: NonNullable<Parameters<typeof world>[0]> = {
    switchOf: 'ask-first',
    profileOf: async () => {
      options.switchOf = 'never';
      return 'work';
    },
  };
  const w = world(options);
  await w.service.start('f', 'GitHub work');
  await settle(() => w.audited.length > 0);
  should(w.calls.change).eql([]);
});

it('refuses an old card when another attempt left an unresolved pending password', async () => {
  const w = world({ verify: async () => ({ status: 'stopped', step: 'password', why: 'ambiguous', typed: true }) });
  await w.service.ask('f', 'GitHub work');
  const id = w.service.cards()[0]?.id as never;
  await w.service.start('owner-session', 'GitHub work');
  await settle(() => w.audited.length > 0);
  await w.service.answer(id, 'yes');
  await settle(() => w.told.length > 0);
  should(w.calls.change).have.length(1);
  should(w.pending).have.length(1);
});

it('consumes an approval once and refuses it while another change holds the account turn', async () => {
  let release: () => void = () => undefined;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const w = world({
    change: async () => {
      await held;
      return { status: 'stopped', step: 'password', why: 'stopped', typed: false };
    },
  });
  await w.service.ask('f', 'GitHub work');
  const id = w.service.cards()[0]?.id as never;
  await w.service.start('owner-session', 'GitHub work');
  await settle(() => w.calls.change.length > 0);
  await w.service.answer(id, 'yes');
  should(w.told.join(' ')).match(/already running/u);
  should(await w.service.answer(id, 'yes')).eql({ kind: 'no-request' });
  should(w.calls.change).have.length(1);
  release();
  await settle(() => w.audited.length > 0);
});

it('keeps the old and pending passwords when the exact verified seal cannot become current', async () => {
  const w = world({ promote: false });
  await w.service.start('f', 'GitHub work');
  await settle(() => w.audited.length > 0);
  should(w.state.current).equal(OLD);
  should(w.state.pending).equal(w.pending[0]?.value);
  should(w.state.promoted).equal(0);
  const ended = await w.service.ask('f', 'GitHub work');
  should(ended.status).equal('stopped');
});

it('keeps a potentially working pending password after an unexpected verification failure', async () => {
  const w = world({
    verify: async () => {
      throw new Error('browser disconnected after submission');
    },
  });
  await w.service.start('f', 'GitHub work');
  await settle(() => w.audited.length > 0);
  should(w.state.current).equal(OLD);
  should(w.state.pending).equal(w.pending[0]?.value);
  should(w.state.promoted).equal(0);
  should(w.audited).eql([{ account: GITHUB, host: 'github.com', outcome: 'stopped' }]);
});

describe('the words of the password change ask', () => {
  it('should be understandable for the longest account name and site, whoever the ferret is', async () => {
    const label = Array.from({ length: 30 }, (_, index) => `account${String(index)}`).join(' ');
    const host = `${'a'.repeat(60)}.${'b'.repeat(60)}.example.com`;
    const w = world({ list: listing([account({ label })], [host]) });
    const service: PasswordChanges = w.service;
    await service.ask('ferret-1', label);
    const words = w.raised[0] as { ferretDoes: string; why: string; context: string; howToResolve: string };
    should(words).not.equal(undefined);
    for (const callsign of [undefined, 'a'.repeat(22)])
      checkNoticeWords({
        title: `${ferretInTitle(callsign)} ${words.ferretDoes}`,
        why: words.why,
        context: words.context,
        howToResolve: words.howToResolve,
      });
  });
});
