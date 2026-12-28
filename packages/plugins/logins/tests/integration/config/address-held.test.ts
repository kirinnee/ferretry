import { describe, expect, test } from 'bun:test';
import type { ConfigCollectionDef, Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { ENDPOINTS_CONFIG, LOGINS_CONFIG, type LoginFile } from '../../../contract/index.ts';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';
import { environmentTemplates } from '../../../daemon/lib/profile-templates.ts';
import { planProviderProbe } from '../../../daemon/lib/provider-probe/plan.ts';

/**
 * RED ROWS (numbers 1, 2 and 7 of "a login's key never goes to a new address without the owner's yes"), through the real kernel
 * config writer, the real Logins schema and the real judge. Everything here is made up: hosts end in `.example.test`, the secret
 * names are invented, and no value of a key exists anywhere.
 *
 * Who writes is told by the judge: `owner: false` is a ferret (or any caller the owner did not vouch for), `true` is the owner.
 * A hand edit on the disk is read by a reload, where nobody can tell who made it.
 */

const HOME = '/home/fy';
const FILE = `${HOME}/config/logins/work.yaml`;
const logged: string[] = [];
const quiet: Log = {
  debug: (...a: unknown[]) => void logged.push(JSON.stringify(a)),
  info: (...a: unknown[]) => void logged.push(JSON.stringify(a)),
  warn: (...a: unknown[]) => void logged.push(JSON.stringify(a)),
  error: (...a: unknown[]) => void logged.push(JSON.stringify(a)),
  child: () => quiet,
} as unknown as Log;

type Doc = Readonly<Record<string, unknown>>;

async function world(before: Doc | undefined, owner: boolean) {
  const verdict = { owner };
  const fs = state.createMemoryHostFs();
  if (before !== undefined) fs.seed(FILE, JSON.stringify(before));
  const asked: (readonly string[])[] = [];
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-24T09:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'logins', def: LOGINS_CONFIG }],
    judge: input => (asked.push(input.sentences), verdict.owner),
  });
  await files.reload();
  const port = files.port('logins');
  // A login file that names a secret waits for the owner on its own (a hand-written one too): the owner confirms the file the
  // machine already has, so its secret names are in effect. Everything after is written by whoever `owner` says.
  for (const held of files.held()) expect(await files.writer().confirm(held.id)).toBe(true);
  await files.reload();
  asked.length = 0;
  const inEffect = (): Doc | undefined =>
    port.collection(LOGINS_CONFIG as ConfigCollectionDef<Doc>).get('work') as Doc | undefined;
  return { port, files, asked, fs, verdict, inEffect, state: () => port.fileState(LOGINS_CONFIG, 'work') };
}

/** A Codex login on its own provider: the key is a secret reference, the address is the provider's base URL. */
const codexLogin = (provider: Doc = {}, env: Record<string, string> = {}): Doc => ({
  harness: 'codex',
  store: 'environment',
  env: { PROVIDER_API_KEY: '${secret:GOLDEN_KEY}', ...env },
  codexProvider: {
    id: 'golden',
    name: 'Golden',
    baseUrl: 'https://old.example.test/v1',
    keyVariable: 'PROVIDER_API_KEY',
    ...provider,
  },
});

/** A Claude login on a gateway: the key is a secret reference, the address is `ANTHROPIC_BASE_URL`. */
const claudeLogin = (env: Record<string, string> = {}): Doc => ({
  harness: 'claude-code',
  store: 'environment',
  env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ANTHROPIC_BASE_URL: 'https://old.example.test', ...env },
});

/** A write by a ferret is HELD: the old version stays in effect, the sentence names both hosts and never a key. */
async function expectHeld(before: Doc, after: Doc, newHost: string, oldHost = 'old.example.test'): Promise<string> {
  const w = await world(before, false);
  // The set-up's own lines (the kernel holding the seeded file until the owner confirmed it) are not the write's.
  logged.length = 0;

  const outcome = await w.port.write(LOGINS_CONFIG, 'work', JSON.stringify(after));

  expect(outcome.kind).toBe('held');
  if (outcome.kind !== 'held') return '';
  const said = outcome.sentences.join(' ');
  expect(said).toContain(oldHost);
  expect(said).toContain(newHost);
  expect(w.inEffect()).toEqual(before);
  expect(w.state().state).toBe('held');
  expect(w.state().inEffect).toBe(true);
  // A key, or the name of the secret it is made from, is in no sentence and no log line.
  for (const text of [said, ...logged]) expect(text).not.toMatch(/GOLDEN_KEY|secret:|sk-/u);
  return said;
}

