import { describe, expect, it } from 'bun:test';
import type { LoginFile } from '../../../contract/index.ts';
import { addressOf, credentialOf } from '../../../daemon/lib/shared/credential.ts';

const GATE = 'https://gateway.example.com';
const goes = (file: object): string =>
  addressOf(credentialOf({ harness: 'claude-code', ...file } as unknown as LoginFile));
const token = (more: object = {}) => ({
  store: 'environment',
  provider: 'anthropic',
  token: '${secret:CLAUDE_TOKEN_ONE}',
  ...more,
});

describe('where a login goes, as its file says it', () => {
  it('is its maker for a sign-in and for a plain token, and one word for a gateway wherever the file names it', () => {
    expect([goes({ store: 'host' }), goes(token())]).toEqual(['', '']);
    expect(
      [
        { store: 'ferretry', address: GATE },
        token({ address: GATE }),
        token({ env: { ANTHROPIC_BASE_URL: GATE } }),
        token({ claude: { env: { ANTHROPIC_BASE_URL: GATE } } }),
      ].map(goes),
    ).toEqual([GATE, GATE, GATE, GATE]);
  });

  it('is the address of the Codex provider for Codex, and never the one of a tool the login is not for', () => {
    const codexProvider = { id: 'acme', name: 'Acme', baseUrl: `${GATE}/v1` };
    expect(goes({ harness: 'codex', store: 'environment', codexProvider })).toBe(`${GATE}/v1`);
    expect(goes(token({ claude: { env: {} }, codex: { env: {}, codexProvider } }))).toBe('');
  });

  it('tells a cloud from the maker, and two addresses from one; a secret stays its name', () => {
    expect(goes(token({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } }))).toBe('CLAUDE_CODE_USE_BEDROCK=1');
    expect(goes(token({ env: { ANTHROPIC_BASE_URL: '${secret:GATE}' } }))).toBe('${secret:GATE}');
    expect(
      goes(token({ env: { ANTHROPIC_BASE_URL: GATE, ANTHROPIC_BEDROCK_BASE_URL: 'https://b.example.com' } })),
    ).toBe(`https://b.example.com ${GATE}`);
  });
});
