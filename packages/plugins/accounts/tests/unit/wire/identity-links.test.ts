import { describe, expect, it } from 'bun:test';
import { BROWSER_IDENTITY_KEY_PATTERN, BrowserIdentityKeySchema } from '@ferretry/plugin-browsers/contract';
import {
  IDENTITY_KEY_PATTERN,
  IdentityAnswerSchema,
  IdentityKeySchema,
  IdentityLinksDocumentSchema,
  PageNoticeSchema,
  SavedFillNoticeSchema,
  noticePageIdentity,
} from '../../../contract/routes/index.ts';

/** Browsers owns an identity's key; Accounts' contract may not import it, so one test holds the two spellings together. */
describe('an identity key in the graph', () => {
  it('should be spelled exactly as Browsers spells it, so no key Browsers refuses can enter the graph', () => {
    expect(IDENTITY_KEY_PATTERN.source).toBe(BROWSER_IDENTITY_KEY_PATTERN.source);
    expect(IDENTITY_KEY_PATTERN.flags).toBe(BROWSER_IDENTITY_KEY_PATTERN.flags);
    for (const key of [
      'agent',
      'work',
      'a',
      'team-2',
      'x'.repeat(32),
      '',
      '../agent',
      'Work',
      'a/b',
      '2fa',
      'x'.repeat(33),
    ])
      expect(IdentityKeySchema.safeParse(key).success).toBe(BrowserIdentityKeySchema.safeParse(key).success);
  });
});

describe('an identity answer on the wire', () => {
  const keys = (count: number): string[] => Array.from({ length: count }, (_, index) => `id-${String(index)}`);
  const edges = (count: number) =>
    keys(count).map(identity => ({
      signIn: 'si_0000000000000001',
      identity,
      seenAt: '2026-11-27T09:00:00.000Z',
      how: 'filled',
    }));

  it('should carry as many ambiguous identities as the graph can hold edges for, past 16', () => {
    // 17 identities hold one sign-in: the document parses, so the answer the graph returns must parse too.
    expect(IdentityLinksDocumentSchema.safeParse({ format: 1, links: edges(17) }).success).toBe(true);
    expect(IdentityAnswerSchema.safeParse({ ambiguous: keys(17) }).success).toBe(true);
    expect(IdentityAnswerSchema.safeParse({ ambiguous: keys(1_024) }).success).toBe(true);
    expect(IdentityAnswerSchema.safeParse({ ambiguous: keys(1_025) }).success).toBe(false);
  });

  it('should carry one identity under two or more accounts, and refuse one account alone', () => {
    expect(IdentityAnswerSchema.safeParse({ identity: 'work', ambiguousAccounts: ['A', 'B'] }).success).toBe(true);
    expect(IdentityAnswerSchema.safeParse({ identity: 'work', ambiguousAccounts: ['A'] }).success).toBe(false);
  });
});

describe('a page notice on the wire', () => {
  const notice = {
    page: 'work-pg-1',
    lifetime: 'lifetime-1',
    identity: 'work',
    host: 'site.localhost:7481',
    trail: ['site.localhost:7481', 'idp.localhost:7480', 'site.localhost:7481'],
    moved: true,
    at: '2026-11-27T09:00:00.000Z',
  };

  it('should hold a key, hosts, whether the address moved and a time, and nothing else', () => {
    expect(PageNoticeSchema.safeParse(notice).success).toBe(true);
    expect(PageNoticeSchema.safeParse({ ...notice, lifetime: undefined }).success).toBe(false);
    for (const extra of ['path', 'query', 'url', 'title', 'cookie', 'value', 'code'])
      expect(PageNoticeSchema.safeParse({ ...notice, [extra]: 'x' }).success).toBe(false);
  });

  it('should refuse an address, a path or a query where a host goes, and a key Browsers would refuse', () => {
    for (const host of ['https://site.test/', 'site.test/login', 'site.test?code=1', 'Site.Test', ''])
      expect(PageNoticeSchema.safeParse({ ...notice, host, trail: [host] }).success).toBe(false);
    expect(PageNoticeSchema.safeParse({ ...notice, identity: '../x' }).success).toBe(false);
    expect(PageNoticeSchema.safeParse({ ...notice, trail: [] }).success).toBe(false);
    expect(PageNoticeSchema.safeParse({ ...notice, trail: Array(9).fill('a.test') }).success).toBe(false);
    expect(PageNoticeSchema.safeParse({ ...notice, page: 'home-pg-1' }).success).toBe(false);
    expect(PageNoticeSchema.safeParse({ ...notice, page: 'app' }).success).toBe(false);
    expect(PageNoticeSchema.safeParse({ ...notice, trail: ['other.test'] }).success).toBe(false);
  });

  it('should require exact page provenance in a strict successful-delivery notice, with no secret fields', () => {
    const delivery = {
      kind: 'filled',
      account: 'ALICE',
      page: 'work-pg-1',
      lifetime: 'lifetime-1',
      host: 'idp.test',
      at: notice.at,
    };
    expect(SavedFillNoticeSchema.safeParse(delivery).success).toBe(true);
    expect(SavedFillNoticeSchema.safeParse({ ...delivery, lifetime: undefined }).success).toBe(false);
    for (const page of ['app', '', '../work-pg-1', 'work-pg-0', 'work-pg-01'])
      expect(SavedFillNoticeSchema.safeParse({ ...delivery, page }).success).toBe(false);
    for (const extra of ['value', 'password', 'token', 'code', 'cookie', 'path', 'identity'])
      expect(SavedFillNoticeSchema.safeParse({ ...delivery, [extra]: 'SECRET' }).success).toBe(false);
    for (const [page, identity] of [
      ['pg-1', 'agent'],
      ['work-pg-a', 'work'],
      ['my-work-pg-3', 'my-work'],
    ] as const)
      expect(noticePageIdentity(page)).toBe(identity);
  });
});
