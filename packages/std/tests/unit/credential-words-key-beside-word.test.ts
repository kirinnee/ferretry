/**
 * THE KEY BESIDE ITS WORD: a value written after `Authorization: Bearer`, `X-Api-Key:`, `?token=`, `-u name:` or
 * `NAME_TOKEN=` is judged by the WORD beside it, not by how long or how random it looks. A new write that adds or changes
 * one is refused (the write rule W); the same rule masks it when shown. Never refused: a pointer (`${secret:NAME}`,
 * `$NAME`), a path, a placeholder, a word of prose.
 *
 * Fake only: every key is made up here, from pieces, and is none (the repository is public).
 */
import { describe, expect, test } from 'bun:test';
import {
  findFlagSecrets,
  findKeysBesideWords,
  findRawSecrets,
  HIDDEN_VALUE_TEXT,
  shownWords,
} from '../../src/credential-words/index.ts';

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
  findFlagSecrets(document).length > 0 ||
  findRawSecrets(document).length > 0 ||
  findKeysBesideWords(document).length > 0;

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
        // A command line as an argument list: each form is ONE word, the way an MCP definition or a hook holds it.
        const words =
          form === '-u name:'
            ? ['curl', '-u', around(key)]
            : form === '?token=' || form === 'NAME_TOKEN='
              ? ['curl', around(key)]
              : ['curl', '-H', around(key)];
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

describe('quotes, code and the -u guards', () => {
  const KEY = KEYS[1] as string;

  test('a quote around a key is not code: refused and masked, the quote stays', () => {
    const quoted = [`Authorization: "Bearer ${KEY}"`, `-H 'X-Api-Key: ${KEY}'`, `ACME_SERVICE_TOKEN="${KEY}"`];
    for (const text of quoted) {
      expect(refuses({ command: `curl ${text}` })).toBe(true);
      const shown = shownWords([text]).map(word => word.text)[0] as string;
      expect(shown).not.toContain(KEY);
      expect(shown).toContain(HIDDEN_VALUE_TEXT);
    }
  });

  test('code in the place of the value is never hidden as a key and never refused as one', () => {
    for (const text of ['Authorization: Bearer $(cat /etc/acme/token)', 'ACME_SERVICE_TOKEN=`cat /etc/acme/token`']) {
      expect(refuses({ command: `curl -H '${text}'` })).toBe(false);
      expect(shownWords([text]).map(word => word.text)).toEqual([text]);
    }
  });

  test('short prose passes', () => {
    for (const text of ['X-Api-Key: optional', 'token=none', 'ACME_SERVICE_TOKEN=disabled', 'api_key=required']) {
      expect(refuses({ command: `curl -H '${text}'` })).toBe(false);
    }
  });

  /** A command with a basic-auth user and what follows the colon: built here so no scanner reads a login in this file. */
  const curlUser = (rest: string | undefined): string =>
    ['curl', '-u', rest === undefined ? 'acme' : ['acme', rest].join(':'), 'https://api.acme.example.test/'].join(' ');

  test('a basic-auth user with a prompt, a pointer or an empty password is fine', () => {
    for (const rest of [undefined, '', '$ACME_PASSWORD', '$' + '{secret:ACME_PASSWORD}'])
      expect(refuses({ command: curlUser(rest) })).toBe(false);
  });

  test('docker -u is a user and a group, never a password', () => {
    for (const command of ['docker run -u 1000:1000 acme/app', 'docker run -u appuser:Appgroup2024x acme/app'])
      expect(refuses({ command })).toBe(false);
    expect(refuses({ args: ['docker', 'run', '-u', 'appuser:Appgroup2024x', 'acme/app'] })).toBe(false);
    expect(refuses({ args: ['-u', '1000:1000'] })).toBe(false);
  });

  test('a basic-auth user with a key is refused, in a command and in an argument list', () => {
    expect(refuses({ command: `sudo ${curlUser(KEY)}` })).toBe(true);
    expect(refuses({ args: ['-u', `acme:${KEY}`] })).toBe(true);
  });
});

/**
 * THE NUMBER: how many values the rule calls a key at each length floor over a corpus of values that are NOT keys (prose
 * and settings people really write beside these words). Printed for the owner's lead; the floor stays at 12 only while
 * its count is 0.
 */
describe('false refusals by length floor', () => {
  const NOT_KEYS: readonly string[] = [
    'optional',
    'disabled',
    'required',
    'none',
    'generated-on-first-start',
    'interactive-browser-login',
    'device-code',
    'oauth2',
    'v2-beta',
    '2024-05-01',
    '1.2.3-rc.1',
    'file-based',
    'from-keychain',
    'prompt',
    'ask-every-time',
    'session',
    'inherit',
    'default',
    'AcmeDefaultProfile',
    'getAccessToken',
    'YOUR_API_KEY_HERE',
  ];
  test('each floor, counted', () => {
    const counts = [8, 10, 12, 16].map(
      min =>
        [
          min,
          NOT_KEYS.filter(value => findKeysBesideWords({ text: `ACME_SERVICE_TOKEN=${value}` }, min).length > 0).length,
        ] as const,
    );
    console.log(`false refusals by floor (8/10/12/16): ${counts.map(([min, count]) => `${min}:${count}`).join(' ')}`);
    expect(counts.find(([min]) => min === 12)?.[1]).toBe(0);
  });
});
