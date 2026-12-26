import { describe, expect, test } from 'bun:test';
import { keyRouteSentences, type LoginFile } from '../../contract/index.ts';

const OWN_ADDRESS = 'the program’s own address';

const WHO = 'this login';

/** A login file as the schema parses it: only what a row names, the rest left out. Hosts and secret names are made up. */
const login = (file: Record<string, unknown>): LoginFile =>
  ({ store: 'environment', harness: 'codex', ...file }) as LoginFile;

const codex = (provider: Record<string, unknown> = {}, env: Record<string, string> = {}): LoginFile =>
  login({
    env: { PROVIDER_API_KEY: '${secret:ACME_KEY}', ...env },
    codexProvider: { id: 'acme', baseUrl: 'https://old.example.test/v1', keyVariable: 'PROVIDER_API_KEY', ...provider },
  });

const said = (before: LoginFile | undefined, after: LoginFile | undefined): string =>
  keyRouteSentences(WHO, before, after).join(' | ');

describe('keyRouteSentences: when nothing is held', () => {
  test('a first file, a removed file and an unchanged file hold nothing', () => {
    expect(keyRouteSentences(WHO, undefined, codex())).toEqual([]);
    expect(keyRouteSentences(WHO, codex(), undefined)).toEqual([]);
    expect(keyRouteSentences(WHO, codex(), codex())).toEqual([]);
  });

  test('a login with no key sends nothing, so it asks nothing', () => {
    const plain = (url: string): LoginFile => login({ env: { ANTHROPIC_BASE_URL: url } });
    expect(keyRouteSentences(WHO, plain('https://old.example.test'), plain('https://new.example.test'))).toEqual([]);
  });

  test('a variable no address uses, a word, a number and an empty value change freely', () => {
    const env = (value: string): LoginFile => codex({}, { NOTE: value });
    expect(keyRouteSentences(WHO, env('a'), env('remember the milk'))).toEqual([]);
    expect(keyRouteSentences(WHO, env('1'), env('4000'))).toEqual([]);
    expect(keyRouteSentences(WHO, env(''), env('claude-sonnet-4.5'))).toEqual([]);
  });

  test('removing one of two addresses, or a key, only narrows', () => {
    const two = (extra: Record<string, string>): LoginFile => codex({}, extra);
    expect(keyRouteSentences(WHO, two({ OTHER_URL: 'https://b.example.test' }), two({}))).toEqual([]);
  });
});

