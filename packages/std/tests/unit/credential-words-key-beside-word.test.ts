/**
 * THE KEY BESIDE ITS WORD: a value written after `Authorization: Bearer`, `X-Api-Key:`, `?token=`, `-u name:` or
 * `NAME_TOKEN=` is judged by the WORD beside it, not by how long or how random it looks. A new write that adds or changes
 * one is refused (the write rule W); the same rule masks it when shown. Never refused: a pointer (`${secret:NAME}`,
 * `$NAME`), a path, a placeholder, a word of prose.
 *
 * Fake only: every key is made up here, from pieces, and is none (the repository is public).
 */
import { describe, expect, test } from 'bun:test';
import { findFlagSecrets, findRawSecrets, HIDDEN_VALUE_TEXT, shownWords } from '../../src/credential-words/index.ts';

/** 16 to 28 mixed characters, joined at run time so no scanner reads a key in this file. */
const KEYS: readonly string[] = [
  ['Zk3pQ9', 'vLm2Xa', '7TrB'].join(''),
  ['Hq8Nw4', 'Yc6Jd1', 'Vb5Ke2', 'Tg'].join(''),
  ['aB3dE5', 'fG7hI9', 'jK1lM3', 'nO5pQ7', 'rS9t'].join(''),
  // Low variety, still a key beside its word: the word decides, not the look.
  ['Aa1', 'Aa1', 'Aa1', 'Aa1', 'Aa1', 'Aa1', 'Aa'].join(''),
];

/** The five forms: the text written around a key. */
const FORMS: readonly (readonly [name: string, around: (key: string) => string])[] = [
  ['Authorization: Bearer', key => `Authorization: Bearer ${key}`],
  ['X-Api-Key:', key => `X-Api-Key: ${key}`],
  ['?token=', key => `https://api.acme.example.test/v1/items?limit=5&token=${key}`],
  ['-u name:', key => `acme:${key}`],
  ['NAME_TOKEN=', key => `ACME_SERVICE_TOKEN=${key}`],
];

/** The places a form is written: each returns a whole config document holding `text`. */
const PLACES: readonly (readonly [name: string, document: (name: string, text: string) => unknown])[] = [
  [
    'hook command',
    (name, text) => ({
      hooks: {
        PreToolUse: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command:
                  name === '-u name:'
                    ? `curl -sS -u ${text} https://api.acme.example.test/ping`
                    : name === 'Authorization: Bearer' || name === 'X-Api-Key:'
                      ? `curl -sS -H '${text}' https://api.acme.example.test/ping`
                      : name === '?token='
                        ? `curl -sS '${text}'`
                        : `${text} ./notify.sh`,
              },
            ],
          },
        ],
      },
    }),
  ],
  [
    'MCP arg',
    (name, text) => ({
      mcpServers: {
        acme: {
          command: 'npx',
          args: ['acme-mcp', ...(name === '-u name:' ? ['-u', text] : name === 'NAME_TOKEN=' ? ['-e', text] : [text])],
        },
      },
    }),
  ],
  ['MCP env', (_name, text) => ({ mcpServers: { acme: { command: 'acme-mcp', env: { ACME_EXTRA: text } } } })],
  [
    'MCP url or header',
    (name, text) =>
      name === '?token='
        ? { mcpServers: { acme: { url: text } } }
        : { mcpServers: { acme: { url: 'https://mcp.acme.example.test/sse', headers: { 'X-Extra': text } } } },
  ],
];

/** Whether the write rule refuses a document: what the kernel's check runs, `findRawSecrets` and `findFlagSecrets`. */
const refuses = (document: unknown): boolean =>
  findFlagSecrets(document).length > 0 || findRawSecrets(document).length > 0;

describe('a key beside its word is refused as a new write', () => {
  for (const [form, around] of FORMS) {
    for (const [place, document] of PLACES) {
      for (const key of KEYS) {
        test(`${form} in a ${place}, ${key.length} characters`, () => {
          expect(refuses(document(form, around(key)))).toBe(true);
        });
      }
    }
  }

  test('the finding names the place, never the value', () => {
    const found = findFlagSecrets({ command: `curl -H 'Authorization: Bearer ${KEYS[0]}'` });
    expect(found.length).toBeGreaterThan(0);
    expect(JSON.stringify(found)).not.toContain(KEYS[0] as string);
  });
});

describe('a key beside its word is masked when shown', () => {
  for (const [form, around] of FORMS) {
    for (const key of KEYS) {
      test(`${form}, ${key.length} characters`, () => {
        const words = ['curl', ...around(key).split(' ')];
        const text = shownWords(words)
          .map(word => word.text)
          .join(' ');
        expect(text).not.toContain(key);
        expect(text).toContain(HIDDEN_VALUE_TEXT);
      });
    }
  }
});

describe('what stays', () => {
  const stays: readonly (readonly [label: string, text: string])[] = [
    ['a secret pointer', 'Authorization: Bearer ${secret:ACME_TOKEN}'],
    ['a shell pointer', 'X-Api-Key: $ACME_API_KEY'],
    ['a braced shell pointer', 'ACME_SERVICE_TOKEN=${ACME_SERVICE_TOKEN}'],
    ['a path', 'ACME_TOKEN_FILE=/etc/acme/token.txt'],
    ['a path value', 'ACME_SERVICE_TOKEN=/run/secrets/acme-service-token-value'],
    ['a placeholder', 'Authorization: Bearer YOUR_API_KEY_HERE'],
    ['an angle placeholder', 'X-Api-Key: <your-token-here>'],
    ['a row of x', 'ACME_SERVICE_TOKEN=xxxxxxxxxxxxxxxxxxxx'],
    ['a token in a url with a pointer', 'https://api.acme.example.test/v1?token=${secret:ACME_TOKEN}'],
    ['a name with a pointer', 'acme:${secret:ACME_PASSWORD}'],
    ['a word of prose', 'ACME_SERVICE_TOKEN=generated-on-first-start-of-the-server'],
    ['a scheme word alone', 'Authorization: Bearer'],
    ['a flag value of prose', 'ACME_TOKEN_MODE=interactive-browser-login'],
  ];
  for (const [label, text] of stays) {
    test(label, () => {
      for (const [, document] of PLACES) expect(refuses(document('NAME_TOKEN=', text))).toBe(false);
    });
  }
});