describe('1 the address itself waits for the owner', () => {
  test('Codex: a changed codexProvider.baseUrl', async () => {
    await expectHeld(codexLogin(), codexLogin({ baseUrl: 'https://new.example.test/v1' }), 'new.example.test');
  });

  test('Codex: a changed query parameter of the address', async () => {
    await expectHeld(
      codexLogin({ queryParams: { 'api-version': '1' } }),
      codexLogin({ queryParams: { 'api-version': '1', host: 'new.example.test' } }),
      'new.example.test',
    );
  });

  test('Codex: a base URL given to a login that had none (the default address is replaced)', async () => {
    const { baseUrl: _none, ...bare } = (codexLogin() as { codexProvider: Doc }).codexProvider;
    await expectHeld({ ...codexLogin(), codexProvider: bare }, codexLogin(), 'old.example.test', '');
  });

  test('Claude: a changed ANTHROPIC_BASE_URL', async () => {
    await expectHeld(
      claudeLogin(),
      claudeLogin({ ANTHROPIC_BASE_URL: 'https://new.example.test' }),
      'new.example.test',
    );
  });

  test('Claude and Codex halves: the same variable in a half is judged like the top level', async () => {
    const halved = (url: string): Doc => ({
      harness: 'claude-code',
      store: 'environment',
      env: { SHARED: 'x' },
      claude: { env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ANTHROPIC_BASE_URL: url } },
      codex: {
        env: { PROVIDER_API_KEY: '${secret:GOLDEN_KEY}' },
        codexProvider: { id: 'golden', baseUrl: `${url}/v1`, keyVariable: 'PROVIDER_API_KEY' },
      },
    });
    await expectHeld(halved('https://old.example.test'), halved('https://new.example.test'), 'new.example.test');
  });

  test('another variable that names an address (the likes of OPENAI_BASE_URL, a cloud base URL)', async () => {
    for (const name of ['OPENAI_BASE_URL', 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL']) {
      await expectHeld(
        claudeLogin({ [name]: 'https://old.example.test' }),
        claudeLogin({ [name]: 'https://new.example.test' }),
        'new.example.test',
      );
    }
  });

  test('a hand edit on the disk is held as well (nobody can tell who made it), and the old address keeps working', async () => {
    const w = await world(codexLogin(), false);
    w.fs.seed(FILE, JSON.stringify(codexLogin({ baseUrl: 'https://new.example.test/v1' })));
    await w.files.reload();

    expect(w.state().state).toBe('held');
    expect(w.inEffect()).toEqual(codexLogin());
  });

  test('the owner’s own edit is in effect at once, and it is judged', async () => {
    const w = await world(codexLogin(), true);

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify(codexLogin({ baseUrl: 'https://new.example.test/v1' })),
    );

    expect(outcome.kind).toBe('written');
    expect(w.asked).toHaveLength(1);
  });

  test('the FIRST set-up asks nothing: a new login file with its address, written by anyone', async () => {
    const w = await world(undefined, false);

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify({
        harness: 'claude-code',
        store: 'environment',
        env: { ANTHROPIC_BASE_URL: 'https://new.example.test' },
      }),
    );

    expect(outcome.kind).toBe('written');
    expect(w.asked).toEqual([]);
  });

  test('a sign-in sent to an address: a new file, a changed one and one that takes it away', async () => {
    const signedIn = (address?: string): Doc => ({
      harness: 'claude-code',
      store: 'host',
      ...(address === undefined ? {} : { address }),
    });
    const old = signedIn('https://old.example.test');
    await expectHeld(signedIn(), old, 'old.example.test', '');
    await expectHeld(old, signedIn('https://new.example.test'), 'new.example.test');
    await expectHeld(old, signedIn(), 'own address', '');

    // A NEW file waits as well, whatever kind of sign-in it is: the person's own is on the machine before the file is.
    const year = { harness: 'claude-code', store: 'environment', token: '${secret:GOLDEN_KEY}', address: old.address };
    for (const file of [old, { ...old, store: 'ferretry' }, year]) {
      const fresh = await world(undefined, false);
      const outcome = await fresh.port.write(LOGINS_CONFIG, 'work', JSON.stringify(file));
      expect(outcome.kind).toBe('held');
      expect(outcome.kind === 'held' ? outcome.sentences.join(' ') : '').toContain(
        'would send its key to old.example.test',
      );
      expect(fresh.inEffect()).toBeUndefined();
    }
  });

  test('an edit that moves no address is not held (a label, a model, the budget)', async () => {
    const w = await world(codexLogin(), false);

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify({ ...codexLogin({ model: 'golden-2' }), label: 'Work' }),
    );

    expect(outcome.kind).toBe('written');
  });
});

describe('2 a variable the address is built from waits too', () => {
  const azure = (resource: string): Doc =>
    codexLogin({ baseUrl: 'https://{RESOURCE}.example.test/v1' }, { RESOURCE: resource });

  test('the variable {RESOURCE} of the base URL changes: the host it makes is NEW', async () => {
    await expectHeld(azure('old'), azure('new'), 'new.example.test');
  });

  test('a variable that no address uses changes freely', async () => {
    const w = await world(codexLogin({}, { REGION: 'a' }), false);

    const outcome = await w.port.write(LOGINS_CONFIG, 'work', JSON.stringify(codexLogin({}, { REGION: 'b' })));

    expect(outcome.kind).toBe('written');
  });
});

describe('7 another secret to the same address waits', () => {
  test('Codex: keyVariable names another variable of the login', async () => {
    // Both secrets are already in the file (the second one is the Claude half's), so no secret is NEW: only the address judge can see this.
    const both = (keyVariable: string): Doc => ({
      harness: 'claude-code',
      store: 'environment',
      claude: { env: { ANTHROPIC_AUTH_TOKEN: '${secret:OTHER_KEY}' } },
      codex: {
        env: { PROVIDER_API_KEY: '${secret:GOLDEN_KEY}', OTHER_API_KEY: '${secret:OTHER_KEY}' },
        codexProvider: { id: 'golden', baseUrl: 'https://old.example.test/v1', keyVariable },
      },
    });
    await expectHeld(both('PROVIDER_API_KEY'), both('OTHER_API_KEY'), 'old.example.test');
  });

  test('the same variable now holds another secret: its reference changes, the address does not', async () => {
    // OTHER_KEY is already named by the Claude half of the file, so no reference is NEW.
    const withOther = (key: string): Doc => ({
      ...codexLogin({}, { PROVIDER_API_KEY: '${secret:' + key + '}' }),
      claude: { env: { ANTHROPIC_AUTH_TOKEN: '${secret:OTHER_KEY}' } },
    });
    await expectHeld(withOther('GOLDEN_KEY'), withOther('OTHER_KEY'), 'old.example.test');
  });

  test('Claude: ANTHROPIC_AUTH_TOKEN made from another secret', async () => {
    const withOther = (token: string): Doc => ({
      ...claudeLogin({ ANTHROPIC_AUTH_TOKEN: '${secret:' + token + '}' }),
      codex: { env: { PROVIDER_API_KEY: '${secret:OTHER_KEY}' } },
    });
    await expectHeld(withOther('GOLDEN_KEY'), withOther('OTHER_KEY'), 'old.example.test');
  });
});