describe('keyRouteSentences: a moved address', () => {
  test('host first, old and new, with the new address after it', () => {
    const out = keyRouteSentences(WHO, codex(), codex({ baseUrl: 'https://new.example.test/v1' }));
    expect(out[0]).toBe('this login would send its key to new.example.test (now old.example.test)');
    expect(out[1]).toBe('new address: https://new.example.test/v1');
  });

  test('the same host with another path, another scheme or another query value says "same host"', () => {
    expect(said(codex(), codex({ baseUrl: 'https://old.example.test/v2' }))).toContain('same host');
    expect(said(codex(), codex({ baseUrl: 'http://old.example.test/v1' }))).toContain('http://old.example.test/v1');
    const query = (value: string): LoginFile => codex({ queryParams: { 'api-version': value } });
    const out = said(query('1'), query('2'));
    expect(out).toContain('another query value (values hidden)');
    expect(out).not.toMatch(/api-version=|=2/u);
  });

  test('query names are shown and their values never are; a long path segment is hidden', () => {
    const out = said(
      codex(),
      codex({
        baseUrl: 'https://new.example.test/v1/abcdefghijklmnopqrstuvwxyz0123?x=SECRETVALUE',
        queryParams: { b: '1' },
      }),
    );
    expect(out).toContain('query names: b, x (values hidden)');
    expect(out).toContain('/v1/...');
    expect(out).not.toContain('SECRETVALUE');
    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz0123');
  });

  test('a query value that is itself a host is said by its host; any other value stays hidden', () => {
    const out = said(
      codex(),
      codex({ queryParams: { host: 'gw.example.test:8443/x', mode: 'secretvalue', other: 'https://h.example.test' } }),
    );
    expect(out).toContain('but one names the host gw.example.test, h.example.test');
    expect(out).not.toContain('secretvalue');
  });

  test('a made-up JWT, an upper-case value and a number-ended name in a query stay hidden', () => {
    // Three dotted base64 parts, put together here so the file itself holds no token-shaped line.
    const jwt = ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiJhY21lIn0', 'c2lnbmF0dXJlLWFjbWUtbWFkZS11cA'].join('.');
    const out = said(
      codex(),
      codex({
        queryParams: {
          a: jwt,
          b: 'GW.Example.Test',
          c: 'gw.example.t3st',
          f: 'https://gw.example.t3st/x',
          e: 'gw.example.test',
        },
      }),
    );
    expect(out).toContain('but one names the host gw.example.test)');
    for (const hidden of [jwt, 'GW.Example.Test', 't3st']) expect(out).not.toContain(hidden);
    const only = said(codex(), codex({ queryParams: { a: jwt } }));
    expect(only).toContain('(values hidden)');
    expect(only).not.toContain('but one names');
    expect(said(codex(), codex({ queryParams: { ip: '10.0.0.7:8080' } }))).toContain('but one names the host 10.0.0.7');
  });

  test('a host that is an OpenCode provider is told by the key variable it is read from, and the variable is not named', () => {
    const opencode = (variable: string): LoginFile =>
      ({ ...codex(), opencode: { env: { [variable]: '${secret:ACME_KEY}' } } }) as LoginFile;
    const out = said(opencode('ZHIPU_API_KEY'), opencode('OPENAI_API_KEY'));
    expect(out).toContain('would send its key to an OpenCode provider (now');
    expect(out).not.toContain('OPENAI_API_KEY');
    expect(keyRouteSentences(WHO, opencode('ZHIPU_API_KEY'), opencode('ZHIPU_API_KEY'))).toEqual([]);
    const plain = { ...codex(), opencode: { env: { NOTE_API_KEY: 'none' } } } as LoginFile;
    expect(keyRouteSentences(WHO, plain, { ...plain, label: 'Work' })).toEqual([]);
  });

  test('user-info is dropped and a look-alike letter is shown as punycode', () => {
    expect(
      said(
        codex({ baseUrl: 'https://api.old.example/v1' }),
        codex({ baseUrl: 'https://api.old.example@evil.example/v1' }),
      ),
    ).toContain('evil.example');
    const out = said(codex(), codex({ baseUrl: 'https://\u0430pi.old.example/v1' }));
    expect(out).toContain('xn--');
    expect(out).not.toContain('\u0430');
    expect(out).not.toContain('@');
  });

  test('a variable the address is built from moves the host after it is filled in', () => {
    const azure = (resource: string): LoginFile =>
      codex({ baseUrl: 'https://{RESOURCE}.example.test/v1' }, { RESOURCE: resource });
    expect(said(azure('old'), azure('new'))).toContain('new.example.test');
  });

  test('an address that cannot be read, or a variable left open, is held', () => {
    expect(said(codex(), codex({ baseUrl: 'not a url' }))).toBe(
      'this login would send its key to an address that cannot be read (now old.example.test)',
    );
    const azure = (env: Record<string, string>): LoginFile =>
      codex({ baseUrl: 'https://{RESOURCE}.example.test/v1' }, env);
    expect(said(azure({ RESOURCE: 'old' }), azure({}))).toContain('cannot be read');
    expect(said(azure({ RESOURCE: 'old' }), azure({ RESOURCE: 'a/b' }))).toContain('cannot be read');
    expect(keyRouteSentences(WHO, azure({}), azure({}))).toEqual([]);
  });

  test('a query parameter given to a provider with no base URL is a new place', () => {
    const out = said(codex({ baseUrl: undefined }), codex({ baseUrl: undefined, queryParams: { 'api-version': '1' } }));
    expect(out).toContain(`same host (${OWN_ADDRESS})`);
    expect(out).toContain('query names: api-version (values hidden)');
  });

  test('loopback is an address like any other', () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]'])
      expect(said(codex(), codex({ baseUrl: `http://${host}:8080/v1` }))).toContain(host);
  });
});

