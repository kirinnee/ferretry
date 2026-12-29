/** The address a signed-in login names itself: who may have one, what it says, and that its key's road is asked about like any other. */
import { describe, expect, it } from 'bun:test';
import { keyRouteSentences, LoginAddressSchema, type LoginFile } from '../../contract/index.ts';
import { deriveLoginChange } from '../../daemon/lib/changes/derive.ts';
import { ADDRESS_REFUSED, credentialIssues, credentialOf, takesAddress } from '../../daemon/lib/shared/credential.ts';

const GATE = 'https://gateway.example';
const file = (more: Record<string, unknown>): LoginFile =>
  ({ harness: 'claude-code', store: 'host', ...more }) as LoginFile;
const KEYED = { store: 'environment', env: { ANTHROPIC_API_KEY: '${secret:ONE}' } };

describe('an address a login may name', () => {
  it.each([GATE, 'https://gateway.example/v1', 'http://localhost:4000', ' https://gateway.example '])(
    'takes %s',
    value => {
      expect(LoginAddressSchema.parse(value)).toBe(value.trim());
    },
  );

  it.each([
    'http://gateway.example',
    'https://name:word@gateway.example',
    'https://gateway.example?key=word',
    'https://gateway.example/#part',
    'https://${secret:HOST}',
    'ftp://gateway.example',
    'gateway.example',
    '',
  ])('refuses %s', value => {
    expect(LoginAddressSchema.safeParse(value).success).toBe(false);
  });
});

describe('the logins that may name one', () => {
  it.each([
    ['a sign-in of the computer', {}, true],
    ['a sign-in Ferretry keeps', { store: 'ferretry', harness: 'codex' }, true],
    ['a one-year token', { store: 'environment', token: '${secret:CLAUDE_TOKEN_ONE}' }, true],
    ['a login of variables', KEYED, false],
    [
      'a one-year token whose variables name an address',
      { store: 'environment', token: '${secret:CLAUDE_TOKEN_ONE}', env: { ANTHROPIC_BASE_URL: 'https://own.example' } },
      false,
    ],
  ])('%s', (_what, more, may) => {
    expect(takesAddress(credentialOf(file(more)))).toBe(may);
    expect(credentialIssues(credentialOf(file({ ...more, address: GATE }))).includes(ADDRESS_REFUSED)).toBe(!may);
  });
});

describe('changing it', () => {
  const files = new Map([
    ['mine', file({})],
    ['key', file(KEYED)],
  ]);
  const facts = { machineName: 'studio', presets: [], usedBy: () => [] };

  it('writes only the address, and takes it away again', () => {
    const set = deriveLoginChange(files, { kind: 'login.address', id: 'mine', address: GATE }, facts);
    expect(set.writes).toEqual([{ id: 'mine', patch: { address: GATE } }]);
    expect(set.summary).toBe(`Send login mine to ${GATE}`);
    expect(set.consequences).toEqual([
      'Running ferrets go on as they started until they are restarted.',
      'A tool you started yourself in a terminal: start it again, or it may go on sending to the address it had.',
    ]);
    const back = deriveLoginChange(files, { kind: 'login.address', id: 'mine', address: null }, facts);
    expect(back.writes).toEqual([{ id: 'mine', patch: { address: undefined } }]);
    expect(back.summary).toBe('Send login mine to its maker again');
  });

  it('refuses it on a login of variables', () => {
    const wanted = { kind: 'login.address', id: 'key', address: GATE } as const;
    expect(() => deriveLoginChange(files, wanted, facts)).toThrow(ADDRESS_REFUSED);
  });

  it('is a new road for the sign-in, there, elsewhere and back: the owner is asked', () => {
    const at = (address?: string): LoginFile => file(address === undefined ? {} : { address });
    expect(keyRouteSentences('login "mine"', at(), at(GATE))[0]).toBe(
      'login "mine" would send its key to gateway.example (now the program’s own address)',
    );
    expect(keyRouteSentences('login "mine"', at(GATE), at('https://other.example'))[0]).toContain(
      'other.example (now gateway.example)',
    );
    expect(keyRouteSentences('login "mine"', at(GATE), at())).toEqual([
      'login "mine" removes its address, so its key goes to the program’s own address',
    ]);
    expect(keyRouteSentences('login "mine"', at(GATE), at(GATE))).toEqual([]);
    // A NEW file may name the sign-in this computer already has.
    expect(keyRouteSentences('login "mine"', undefined, at(GATE))[0]).toContain(
      'would send its key to gateway.example',
    );
    expect(keyRouteSentences('login "mine"', undefined, at())).toEqual([]);
  });
});