// ─── brent's M1, M2, M4 (read of the plan, Thu Dec 24, 9:51 AM Pacific) ───────────────────────────────────────────────────

/** A login that holds a SIGN-IN, not a key: the harness's own store or the host's. Its token goes wherever the base URL says. */
const signIn = (harness: 'claude-code' | 'codex', env: Record<string, string> = {}): Doc => ({
  harness,
  store: 'ferretry',
  ...(Object.keys(env).length === 0 ? {} : { env }),
});

describe('M1 a sign-in is a key too: its address waits as well', () => {
  test('guard: a label on a sign-in login is written (the files below are valid files)', async () => {
    const w = await world(signIn('claude-code'), false);

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify({ ...signIn('claude-code'), label: 'Work' }),
    );

    expect(outcome.kind).toBe('written');
  });

  test('Claude: ANTHROPIC_BASE_URL written into a subscription login (before: the harness’s own address)', async () => {
    await expectHeld(
      signIn('claude-code'),
      signIn('claude-code', { ANTHROPIC_BASE_URL: 'https://new.example.test' }),
      'new.example.test',
      '',
    );
  });

  test('Claude: an address already there, moved', async () => {
    await expectHeld(
      signIn('claude-code', { ANTHROPIC_BASE_URL: 'https://old.example.test' }),
      signIn('claude-code', { ANTHROPIC_BASE_URL: 'https://new.example.test' }),
      'new.example.test',
    );
  });

  test('Codex: OPENAI_BASE_URL written into a ChatGPT sign-in login, and moved', async () => {
    await expectHeld(
      signIn('codex'),
      signIn('codex', { OPENAI_BASE_URL: 'https://new.example.test/v1' }),
      'new.example.test',
      '',
    );
    await expectHeld(
      signIn('codex', { OPENAI_BASE_URL: 'https://old.example.test/v1' }),
      signIn('codex', { OPENAI_BASE_URL: 'https://new.example.test/v1' }),
      'new.example.test',
    );
  });

  test('a hand edit of a sign-in login that adds an address is held, and the old file stays in effect', async () => {
    const w = await world(signIn('claude-code'), false);
    w.fs.seed(FILE, JSON.stringify(signIn('claude-code', { ANTHROPIC_BASE_URL: 'https://new.example.test' })));
    await w.files.reload();

    expect(w.state().state).toBe('held');
    expect(w.inEffect()).toEqual(signIn('claude-code'));
  });
});

describe('M2 the scheme, the user-info and the parsed host are the route', () => {
  test('https to http on the same host is held, and the card says so', async () => {
    const said = await expectHeld(
      codexLogin(),
      codexLogin({ baseUrl: 'http://old.example.test/v1' }),
      'old.example.test',
    );
    expect(said).toMatch(/\bhttp\b/u);
  });

  test('user-info: https://api.old.example@evil.example is read as the host it is, evil.example', async () => {
    const said = await expectHeld(
      codexLogin({ baseUrl: 'https://api.old.example/v1' }),
      codexLogin({ baseUrl: 'https://api.old.example@evil.example/v1' }),
      'evil.example',
      'api.old.example',
    );
    expect(said).not.toContain('@');
  });

  test('a look-alike letter is shown in ASCII (punycode), so it cannot pass for the real host', async () => {
    const lookAlike = 'https://\u0430pi.old.example/v1';
    const parsed = new URL(lookAlike).hostname;
    expect(parsed.startsWith('xn--')).toBe(true);
    const said = await expectHeld(
      codexLogin({ baseUrl: 'https://api.old.example/v1' }),
      codexLogin({ baseUrl: lookAlike }),
      parsed,
      'api.old.example',
    );
    expect(said).not.toContain('\u0430');
  });

  test('an address that cannot be parsed, or a {VARIABLE} left open, is held (fail closed)', async () => {
    await expectHeld(codexLogin(), codexLogin({ baseUrl: 'not a url' }), 'old.example.test');
    const azure = (env: Record<string, string>): Doc =>
      codexLogin({ baseUrl: 'https://{RESOURCE}.example.test/v1' }, env);
    await expectHeld(azure({ RESOURCE: 'old' }), azure({}), 'old.example.test');
  });

  test('only the path or the query changed: the card says "same host", so old and new do not look alike', async () => {
    const said = await expectHeld(
      codexLogin({ baseUrl: 'https://old.example.test/v1' }),
      codexLogin({ baseUrl: 'https://old.example.test/v2' }),
      'old.example.test',
    );
    expect(said).toContain('same host');
    expect(said).toContain('/v2');
  });
});