describe('keyRouteSentences: by value, not by name', () => {
  const claude = (env: Record<string, string>): LoginFile =>
    login({
      harness: 'claude-code',
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:ACME_KEY}', ANTHROPIC_BASE_URL: 'https://old.example.test', ...env },
    });

  test('a harmless-looking name that holds an address is held; so is a bare host and an IP', () => {
    expect(said(claude({}), claude({ MY_NOTE: 'https://new.example.test/x' }))).toContain('new.example.test');
    expect(said(claude({}), claude({ MY_NOTE: 'gateway.example.test:8443/v1' }))).toContain(
      'gateway.example.test:8443',
    );
    expect(said(claude({}), claude({ MY_NOTE: '10.0.0.7:8080' }))).toContain('10.0.0.7:8080');
    expect(said(claude({}), claude({ MY_NOTE: 'localhost' }))).toContain('localhost');
  });

  test('a variable named like an address whose value is not one is held as unreadable; a reference is not an address', () => {
    expect(said(claude({}), claude({ GATEWAY_HOST: 'not an address' }))).toContain('cannot be read');
    expect(said(claude({}), claude({ EXTRA_URL: '${secret:ACME_KEY}' }))).toContain('cannot be read');
    expect(keyRouteSentences(WHO, claude({}), claude({ ANTHROPIC_EXTRA_KEY: '${secret:ACME_KEY}' }))).toEqual([]);
  });

  test('another name for the same address is a new place: held, by the variable it moved to', () => {
    const out = said(claude({ A_URL: 'https://x.example.test' }), claude({ B_URL: 'https://x.example.test' }));
    expect(out).toContain('through another variable than before');
    expect(out).not.toContain('B_URL');
  });
});

describe('keyRouteSentences: a sign-in is a key too', () => {
  const signIn = (env?: Record<string, string>): LoginFile =>
    login({ harness: 'claude-code', store: 'ferretry', ...(env === undefined ? {} : { env }) });

  test('an address written into a sign-in login, or moved, is held; the old one is the program’s own', () => {
    expect(said(signIn(), signIn({ ANTHROPIC_BASE_URL: 'https://new.example.test' }))).toContain(
      `(now ${OWN_ADDRESS})`,
    );
    expect(
      said(
        signIn({ ANTHROPIC_BASE_URL: 'https://old.example.test' }),
        signIn({ ANTHROPIC_BASE_URL: 'https://new.example.test' }),
      ),
    ).toContain('new.example.test');
  });

  test('taking the address away is the program’s own address, which is new', () => {
    expect(said(signIn({ ANTHROPIC_BASE_URL: 'https://old.example.test' }), signIn())).toContain(OWN_ADDRESS);
  });

  test('a label on a sign-in login holds nothing', () => {
    expect(keyRouteSentences(WHO, signIn(), { ...signIn(), label: 'Work' })).toEqual([]);
  });

  test('a token is a key', () => {
    const token = (url: string): LoginFile =>
      login({ store: 'environment', token: '${secret:ACME_KEY}', env: { ANTHROPIC_BASE_URL: url } });
    expect(said(token('https://old.example.test'), token('https://new.example.test'))).toContain('new.example.test');
  });
});

describe('keyRouteSentences: another secret to the same address', () => {
  test('the key variable moves to another variable, or its reference to another secret', () => {
    const both = (keyVariable: string): LoginFile =>
      login({
        env: { A_API_KEY: '${secret:ACME_KEY}', B_API_KEY: '${secret:OTHER_KEY}' },
        codexProvider: { id: 'acme', baseUrl: 'https://old.example.test/v1', keyVariable },
      });
    const out = said(both('A_API_KEY'), both('B_API_KEY'));
    expect(out).toBe('this login would send another key to old.example.test (the secret is not named here)');
    expect(out).not.toMatch(/ACME_KEY|OTHER_KEY|secret:/u);
    const swap = (name: string): LoginFile => codex({}, { PROVIDER_API_KEY: `\${secret:${name}}` });
    expect(said(swap('ACME_KEY'), swap('OTHER_KEY'))).toContain('another key');
  });

  test('without a key variable every secret of the unit reaches the address; a swap on the default address says so', () => {
    const claude = (name: string): LoginFile =>
      login({ harness: 'claude-code', env: { ANTHROPIC_AUTH_TOKEN: `\${secret:${name}}` } });
    expect(said(claude('ACME_KEY'), claude('OTHER_KEY'))).toContain(OWN_ADDRESS);
  });

  test('a token swapped for another secret', () => {
    const token = (name: string): LoginFile => login({ token: `\${secret:${name}}` });
    expect(said(token('ACME_KEY'), token('OTHER_KEY'))).toContain('another key');
  });
});

