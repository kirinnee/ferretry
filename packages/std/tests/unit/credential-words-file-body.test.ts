import { describe, expect, it } from 'bun:test';
import { fileSecretRanges } from '../../src/credential-words/index.ts';

/** FAKE values only. Assertions are booleans so a failure never prints a value. */
const shown = (text: string): string => {
  const row = new Array<boolean>(text.length).fill(false);
  for (const { start, end } of fileSecretRanges(text)) row.fill(true, start, end);
  return [...text].map((char, at) => (row[at] === true ? '*' : char)).join('');
};

const AKIA = 'AKIAQ3EGRLX7M2W5ZT4N';
const PASSWORD = 'q7Rk2Lm9Xw4Tz8Bn3Vc6Hy1P';

describe('the file body net masks the shapes people keep in .env and INI files', () => {
  for (const [shape, line, value] of [
    ['an AWS key id under any key', `aws_access_key_id = ${AKIA}`, AKIA],
    ['an AWS key id in a .env', `AWS_ACCESS_KEY_ID=${AKIA}`, AKIA],
    ['an AWS key id alone', `id: ${AKIA}`, AKIA],
    ['an INI password', `password = ${PASSWORD}`, PASSWORD],
    ['a quoted .env password', `DB_PASSWORD="${PASSWORD}"`, PASSWORD],
    ['an exported .env key', `export SECRET_KEY=${PASSWORD}`, PASSWORD],
    ['a YAML token', `  api_token: ${PASSWORD}`, PASSWORD],
    ['a JSON apiKey', `{ "apiKey": "${PASSWORD}" }`, PASSWORD],
    ['a Go struct field', `\tPassword: "${PASSWORD}",`, PASSWORD],
    ['a PHP array entry', `'password' => '${PASSWORD}',`, PASSWORD],
    ['a Python annotated default', `api_key: str = "${PASSWORD}"`, PASSWORD],
    ['a short word password', 'password=hunter2hunter2', 'hunter2hunter2'],
    ['a quoted passphrase with spaces', 'secret = "correct horse battery"', 'correct horse battery'],
    ['a URL password', `DATABASE_URL=postgres://app:${PASSWORD}@db.internal/app`, PASSWORD],
    ['a GitHub token', `const t = 'ghp_${'A1b2C3d4E5'.repeat(4)}'`, `ghp_${'A1b2C3d4E5'.repeat(4)}`],
  ] as const)
    it(`masks ${shape}`, () => {
      const out = shown(line);
      expect(out.includes(value)).toBe(false);
      expect(out.length).toBe(line.length);
    });

  it('masks only the value, never the key', () => {
    const out = shown(`DB_PASSWORD="${PASSWORD}"\nPORT=8080`);
    expect(out.startsWith('DB_PASSWORD="')).toBe(true);
    expect(out.endsWith('"\nPORT=8080')).toBe(true);
  });
});

describe('the file body net leaves code and config that holds no value readable', () => {
  for (const line of [
    'password = getPassword()',
    'token := tokenFromHeader',
    'api_key = settings.api_key',
    'apiKey: process.env.API_KEY',
    'DB_PASSWORD=${DB_PASSWORD}',
    'password: ${secret:DB_PASSWORD}',
    'secret_key = os.environ["SECRET_KEY"]',
    'max_tokens = 100000000',
    'primary_key=True',
    'password = None',
    'password: "********"',
    'key_file = /etc/ssl/private/server.key',
    'jwks_key_url = "https://example.com/.well-known/jwks.json"',
    'if password == expected_password_value {',
    'region = us-east-1',
    'import "github.com/AtomiCloud/nitroso-tin/lib/auth"',
    'handler = useGetApiV1OrganizationsOrganizationIdMembersQuery()',
    'npm_config_registry=https://registry.npmjs.org/',
    'from huggingface_hub import hf_hub_download',
  ])
    it(`keeps ${line.slice(0, 40)} readable`, () => {
      expect(shown(line) === line).toBe(true);
    });
});