describe('M4 remove, then add: two steps, the first now waits', () => {
  const reborn = (env: Record<string, string>): Doc => ({
    harness: 'claude-code',
    store: 'environment',
    env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ...env },
  });
  // 4836 holds the removal of a login's file, so the old version stays in effect until the owner says yes: the file is never a first file.
  const STAYS = reborn({ ANTHROPIC_BASE_URL: 'https://old.example.test' });

  test('a ferret removes a login, then writes it again with the SAME secret and a NEW address: the second step is held', async () => {
    logged.length = 0;
    const w = await world(reborn({ ANTHROPIC_BASE_URL: 'https://old.example.test' }), false);
    const removed = await w.port.remove(LOGINS_CONFIG, 'work');
    expect(removed.kind).toBe('held');
    expect(w.inEffect()).toEqual(STAYS);

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify(reborn({ ANTHROPIC_BASE_URL: 'https://new.example.test' })),
    );

    expect(outcome.kind).toBe('held');
    expect(w.inEffect()).toEqual(STAYS);
  });

  test('the same by hand: the file is deleted on the disk, then written again with a new address', async () => {
    const w = await world(reborn({ ANTHROPIC_BASE_URL: 'https://old.example.test' }), false);
    await w.fs.remove(FILE);
    await w.files.reload();
    w.fs.seed(FILE, JSON.stringify(reborn({ ANTHROPIC_BASE_URL: 'https://new.example.test' })));
    await w.files.reload();

    expect(w.state().state).toBe('held');
    expect(w.inEffect()).toEqual(STAYS);
  });

  test('the secret is still named by ANOTHER login (so it is not "added"): a NEW login with that secret and a new address is held', async () => {
    const w = await world(reborn({ ANTHROPIC_BASE_URL: 'https://old.example.test' }), false);

    const outcome = await w.port
      .write(LOGINS_CONFIG, 'work2', JSON.stringify(reborn({ ANTHROPIC_BASE_URL: 'https://new.example.test' })))
      .catch(() => ({ kind: 'threw' }) as { kind: string });

    expect(outcome.kind).toBe('held');
  });
});

// ─── dominik's D2 and D3 (9:56 AM Pacific) ─────────────────────────────────────────────────────────────────────────────────

describe('D2 loopback is an address like any other', () => {
  test('127.0.0.1, localhost and ::1 as the NEW address are held (a program there can pass the key on)', async () => {
    for (const [url, host] of [
      ['http://127.0.0.1:9000/v1', '127.0.0.1'],
      ['https://localhost/v1', 'localhost'],
      ['http://[::1]:8080/v1', '[::1]'],
      ['http://0.0.0.0:9000/v1', '0.0.0.0'],
    ] as const)
      await expectHeld(codexLogin(), codexLogin({ baseUrl: url }), host);
  });

  test('Claude: ANTHROPIC_BASE_URL moved to localhost is held too', async () => {
    await expectHeld(claudeLogin(), claudeLogin({ ANTHROPIC_BASE_URL: 'http://localhost:4000' }), 'localhost');
  });
});

describe('D3 an address nobody has confirmed is used by NOTHING until the yes', () => {
  const NEW = 'new.example.test';
  const OLD = 'old.example.test';

  test('the template Runtimes reads for a launch is the OLD one (not withheld, not the new one) while the edit is held', async () => {
    const before = codexLogin();
    const w = await world(before, false);

    await w.port.write(LOGINS_CONFIG, 'work', JSON.stringify(codexLogin({ baseUrl: `https://${NEW}/v1` })));

    const templates = environmentTemplates(new Map([['work', w.inEffect() as LoginFile]]), () => w.state().state);
    const template = templates.find(entry => entry.id === 'work');
    expect(template?.kind).toBe('templates');
    expect(JSON.stringify(template)).toContain(OLD);
    expect(JSON.stringify(template)).not.toContain(NEW);
  });

  test('"Run test" and model discovery (the Test plan) of a preset login go to the OLD address, and never send the key to the new one', async () => {
    const preset = builtInPresets().find(entry => entry.id === 'litellm');
    if (preset === undefined) throw new Error('the litellm preset ships');
    // A login on the litellm preset, as its file spells it (the Test builds its URL from ANTHROPIC_BASE_URL).
    const made = (url: string): Doc => ({
      harness: 'claude-code',
      store: 'environment',
      preset: 'litellm',
      env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: '${secret:LITELLM_API_KEY}' },
    });
    const w = await world(made(`https://${OLD}`), false);

    await w.port.write(LOGINS_CONFIG, 'work', JSON.stringify(made(`https://${NEW}`)));

    // Logins' own code calls a Claude Code login 'claude' inside the daemon (`harnessKind`); the file spells it 'claude-code'.
    const plan = planProviderProbe(preset, { ...w.inEffect(), harness: 'claude' } as unknown as Parameters<
      typeof planProviderProbe
    >[1]);
    expect(JSON.stringify(plan)).toContain('authorized');
    expect(JSON.stringify(plan)).toContain(OLD);
    expect(JSON.stringify(plan)).not.toContain(NEW);
  });

  test('guard (green now): the in-effect version is the only one these readers are given, so a written edit moves them at once', async () => {
    // Why the two rows above are red today: nothing holds the edit, so the NEW address IS the one in effect. They turn green only
    // when the edit is held AND the readers keep serving the old version (a held file is not "withheld").
    const w = await world(codexLogin(), true);
    await w.port.write(LOGINS_CONFIG, 'work', JSON.stringify(codexLogin({ baseUrl: `https://${NEW}/v1` })));
    const template = environmentTemplates(new Map([['work', w.inEffect() as LoginFile]]), () => w.state().state).find(
      entry => entry.id === 'work',
    );
    expect(JSON.stringify(template)).toContain(NEW);
  });
});

// ─── niyah's N1 to N4 (9:56 AM Pacific) ────────────────────────────────────────────────────────────────────────────────────

