import { describe, expect, test } from 'bun:test';
import { claudeAccountIdsOf } from '../../../daemon/lib/credentials/claude-account.ts';

describe('claudeAccountIdsOf', () => {
  test('both ids, trimmed, and nothing else of the file', () => {
    const text = JSON.stringify({
      oauthAccount: { accountUuid: ' acct-1 ', organizationUuid: 'org-1', emailAddress: 'a@example.test' },
      primaryApiKey: 'must-never-leave',
      projects: { '/work/app': { mcpServers: { x: { env: { TOKEN: 'must-never-leave' } } } } },
    });
    expect(claudeAccountIdsOf(text)).toEqual({ accountUuid: 'acct-1', organizationUuid: 'org-1' });
  });

  test.each([
    ['one id is missing', '{"oauthAccount":{"accountUuid":"acct-1"}}'],
    ['the other id is missing', '{"oauthAccount":{"organizationUuid":"org-1"}}'],
    ['an id is blank or no text', '{"oauthAccount":{"accountUuid":" ","organizationUuid":7}}'],
    ['the account is no record', '{"oauthAccount":["acct-1","org-1"]}'],
    ['nobody is signed in', '{}'],
    ['the file is a list', '[1]'],
    ['the file is no JSON', '{'],
  ])('nothing when %s', (_why, text) => {
    expect(claudeAccountIdsOf(text)).toBeUndefined();
  });
});
