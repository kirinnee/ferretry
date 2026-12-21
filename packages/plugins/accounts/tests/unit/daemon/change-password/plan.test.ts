import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserPasswordLimits } from '@ferretry/plugin-browsers/contract';
import type { SignInSummary } from '../../../../contract/routes/index.ts';
import { generatePassword, meetsRules, parsePasswordRules } from '../../../../daemon/lib/generator.ts';
import {
  boundTo,
  hostOf,
  isSiteHost,
  locate,
  requestOf,
  stoppedWords,
} from '../../../../daemon/lib/change-password/plan.ts';

/** W4-1b, the pure rules: which site, which page, what the site's own box allows, what a stop says. */
const signIn = (
  domains: string[],
  method: 'password' | 'google' = 'password',
): Pick<SignInSummary, 'place' | 'method'> => ({
  place: { kind: 'site', domains, match: domains },
  method: { kind: method } as SignInSummary['method'],
});

describe('which site', () => {
  it('should be the one site of an account that signs in at one, and refuse a terminal and a provider sign-in', () => {
    should(hostOf([signIn(['github.com'])])).eql({ ok: true, host: 'github.com' });
    should(
      hostOf([{ place: { kind: 'terminal', tool: 'sudo', host: 'box' }, method: { kind: 'password' } as never }]).ok,
    ).be.false();
    should(hostOf([signIn(['github.com'], 'google')]).ok).be.false();
  });

  it("should need the host named when there are several, and take only one of the account's own", () => {
    const several = [signIn(['a.example.com']), signIn(['b.example.com'])];
    const refused = hostOf(several);
    should(refused.ok).be.false();
    should(hostOf(several, 'B.example.com')).eql({ ok: true, host: 'b.example.com' });
    should(hostOf(several, 'evil.example.net').ok).be.false();
  });

  it('should take a host only when it is a dotted name, never an address or a local name', () => {
    for (const bad of ['localhost', '127.0.0.1', '10.0.0.1', 'intranet', 'a b.com', ''])
      should(isSiteHost(bad)).be.false();
    should(isSiteHost('accounts.example.co.uk')).be.true();
  });
});

describe('a page bound to its host', () => {
  it('should be https on exactly that host with no credentials', () => {
    should(boundTo('https://github.com/settings/security', 'github.com')).equal('https://github.com/settings/security');
    for (const bad of [
      'http://github.com/x',
      'https://evil.com/x',
      'https://github.com.evil.com/x',
      'https://sub.github.com/x',
      'https://github.com:8443/x',
      'https://u:p@github.com/x',
      'nonsense',
    ])
      should(boundTo(bad, 'github.com')).be.undefined();
    should(boundTo(undefined, 'github.com')).be.undefined();
  });
});

describe('where the change page is', () => {
  it('should be the well-known address when the site has it, ahead of the recorded one', async () => {
    const found = await locate(
      'github.com',
      'https://github.com/recorded',
      async () => 'https://github.com/settings/password',
    );
    should(found).eql({ ok: true, url: 'https://github.com/settings/password', via: 'well-known' });
  });

  it('should fall back to the recorded address when the site has none', async () => {
    should(await locate('github.com', 'https://github.com/recorded', async () => undefined)).eql({
      ok: true,
      url: 'https://github.com/recorded',
      via: 'recorded',
    });
  });

  it('should stop and say what to record when neither is there, or when either leaves the host', async () => {
    const none = await locate('github.com', undefined, async () => undefined);
    should(none.ok).be.false();
    should(none.ok ? '' : none.why).match(/change-url/u);
    should((await locate('github.com', 'https://evil.com/x', async () => 'https://elsewhere.com/y')).ok).be.false();
    should((await locate('github.com', undefined, async () => Promise.reject(new Error('down')))).ok).be.false();
  });
});

describe('what the site allows', () => {
  it('should refuse rules that could not be read, never fall back to defaults', () => {
    should(requestOf({ unreadable: true })).be.undefined();
  });

  it('should carry the length bounds and the allowed classes into a request the generator meets', () => {
    const limits: BrowserPasswordLimits = { minLength: 10, maxLength: 12, classes: ['lower', 'digit'] };
    const request = requestOf(limits);
    should(request).eql({ style: 'random', maxlength: 12, rules: 'minlength: 10; allowed: lower, digit' });
    const made = generatePassword(request as NonNullable<typeof request>, { below: bound => (bound > 1 ? 1 : 0) });
    should(meetsRules(made.value, parsePasswordRules('minlength: 10; maxlength: 12; allowed: lower, digit'))).be.true();
    should(made.value.length).be.within(10, 12);
  });

  it('should ask nothing special of a site that states nothing', () => {
    should(requestOf(undefined)).eql({ style: 'random' });
  });
});

describe('what a stop says', () => {
  it('should say what is kept, so nobody guesses the state', () => {
    should(stoppedWords('It stopped.', { pending: false, typed: false })).match(/nothing was changed/u);
    should(stoppedWords('It stopped.', { pending: true, typed: false })).match(/kept as pending/u);
    should(stoppedWords('It stopped.', { pending: true, typed: true })).match(/check the site/u);
    should(stoppedWords('x'.repeat(900), { pending: true, typed: true }).length).be.lessThanOrEqual(600);
  });
});