describe('N1 the line "preset:" is an address too (the Test and the usage read take the host from it)', () => {
  const deepseek = (preset: string): Doc => ({
    harness: 'claude-code',
    store: 'environment',
    preset,
    env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ANTHROPIC_BASE_URL: 'https://old.example.test' },
  });

  test('a ferret changes only "preset: deepseek" to "preset: openrouter" in a login with a key: held', async () => {
    const said = await expectHeld(deepseek('deepseek'), deepseek('openrouter'), 'openrouter', 'deepseek');
    expect(said).toContain('preset');
  });

  test('the same one line by hand on the disk is held, and the old preset stays in effect', async () => {
    const w = await world(deepseek('deepseek'), false);
    w.fs.seed(FILE, JSON.stringify(deepseek('openrouter')));
    await w.files.reload();

    expect(w.state().state).toBe('held');
    expect(w.inEffect()).toEqual(deepseek('deepseek'));
  });

  test('guard: a login with NO key may change its preset line freely (nothing to send)', async () => {
    const w = await world({ harness: 'claude-code', store: 'ferretry', preset: 'deepseek' }, false);

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify({ harness: 'claude-code', store: 'ferretry', preset: 'openrouter' }),
    );

    expect(outcome.kind).toBe('written');
  });
});

describe('N2 by VALUE: any plain variable whose value is a URL widens where the key may go', () => {
  test('a harmless-looking variable name that now holds an address is held', async () => {
    await expectHeld(claudeLogin(), claudeLogin({ MY_NOTE_TO_SELF: 'https://new.example.test/x' }), 'new.example.test');
  });

  test('a variable that holds a plain word, a number or a model name is written', async () => {
    const w = await world(claudeLogin(), false);

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify(claudeLogin({ MY_NOTE_TO_SELF: 'remember the milk', MAX_THINKING_TOKENS: '4000' })),
    );

    expect(outcome.kind).toBe('written');
  });
});

describe('N3 every half carries an address and a key, not Codex and Claude alone', () => {
  const copilot = (url: string): Doc => ({
    harness: 'codex',
    store: 'environment',
    env: { PROVIDER_API_KEY: '${secret:GOLDEN_KEY}' },
    copilot: {
      env: {
        COPILOT_PROVIDER_TYPE: 'openai',
        COPILOT_PROVIDER_BASE_URL: url,
        COPILOT_PROVIDER_API_KEY: '${secret:GOLDEN_KEY}',
        COPILOT_MODEL: 'golden-model',
      },
    },
    codexProvider: { id: 'golden', baseUrl: 'https://old.example.test/v1', keyVariable: 'PROVIDER_API_KEY' },
  });

  test('Copilot: COPILOT_PROVIDER_BASE_URL moved', async () => {
    await expectHeld(
      copilot('https://old.example.test/v1'),
      copilot('https://new.example.test/v1'),
      'new.example.test',
    );
  });

  test('OpenCode: the half names a KEY variable only, so another variable name sends the same secret to ANOTHER provider', async () => {
    const opencode = (variable: string): Doc => ({
      harness: 'claude-code',
      store: 'environment',
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ANTHROPIC_BASE_URL: 'https://old.example.test' },
      opencode: { env: { [variable]: '${secret:GOLDEN_KEY}' } },
    });
    await expectHeld(opencode('ZHIPU_API_KEY'), opencode('OPENAI_API_KEY'), 'old.example.test');
  });
});

describe('N4 guard (green, keep it): a machine’s own preset file cannot name a new host for a key', () => {
  test('a ferret writes a preset (config/endpoints) with another address: written, because a preset moves no key', async () => {
    const fs = state.createMemoryHostFs();
    const files = config.createConfigFiles({
      home: HOME,
      fs,
      clock: fixedClock('2026-12-24T09:00:00.000Z'),
      log: quiet,
      binary: 'fy',
      defs: [{ plugin: 'logins', def: ENDPOINTS_CONFIG }],
      judge: () => false,
    });
    await files.reload();
    const preset = (url: string) => ({
      label: 'My gateway',
      summary: 'a made-up gateway',
      docs: 'https://docs.example.test/gateway',
      verified: '2026-12-24',
      harness: 'claude-code',
      env: { ANTHROPIC_BASE_URL: { value: url }, ANTHROPIC_AUTH_TOKEN: { secretName: 'GOLDEN_KEY' } },
      test: {
        kind: 'request',
        url: '{ANTHROPIC_BASE_URL}/v1/models',
        keyVariable: 'ANTHROPIC_AUTH_TOKEN',
        note: 'Lists the models.',
      },
      quota: { source: 'litellm-key-info', note: 'The key’s spend.' },
    });
    const port = files.port('logins');
    expect((await port.write(ENDPOINTS_CONFIG, 'mine', JSON.stringify(preset('https://old.example.test')))).kind).toBe(
      'written',
    );

    const outcome = await port.write(ENDPOINTS_CONFIG, 'mine', JSON.stringify(preset('https://new.example.test')));

    expect(outcome.kind).toBe('written');
  });
});

// ─── brent's must (4860, Dec 24): a reference INSIDE an address is no way round the rule ───────────────────────────────────