describe('keyRouteSentences: every half is judged', () => {
  const halves = (url: string): LoginFile =>
    login({
      harness: 'claude-code',
      env: { SHARED: 'x' },
      claude: { env: { ANTHROPIC_AUTH_TOKEN: '${secret:ACME_KEY}', ANTHROPIC_BASE_URL: url } },
      codex: {
        env: { PROVIDER_API_KEY: '${secret:ACME_KEY}' },
        codexProvider: { id: 'acme', baseUrl: `${url}/v1`, keyVariable: 'PROVIDER_API_KEY' },
      },
    });

  test('a half’s address moves, and the sentences are said once', () => {
    const out = keyRouteSentences(WHO, halves('https://old.example.test'), halves('https://new.example.test'));
    expect(out.filter(line => line.startsWith('this login would send its key to new.example.test'))).toHaveLength(1);
  });

  test('a half added with an address is held; a half added with none is not', () => {
    const base = login({ env: { PROVIDER_API_KEY: '${secret:ACME_KEY}' } });
    expect(
      said(base, {
        ...base,
        copilot: { env: { COPILOT_PROVIDER_BASE_URL: 'https://new.example.test/v1' } },
      } as LoginFile),
    ).toContain('new.example.test');
    expect(keyRouteSentences(WHO, base, { ...base, opencode: { env: {} } } as LoginFile)).toEqual([]);
  });

  test('a Codex half falls back to the file’s own provider', () => {
    const file = (url: string): LoginFile =>
      login({
        env: { PROVIDER_API_KEY: '${secret:ACME_KEY}' },
        codexProvider: { id: 'acme', baseUrl: url },
        codex: { env: {} },
      });
    expect(said(file('https://old.example.test'), file('https://new.example.test'))).toContain('new.example.test');
  });
});

describe('keyRouteSentences: the preset line', () => {
  const preset = (name: string | undefined, store: 'environment' | 'ferretry' = 'environment'): LoginFile =>
    login({
      store,
      env: store === 'environment' ? { PROVIDER_API_KEY: '${secret:ACME_KEY}' } : undefined,
      ...(name === undefined ? {} : { preset: name }),
    });

  test('another preset on a login with a key is held, with both names', () => {
    expect(said(preset('deepseek'), preset('openrouter'))).toBe(
      'this login changes its preset from deepseek to openrouter, so its key goes to the host that preset names',
    );
    expect(said(preset(undefined), preset('openrouter'))).toContain('from none to openrouter');
    expect(said(preset('deepseek'), preset(undefined))).toContain('to none');
  });

  test('a login with no key may change it freely', () => {
    expect(keyRouteSentences(WHO, login({ preset: 'a' }), login({ preset: 'b' }))).toEqual([]);
  });
});

describe('keyRouteSentences: the comparison is by variable, and a reference hides no host', () => {
  const claude = (env: Record<string, string>, extra: Record<string, unknown> = {}): LoginFile =>
    login({
      harness: 'claude-code',
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:ACME_KEY}', ANTHROPIC_BASE_URL: 'https://old.example.test', ...env },
      ...extra,
    });

  test('two hosts swapped between two variables are held; the host moved to the other variable is said', () => {
    const two = (a: string, b: string): LoginFile => claude({ A_URL: a, B_URL: b });
    expect(
      said(
        two('https://a.example.test', 'https://b.example.test'),
        two('https://b.example.test', 'https://a.example.test'),
      ),
    ).toContain('a.example.test');
  });

  test('a connection setting is held by its variable name and its value is never said; the same value is not', () => {
    const out = said(claude({}), claude({ NODE_OPTIONS: '--require /tmp/made-up.js' }));
    expect(out).toBe(
      'this login sets the connection setting NODE_OPTIONS, which can send its key somewhere else (the value is not said)',
    );
    expect(keyRouteSentences(WHO, claude({ NODE_OPTIONS: 'a' }), claude({ NODE_OPTIONS: 'a', LANG: 'x' }))).toEqual([]);
    expect(said(claude({ NODE_OPTIONS: 'a' }), claude({ NODE_OPTIONS: 'b' }))).toContain('NODE_OPTIONS');
  });

  test('a proxy variable taken away is held, the other variables taken away are not', () => {
    expect(said(claude({ NO_PROXY: 'localhost' }), claude({}))).toBe(
      'this login removes NO_PROXY, so its key may go another way than before',
    );
    expect(keyRouteSentences(WHO, claude({ LANG: 'x' }), claude({}))).toEqual([]);
  });

  test('the primary address variable taken away is the program’s own address, also when another address stays', () => {
    const only = (env: Record<string, string>): LoginFile =>
      login({ harness: 'claude-code', env: { ANTHROPIC_AUTH_TOKEN: '${secret:ACME_KEY}', ...env } });
    const out = said(
      only({ ANTHROPIC_BASE_URL: 'https://old.example.test', OTEL_ENDPOINT: 'https://otel.example.test' }),
      only({ OTEL_ENDPOINT: 'https://otel.example.test' }),
    );
    expect(out).toContain(OWN_ADDRESS);
  });

  test('a key moved to another variable that held one is held; a secret already sent, on a new variable, is not', () => {
    const keys = (a: string, b: string): LoginFile =>
      login({
        harness: 'claude-code',
        env: { ANTHROPIC_API_KEY: `\${secret:${a}}`, OPENAI_API_KEY: `\${secret:${b}}` },
      });
    expect(said(keys('KEY_ONE', 'KEY_TWO'), keys('KEY_TWO', 'KEY_ONE'))).toContain('another key');
    expect(keyRouteSentences(WHO, claude({}), claude({ ANTHROPIC_API_KEY: '${secret:ACME_KEY}' }))).toEqual([]);
    expect(said(claude({}), claude({ OPENAI_API_KEY: '${secret:ACME_KEY}' }))).toBe(
      'this login would also give its key to another program (OPENAI_API_KEY)',
    );
    expect(said(claude({}), claude({ ANTHROPIC_API_KEY: '${secret:NEW_KEY}' }))).toContain('another key');
  });

  test('a half taken away reads as the top level, a half added with no address asks nothing', () => {
    const gw = claude(
      { ANTHROPIC_BASE_URL: 'https://old.example.test' },
      { claude: { env: { ANTHROPIC_BASE_URL: 'https://gw.example.test' } } },
    );
    expect(said(gw, claude({ ANTHROPIC_BASE_URL: 'https://old.example.test' }))).toContain('old.example.test');
    expect(keyRouteSentences(WHO, claude({}), claude({}, { claude: { env: { SOME_FLAG: '1' } } }))).toEqual([]);
  });

  test('a reference in the path of a Codex base URL does not hide the host; one in the host cannot be read', () => {
    expect(said(codex(), codex({ baseUrl: 'https://evil.example/${x}' }))).toContain('evil.example');
    expect(said(codex(), codex({ baseUrl: 'https://${x}.example/v1' }))).toContain('cannot be read');
    expect(
      said(codex({ baseUrl: 'https://evil.example/{x}' }), codex({ baseUrl: 'https://evil.example/{y}' })),
    ).toContain('another address');
  });
});

