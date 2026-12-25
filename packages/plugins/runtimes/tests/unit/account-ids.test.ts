import { describe, expect, it } from 'bun:test';
import { accountIdsOfAccountDocument } from '../../daemon/lib/account-ids.ts';

/** A made-up account file: every value that is not an id is a marker that must appear nowhere in an answer. */
const document = (account: Record<string, unknown>): string =>
  JSON.stringify({
    oauthAccount: { emailAddress: 'made.up@example.invalid', displayName: 'Made Up Name', ...account },
    projects: { '/made/up/project': { history: ['MADE-UP-HISTORY'] } },
    mcpServers: { thing: { env: { API_KEY: 'MADE-UP-KEY-0001' } } },
  });
const IDS = {
  accountUuid: 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb',
  organizationUuid: 'cccccccc-4444-5555-6666-dddddddddddd',
};

describe('the two account ids of the terminal’s own Claude account', () => {
  it('should hand over the two ids and nothing else of the file', () => {
    const answer = accountIdsOfAccountDocument(document(IDS));

    expect(answer).toEqual(IDS);
    const shown = JSON.stringify(answer);
    for (const marker of ['made.up@', 'Made Up Name', '/made/up/project', 'MADE-UP-HISTORY', 'MADE-UP-KEY-0001'])
      expect(shown).not.toContain(marker);
  });

  it.each([
    ['no text', undefined],
    ['text that is not JSON', '{ "oauthAccount": MADE-UP-KEY-0001'],
    ['a document with no account', JSON.stringify({ projects: {} })],
    ['an account with one id only', document({ accountUuid: IDS.accountUuid })],
    ['an id that is not a string', document({ ...IDS, organizationUuid: 12345678 })],
    ['an id with the wrong shape', document({ ...IDS, accountUuid: 'has spaces and MADE-UP-KEY-0001!' })],
    ['an id that is too short', document({ ...IDS, accountUuid: 'abc' })],
    ['an id that is too long', document({ ...IDS, organizationUuid: 'a'.repeat(65) })],
    ['an empty id', document({ ...IDS, accountUuid: '' })],
  ] as const)('should hand over nothing for %s, and throw nothing that quotes the file', (_name, text) => {
    expect(accountIdsOfAccountDocument(text)).toBeUndefined();
  });
});