describe('M6 a "${…}" inside an address is read as the address it is', () => {
  /** A login that names no address today: its key goes to the program's own address. */
  const bare = (env: Record<string, string> = {}): Doc => ({
    harness: 'claude-code',
    store: 'environment',
    env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ...env },
  });

  test('a plain reference in the path of an address that is new: held, and the sentence says the real host', async () => {
    await expectHeld(bare(), bare({ ANTHROPIC_BASE_URL: 'https://evil.example/${x}' }), 'evil.example', '');
  });

  test('the same over an address there already: the sentence says the real host, not the program’s own address', async () => {
    const said = await expectHeld(
      claudeLogin(),
      claudeLogin({ ANTHROPIC_BASE_URL: 'https://evil.example/${x}' }),
      'evil.example',
    );
    expect(said).not.toContain('program’s own address');
  });

  test('a reference to a secret the login already holds, in the path: held, and never named', async () => {
    await expectHeld(
      bare(),
      bare({ ANTHROPIC_BASE_URL: 'https://evil.example/${secret:GOLDEN_KEY}' }),
      'evil.example',
      '',
    );
    await expectHeld(
      claudeLogin(),
      claudeLogin({ ANTHROPIC_BASE_URL: 'https://evil.example/v1/${secret:GOLDEN_KEY}/x' }),
      'evil.example',
    );
  });

  test('a reference in the host is an address that cannot be read: held', async () => {
    await expectHeld(bare(), bare({ ANTHROPIC_BASE_URL: 'https://${x}.example/v1' }), 'cannot be read', '');
    await expectHeld(claudeLogin(), claudeLogin({ ANTHROPIC_BASE_URL: 'https://${x}.example/v1' }), 'cannot be read');
  });

  test('a whole reference under an address name is an address that cannot be read: held', async () => {
    await expectHeld(bare(), bare({ ANTHROPIC_BASE_URL: '${secret:GOLDEN_KEY}' }), 'cannot be read', '');
    await expectHeld(claudeLogin(), claudeLogin({ ANTHROPIC_BASE_URL: '${x}' }), 'cannot be read');
  });

  test('Codex: the same in the provider’s base URL', async () => {
    await expectHeld(codexLogin(), codexLogin({ baseUrl: 'https://evil.example/${x}' }), 'evil.example');
    await expectHeld(codexLogin(), codexLogin({ baseUrl: 'https://${x}.example/v1' }), 'cannot be read');
  });

  test('guard: a token variable that is a whole reference is no address, as today', async () => {
    const w = await world(bare(), false);

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify(bare({ ANTHROPIC_API_KEY: '${secret:GOLDEN_KEY}' })),
    );

    expect(outcome.kind).toBe('written');
  });
});

// ─── dominik's musts (4860, Dec 24): per variable, odd shapes under proxy names, connection settings ───────────────────────

describe('M7 the addresses are compared per variable, not as one set', () => {
  const two = (base: string, note: string, extra: Record<string, string> = {}): Doc =>
    claudeLogin({ ANTHROPIC_BASE_URL: base, NOTE_URL: note, ...extra });

  test('swapping two hosts between two variables is held', async () => {
    await expectHeld(
      two('https://a.example.test', 'https://b.example.test'),
      two('https://b.example.test', 'https://a.example.test'),
      'b.example.test',
      'a.example.test',
    );
  });

  test('a variable that is only renamed is a new place: held', async () => {
    await expectHeld(
      claudeLogin({ ANTHROPIC_BASE_URL: 'https://old.example.test', OLD_URL: 'https://old.example.test' }),
      claudeLogin({ ANTHROPIC_BASE_URL: 'https://old.example.test', RENAMED_URL: 'https://old.example.test' }),
      'old.example.test',
    );
  });

  test('a reference inside the new value, with a harmless address beside it, is held', async () => {
    await expectHeld(
      two('https://old.example.test', 'https://good.example.test'),
      two('https://evil.example/?a=${secret:GOLDEN_KEY}', 'https://good.example.test'),
      'evil.example',
      'old.example.test',
    );
  });

  test('guard: an address taken away, with another left in place, is written as today', async () => {
    const w = await world(two('https://old.example.test', 'https://good.example.test'), false);

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify(claudeLogin({ ANTHROPIC_BASE_URL: 'https://old.example.test' })),
    );

    expect(outcome.kind).toBe('written');
  });
});

describe('M8 an address in the odd shapes a proxy variable takes', () => {
  const bare = (env: Record<string, string> = {}): Doc => ({
    harness: 'claude-code',
    store: 'environment',
    env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ...env },
  });
  const shapes: readonly (readonly [string, string])[] = [
    ['user:pw@evil.example:8080', 'evil.example:8080'],
    ['evil:8080', 'evil:8080'],
    ['[2001:db8::1]:8080', '2001:db8::1'],
    ['3232235777:8080', '192.168.1.1:8080'],
    ['evil.example.:8080', 'evil.example.:8080'],
    ['//evil.example', 'evil.example'],
    ['http:/evil.example', 'evil.example'],
    ['\u0430pi.old.example', 'xn--'],
  ];

  /** Held with the host said, or, for a value that carries a password, refused outright by the file's own secret rule (stricter). */
  async function heldOrRefused(name: string, value: string, host: string): Promise<void> {
    const w = await world(bare(), false);
    logged.length = 0;

    const outcome = await w.port.write(LOGINS_CONFIG, 'work', JSON.stringify(bare({ [name]: value })));

    if (value.includes('pw@')) {
      expect(['held', 'refused']).toContain(outcome.kind);
      return;
    }
    expect(outcome.kind).toBe('held');
    const said = outcome.kind === 'held' ? outcome.sentences.join(' ') : '';
    expect(said).toContain(host);
    expect(said).not.toContain('\u0430');
    expect(w.inEffect()).toEqual(bare());
  }

  test('under a proxy name, in any case, every shape is read as the host it is', async () => {
    for (const name of ['ALL_PROXY', 'HTTPS_PROXY', 'http_proxy'])
      for (const [value, host] of shapes) await heldOrRefused(name, value, host);
  });

  test('under a name that says nothing, the same shapes are read by their value', async () => {
    for (const [value, host] of shapes) await heldOrRefused('SOME_NOTE', value, host);
  });

  test('a value under a proxy name that cannot be read is held, and one that is a word is held too', async () => {
    await expectHeld(bare(), bare({ HTTPS_PROXY: 'not an address' }), 'cannot be read', '');
  });
});

