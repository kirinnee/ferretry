import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AccountList,
  AccountListSchema,
  type ForgottenEdge,
  SIGNED_IN_NOTICE_MAX_AGE_MS,
  SignedInNoticeSchema,
  type Place,
} from '../../../contract/routes/index.ts';
import { IdentityObserver, signedInEdges } from '../../../daemon/lib/identity-observer.ts';

/**
 * A SAVED ACCOUNT OF A RUN THAT WORKED (the Vault's `signed-in` report): the page is signed in at the host the run proved, so
 * the account's sign-ins that cover that host get the edge in the page's own profile, with nothing waiting for a page to move.
 * Accounts and hosts are synthetic; nothing here holds a value.
 */

const AT = '2026-12-27T10:00:00.000Z';
const START = Date.parse(AT);
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const account = (id: string, signIns: string[]) => ({
  kind: 'login',
  id,
  label: id,
  fields: { password: true },
  factors: [],
  signIns,
  createdAt: AT,
  updatedAt: AT,
});
const signIn = (n: number, accountId: string, place: Place) => ({
  id: SI(n),
  account: accountId,
  place,
  method: { kind: 'password' },
  createdAt: AT,
  updatedAt: AT,
});
const WORLD: AccountList = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [account('SAM', [SI(1), SI(2)]), account('OTHER', [SI(3)])],
  signIns: [
    signIn(1, 'SAM', site('accounts.example.test')),
    signIn(2, 'SAM', site('shop.example.test')),
    signIn(3, 'OTHER', site('accounts.example.test')),
  ],
});
const report = (over: Record<string, unknown> = {}) => ({
  kind: 'signed-in' as const,
  account: 'SAM',
  page: 'work-pg-1',
  lifetime: 'lifetime-1',
  host: 'accounts.example.test',
  at: AT,
  ...over,
});

describe('which sign-ins a signed-in report proves', () => {
  it('should read the report as the Vault says it, and refuse any other shape', () => {
    should(SignedInNoticeSchema.safeParse(report()).success).equal(true);
    should(SignedInNoticeSchema.safeParse({ ...report(), extra: 1 }).success).equal(false);
    should(SignedInNoticeSchema.safeParse(report({ kind: 'filled' })).success).equal(false);
    should(SignedInNoticeSchema.safeParse(report({ page: 'a page name' })).success).equal(false);
  });

  it('should give the edge to the account’s sign-ins at the host, in the identity of the page, and to nobody else', () => {
    should(signedInEdges(SignedInNoticeSchema.parse(report()), WORLD)).eql([
      { signIn: SI(1), identity: 'work', how: 'filled' },
    ]);
    should(signedInEdges(SignedInNoticeSchema.parse(report({ host: 'shop.example.test' })), WORLD)).eql([
      { signIn: SI(2), identity: 'work', how: 'filled' },
    ]);
    should(signedInEdges(SignedInNoticeSchema.parse(report({ host: 'unknown.example.test' })), WORLD)).eql([]);
  });

  it('should give the edge in the page’s own profile: a page of another profile gives none to this one', () => {
    const other = signedInEdges(SignedInNoticeSchema.parse(report({ page: 'agent-pg-3' })), WORLD);

    should(other).eql([{ signIn: SI(1), identity: 'agent', how: 'filled' }]);
    should(other.some(edge => edge.identity === 'work')).equal(false);
  });
});

describe('the observer takes a signed-in report', () => {
  const build = (held: readonly ForgottenEdge[] = []) => {
    const recorded: unknown[] = [];
    const asked: { held: readonly ForgottenEdge[]; hosts: string[][] }[] = [];
    const clock = { ms: START };
    const observer = new IdentityObserver({
      links: {
        record: async edges => {
          recorded.push(...edges);
          return held;
        },
      },
      relink: {
        ask: async (forgotten, hostsOf) => {
          asked.push({ held: forgotten, hosts: forgotten.map(each => [...hostsOf(each.signIn)]) });
        },
      },
      accounts: { list: async () => WORLD },
      nowMs: () => clock.ms,
    });
    return { observer, recorded, asked, clock };
  };

  it('should record the edge at once, with no page that moves on, and mark the page signed in at the host', async () => {
    const { observer, recorded } = build();
    await observer.noticed(report());

    should(recorded).eql([{ signIn: SI(1), identity: 'work', how: 'filled' }]);
    should(
      observer.signedIn({ page: 'work-pg-1', identity: 'work', host: 'accounts.example.test', since: START }),
    ).equal(true);
    should(observer.signedIn({ page: 'work-pg-1', identity: 'work', host: 'shop.example.test', since: START })).equal(
      false,
    );
  });

  it('should take two hosts as two reports, one edge for each', async () => {
    const { observer, recorded } = build();
    await observer.noticed(report());
    await observer.noticed(report({ host: 'shop.example.test' }));

    should(recorded).eql([
      { signIn: SI(1), identity: 'work', how: 'filled' },
      { signIn: SI(2), identity: 'work', how: 'filled' },
    ]);
    should(observer.signedIn({ page: 'work-pg-1', identity: 'work', host: 'shop.example.test', since: START })).equal(
      true,
    );
  });

  it('should ask the owner about a pair it had forgotten, naming the host', async () => {
    const held = [{ signIn: SI(1), identity: 'work', forgottenAt: AT }] as unknown as readonly ForgottenEdge[];
    const { observer, asked } = build(held);
    await observer.noticed(report());

    should(asked.length).equal(1);
    should(asked[0]?.hosts).eql([['accounts.example.test']]);
  });

  it('should take a report up to the longest the Save question may stand, and no older and none from the future', async () => {
    const { observer, recorded, clock } = build();
    clock.ms = START + SIGNED_IN_NOTICE_MAX_AGE_MS;
    await observer.noticed(report());
    should(recorded.length).equal(1);

    clock.ms = START + SIGNED_IN_NOTICE_MAX_AGE_MS + 1;
    await observer.noticed(report({ host: 'shop.example.test' }));
    should(recorded.length).equal(1);

    clock.ms = START - 1;
    await observer.noticed(report({ host: 'shop.example.test' }));
    should(recorded.length).equal(1);
  });

  it('should record nothing for an account with no sign-in at the host', async () => {
    const { observer, recorded } = build();
    await observer.noticed(report({ account: 'OTHER', host: 'shop.example.test' }));

    should(recorded).eql([]);
  });
});