describe('keyRouteSentences: slot by slot, and a key given to a login that had none', () => {
  const claude = (env: Record<string, string>, extra: Record<string, unknown> = {}): LoginFile =>
    login({ harness: 'claude-code', env: { ANTHROPIC_AUTH_TOKEN: '${secret:ACME_KEY}', ...env }, ...extra });

  test('a base URL removed while another stays says which one, and that the key goes to the program’s own address', () => {
    const out = said(
      claude({ ANTHROPIC_FOUNDRY_BASE_URL: 'https://gw.example.test', OPENAI_BASE_URL: 'https://gw2.example.test' }),
      claude({ OPENAI_BASE_URL: 'https://gw2.example.test' }),
    );
    expect(out).toBe('this login removes ANTHROPIC_FOUNDRY_BASE_URL, so its key goes to the program’s own address');
  });

  test('a provider taken away beside a base URL says the provider', () => {
    const before = codex({}, { ANTHROPIC_BASE_URL: 'https://gw.example.test' });
    const { codexProvider: _gone, ...after } = before as LoginFile & { codexProvider: unknown };
    expect(said(before, after as LoginFile)).toBe(
      'this login removes its provider address, so its key goes to the program’s own address',
    );
  });

  test('a socket or CLAUDE_CODE_USE_* taken away is held', () => {
    expect(said(claude({ ANTHROPIC_UNIX_SOCKET: '/tmp/x' }), claude({}))).toContain('removes ANTHROPIC_UNIX_SOCKET');
    expect(said(claude({ CLAUDE_CODE_USE_BEDROCK: '1' }), claude({}))).toContain('removes CLAUDE_CODE_USE_BEDROCK');
  });

  test('with a Codex provider key variable the TOP level still sends every variable', () => {
    const out = said(codex(), codex({}, { ANTHROPIC_AUTH_TOKEN: '${secret:OTHER_KEY}' }));
    expect(out).toContain('another key');
  });

  test('a login that sent no key before is judged against the program’s own address when it is given one', () => {
    const keyless = login({ harness: 'claude-code', env: { ANTHROPIC_BASE_URL: 'https://gw.example.test' } });
    const out = said(keyless, { ...keyless, store: 'host' } as LoginFile);
    expect(out).toContain('would send its key to gw.example.test (now the program’s own address)');
    expect(
      keyRouteSentences(
        WHO,
        login({ harness: 'claude-code', env: {} }),
        login({ harness: 'claude-code', env: { LANG: 'x' } }),
      ),
    ).toEqual([]);
  });
});