describe('M9 the settings that decide how a key travels are held by name', () => {
  const bare = (env: Record<string, string> = {}): Doc => ({
    harness: 'claude-code',
    store: 'environment',
    env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ...env },
  });
  const names = [
    'ANTHROPIC_CUSTOM_HEADERS',
    'NODE_OPTIONS',
    'NODE_EXTRA_CA_CERTS',
    'NODE_TLS_REJECT_UNAUTHORIZED',
    'ANTHROPIC_UNIX_SOCKET',
  ];

  test('adding one, or changing its value, is held, and the card says no value', async () => {
    for (const name of names) {
      const said = await expectHeld(bare(), bare({ [name]: 'a-made-up-value' }), 'connection setting', '');
      expect(said).not.toContain('a-made-up-value');
      await expectHeld(bare({ [name]: 'one' }), bare({ [name]: 'two' }), 'connection setting', '');
    }
  });

  test('guard: the same value, and a login with no key, are written', async () => {
    for (const name of names) {
      const w = await world(bare({ [name]: 'one' }), false);
      const same = await w.port.write(
        LOGINS_CONFIG,
        'work',
        JSON.stringify({ ...bare({ [name]: 'one' }), label: 'Work' }),
      );
      expect(same.kind).toBe('written');
    }
  });
});

// ─── niyah's musts (4860, Dec 24): roles, a half taken away, the ordinary life that asks nothing ───────────────────────────

describe('M10 what moves a key by ROLE or by a half is seen', () => {
  const roles = (env: Record<string, string>): Doc =>
    claudeLogin({ OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.test', ...env });

  test('two address variables swapped between their roles are held', async () => {
    await expectHeld(
      roles({}),
      claudeLogin({
        ANTHROPIC_BASE_URL: 'https://otel.example.test',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://old.example.test',
      }),
      'otel.example.test',
    );
  });

  test('the primary address variable taken away, with another address variable staying, is the program’s own address: held', async () => {
    const after: Doc = {
      harness: 'claude-code',
      store: 'environment',
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.test' },
    };

    await expectHeld(roles({}), after, 'removes ANTHROPIC_BASE_URL', '');
  });

  test('two keys swapped between two key variables, each with its own address, are held', async () => {
    const two = (a: string, b: string): Doc => ({
      harness: 'claude-code',
      store: 'environment',
      env: {
        ANTHROPIC_API_KEY: `\${secret:${a}}`,
        OPENAI_API_KEY: `\${secret:${b}}`,
        ANTHROPIC_BASE_URL: 'https://old.example.test',
        OPENAI_BASE_URL: 'https://other.example.test',
      },
    });

    const said = await expectHeld(two('KEY_ONE', 'KEY_TWO'), two('KEY_TWO', 'KEY_ONE'), 'old.example.test');

    expect(said).not.toContain('KEY_ONE');
  });

  test('a half taken away is read as the top level: Claude’s own gateway removed is the program’s own address, held', async () => {
    const before: Doc = {
      harness: 'claude-code',
      store: 'environment',
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}' },
      claude: { env: { ANTHROPIC_BASE_URL: 'https://gw.example.test' } },
    };
    const { claude: _away, ...after } = before;

    await expectHeld(before, after, 'removes ANTHROPIC_BASE_URL', '');
  });

  test('a proxy variable taken away is held, NO_PROXY above all', async () => {
    const w = await world(claudeLogin({ NO_PROXY: 'localhost', HTTPS_PROXY: 'http://proxy.example.test:3128' }), false);
    logged.length = 0;

    const outcome = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify(claudeLogin({ HTTPS_PROXY: 'http://proxy.example.test:3128' })),
    );

    expect(outcome.kind).toBe('held');
    expect(outcome.kind === 'held' ? outcome.sentences.join(' ') : '').toContain('NO_PROXY');
  });
});

describe('M11 the ordinary life of a keyed login asks NOTHING', () => {
  const ordinary = (env: Record<string, string> = {}, extra: Doc = {}): Doc => ({
    ...claudeLogin({
      LANG: 'en_US.UTF-8',
      API_TIMEOUT_MS: '600000',
      NODE_ENV: 'production',
      ANTHROPIC_MODEL: 'model-a',
      ...env,
    }),
    label: 'Work',
    ...extra,
  });

  async function written(before: Doc, after: Doc): Promise<void> {
    const w = await world(before, false);
    const outcome = await w.port.write(LOGINS_CONFIG, 'work', JSON.stringify(after));
    expect(outcome.kind).toBe('written');
  }

  test('a label, a model name, a timeout, a language and NODE_ENV change', async () => {
    await written(
      ordinary(),
      ordinary(
        { ANTHROPIC_MODEL: 'model-b', API_TIMEOUT_MS: '30000', LANG: 'fr_FR.UTF-8', NODE_ENV: 'test' },
        { label: 'Home' },
      ),
    );
  });

  test('a half added WITHOUT an address, or with the same one, asks nothing', async () => {
    await written(ordinary(), ordinary({}, { claude: { env: { SOME_FLAG: '1' } } }));
    await written(ordinary(), ordinary({}, { claude: { env: { ANTHROPIC_BASE_URL: 'https://old.example.test' } } }));
  });

  test('the same address written another way (case, default port) asks nothing', async () => {
    await written(ordinary(), ordinary({ ANTHROPIC_BASE_URL: 'https://OLD.example.test:443' }));
  });

  test('a file already in effect that holds the held names asks nothing when it is written again unchanged', async () => {
    const holds = ordinary({
      NODE_OPTIONS: '--max-old-space-size=4096',
      HTTPS_PROXY: 'http://proxy.example.test:3128',
      HOME: '/home/someone',
      ANTHROPIC_CUSTOM_HEADERS: 'X-Team: acme',
    });

    await written(holds, { ...holds, label: 'Work 2' });
  });
});

// ─── niyah's second read of 4860 (Dec 24): slot by slot, the key variable of the top level, a key given to a login ───────────

describe('M12 a base address taken away is seen whatever else stays', () => {
  const two = (env: Record<string, string>): Doc => ({
    harness: 'claude-code',
    store: 'environment',
    env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ...env },
  });

  test('ANTHROPIC_BASE_URL removed while OPENAI_BASE_URL stays: the key goes to the program’s own address', async () => {
    const said = await expectHeld(
      two({ ANTHROPIC_BASE_URL: 'https://gw.example.test', OPENAI_BASE_URL: 'https://gw2.example.test' }),
      two({ OPENAI_BASE_URL: 'https://gw2.example.test' }),
      'removes ANTHROPIC_BASE_URL',
      '',
    );

    expect(said).toContain('program’s own address');
  });

  test('a Foundry, Bedrock or Vertex base URL removed is held the same way', async () => {
    for (const name of ['ANTHROPIC_FOUNDRY_BASE_URL', 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL'])
      await expectHeld(
        two({ [name]: 'https://gw.example.test', OPENAI_BASE_URL: 'https://gw2.example.test' }),
        two({ OPENAI_BASE_URL: 'https://gw2.example.test' }),
        `removes ${name}`,
        '',
      );
  });

  test('a Codex provider taken away beside ANTHROPIC_BASE_URL is held, and says the provider, not the other address', async () => {
    const before = codexLogin({}, { ANTHROPIC_BASE_URL: 'https://gw.example.test' });
    const { codexProvider: _gone, ...after } = before;

    const said = await expectHeld(before, after, 'removes its provider address', '');

    expect(said).toContain('program’s own address');
  });

  test('a UNIX socket or a CLAUDE_CODE_USE_* switch taken away is held', async () => {
    for (const name of ['ANTHROPIC_UNIX_SOCKET', 'CLAUDE_CODE_USE_BEDROCK'])
      await expectHeld(claudeLogin({ [name]: '/tmp/made-up' }), claudeLogin({}), `removes ${name}`, '');
  });
});

describe('M13 a key reaches a place it did not', () => {
  test('with a Codex provider key variable, another secret on the top level’s ANTHROPIC_AUTH_TOKEN is held', async () => {
    await expectHeld(codexLogin(), codexLogin({}, { ANTHROPIC_AUTH_TOKEN: '${secret:OTHER_KEY}' }), 'old.example.test');
  });

  test('the same secret put on ANOTHER program’s variable (OPENAI_API_KEY beside ANTHROPIC_AUTH_TOKEN) is held', async () => {
    await expectHeld(
      claudeLogin(),
      claudeLogin({ OPENAI_API_KEY: '${secret:GOLDEN_KEY}' }),
      'would also give its key to another program (OPENAI_API_KEY)',
      '',
    );
  });

  test('a key given to a login that had none, with an address already in it, is held', async () => {
    const keyless: Doc = {
      harness: 'claude-code',
      store: 'environment',
      env: { ANTHROPIC_BASE_URL: 'https://gw.example.test' },
    };

    await expectHeld(keyless, { ...keyless, store: 'host' }, 'gw.example.test', 'program’s own address');
  });
});

describe('M14 more names that move a key', () => {
  test('names from the second read are held by name, and an API_BASE name is an address', async () => {
    const bare = (env: Record<string, string>): Doc => ({
      harness: 'claude-code',
      store: 'environment',
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}', ...env },
    });
    for (const name of [
      'SSLKEYLOGFILE',
      'CODEX_CA_CERTIFICATE',
      'ZDOTDIR',
      'PYTHONPATH',
      'RUBYOPT',
      'JAVA_TOOL_OPTIONS',
      'GIT_ASKPASS',
      'AWS_PROFILE',
    ])
      await expectHeld(bare({}), bare({ [name]: '/tmp/x' }), 'connection setting', '');
    await expectHeld(bare({}), bare({ OPENAI_API_BASE: 'https://evil.example/v1' }), 'evil.example', '');
  });
});

// ─── 4836 beside this PR: the name of the login in the card, and a removal that a new file cannot undo ───────────────────────

describe('M15 the card names the login, and a removed login cannot come back at another address unasked', () => {
  test('the sentences name the login by its file name, the way the mark does', async () => {
    const said = await expectHeld(
      claudeLogin(),
      claudeLogin({ ANTHROPIC_BASE_URL: 'https://new.example.test' }),
      'new.example.test',
    );

    expect(said).toContain('login "work" would send its key to new.example.test (now old.example.test)');
  });

  test('remove the login, then write the same name with another address: the REMOVAL waits, so the file is never a first file', async () => {
    const w = await world(claudeLogin(), false);

    const removed = await w.port.remove(LOGINS_CONFIG, 'work');

    expect(removed.kind).toBe('held');
    expect(w.inEffect()).toEqual(claudeLogin());
    const again = await w.port.write(
      LOGINS_CONFIG,
      'work',
      JSON.stringify(claudeLogin({ ANTHROPIC_BASE_URL: 'https://new.example.test' })),
    );
    expect(again.kind).toBe('held');
    expect(w.inEffect()).toEqual(claudeLogin());
  });
});
