import { describe, expect, test } from 'bun:test';
import { cannotBeAllowed, heldForAgentsSentences } from '../../../../../core/kernel/host/config/held-for-agents.ts';
import { budgetOnlyLowered, loginFileAgentHeld } from '../../../contract/agent-hold.ts';
import type { LoginFile } from '../../../contract/index.ts';

/**
 * A FERRET'S CHANGE OF A LOGIN WAITS FOR THE OWNER: the rule of `config/logins/<id>.yaml`. Made-up values only. Every key
 * waits except `label` and a LOWER `budget`; a changed address is said with the whole old and the whole new value.
 */
const OLD = 'http://127.0.0.1:41001';
const NEW = 'http://127.0.0.1:41002';

const login = (more: Partial<LoginFile> = {}): LoginFile =>
  ({
    harness: 'claude-code',
    store: 'environment',
    env: { ANTHROPIC_BASE_URL: OLD, ANTHROPIC_AUTH_TOKEN: '${secret:MADE_UP}' },
    ...more,
  }) as LoginFile;
const env = (value: Record<string, string>): LoginFile => login({ env: value });

/** What the owner reads, after the kernel's own masking, for a change from `before` to `after`. */
const card = (before: LoginFile | undefined, after: LoginFile | undefined): readonly string[] =>
  heldForAgentsSentences({ heldForAgents: loginFileAgentHeld }, 'logins/made-up.yaml', before, after);

describe("a ferret's change of a login", () => {
  test('a changed address waits and the card shows the whole old and the whole new address and the key by its name', () => {
    const [sentence] = card(login(), env({ ANTHROPIC_BASE_URL: NEW, ANTHROPIC_AUTH_TOKEN: '${secret:MADE_UP}' }));
    expect(sentence).toContain(OLD);
    expect(sentence).toContain(NEW);
    expect(sentence).toContain('ANTHROPIC_BASE_URL');
    expect(cannotBeAllowed(sentence as string)).toBe(false);
  });

  for (const [name, after] of [
    ['a variable that runs code', env({ ANTHROPIC_BASE_URL: OLD, NODE_OPTIONS: '--made-up' })],
    ['a changed search path', env({ ANTHROPIC_BASE_URL: OLD, PATH: '/made-up/bin' })],
    ['a proxy', env({ ANTHROPIC_BASE_URL: OLD, HTTPS_PROXY: 'http://127.0.0.1:9' })],
    [
      'another secret behind the same variable',
      env({ ANTHROPIC_BASE_URL: OLD, ANTHROPIC_AUTH_TOKEN: '${secret:OTHER}' }),
    ],
    ['a variable taken out', env({ ANTHROPIC_BASE_URL: OLD })],
    ['the model provider of Codex (its base address)', login({ codexProvider: { id: 'made-up', baseUrl: NEW } })],
    ['a half of the login', login({ claude: { env: { ANTHROPIC_BASE_URL: NEW } } as LoginFile['claude'] })],
    ['a preset', login({ preset: 'custom-gateway' })],
    ['a cloud credential', login({ cloudCredential: 'azure-cli' })],
    ['the store', login({ store: 'host' })],
    ['a token reference', login({ token: '${secret:OTHER}' } as Partial<LoginFile>)],
    ['switching the login off', login({ disabled: { reason: 'made up' } } as Partial<LoginFile>)],
    ['the mark for automatic moves', login({ allowAutoMove: true } as Partial<LoginFile>)],
  ] as const) {
    test(`${name} waits`, () => {
      expect(loginFileAgentHeld(login(), after).length).toBe(1);
    });
  }

  test('a key that no rule knows waits (an unknown key is never harmless)', () => {
    expect(loginFileAgentHeld(login(), { ...login(), madeUpKey: 'x' } as unknown as LoginFile).length).toBe(1);
  });

  test('a new login waits, a deleted one waits, a repeated text is nothing', () => {
    expect(loginFileAgentHeld(undefined, login()).length).toBe(1);
    expect(loginFileAgentHeld(login(), undefined).length).toBe(1);
    expect(loginFileAgentHeld(login(), login())).toEqual([]);
    expect(loginFileAgentHeld(undefined, undefined)).toEqual([]);
  });

  test('the label passes; a lower budget passes; a raised, added or removed one waits', () => {
    const budgeted = login({ budget: { daily: { trigger: 5, hard: 10 } } } as Partial<LoginFile>);
    expect(loginFileAgentHeld(login(), login({ label: 'made-up name' }))).toEqual([]);
    expect(
      loginFileAgentHeld(budgeted, login({ budget: { daily: { trigger: 4, hard: 9 } } } as Partial<LoginFile>)),
    ).toEqual([]);
    expect(
      loginFileAgentHeld(budgeted, login({ budget: { daily: { trigger: 6, hard: 10 } } } as Partial<LoginFile>)).length,
    ).toBe(1);
    expect(loginFileAgentHeld(login(), budgeted).length).toBe(1);
    expect(loginFileAgentHeld(budgeted, login()).length).toBe(1);
    expect(
      loginFileAgentHeld(budgeted, login({ budget: { weekly: { trigger: 1, hard: 2 } } } as Partial<LoginFile>)).length,
    ).toBe(1);
  });

  test('a change of the label beside a change of the address still waits, and the card is about the address', () => {
    const [sentence] = card(login(), { ...env({ ANTHROPIC_BASE_URL: NEW }), label: 'made-up name' } as LoginFile);
    expect(sentence).toContain(NEW);
  });

  test('a lowered budget is only ever lowered', () => {
    expect(budgetOnlyLowered({ daily: { trigger: 5, hard: 10 } }, { daily: { trigger: 5, hard: 10 } })).toBe(true);
    expect(budgetOnlyLowered({ daily: { trigger: 5, hard: 10 } }, { daily: { trigger: 5 } })).toBe(false);
    expect(budgetOnlyLowered(undefined, { daily: { trigger: 1, hard: 1 } })).toBe(false);
    expect(budgetOnlyLowered({ daily: { trigger: 5, hard: 10 } }, undefined)).toBe(false);
    expect(budgetOnlyLowered('5', '4')).toBe(false);
  });

  test('words too long to show whole have no Allow (asked of cannotBeAllowed, never of a phrase)', () => {
    const long = `${NEW}/${'a'.repeat(2500)}`;
    const [sentence] = card(login(), env({ ANTHROPIC_BASE_URL: long }));
    expect(cannotBeAllowed(sentence as string)).toBe(true);
  });

  test('a changed secret name stands on the card by its name, whole, old and new', () => {
    const [sentence] = card(login(), env({ ANTHROPIC_BASE_URL: OLD, ANTHROPIC_AUTH_TOKEN: '${secret:OTHER}' }));
    expect(sentence).toContain('${secret:MADE_UP}');
    expect(sentence).toContain('${secret:OTHER}');
  });

  test('a value that looks like a key in an address is never on the card', () => {
    const FAKE = 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const [sentence] = card(login(), env({ ANTHROPIC_BASE_URL: `${NEW}/?api_key=${FAKE}` }));
    expect(sentence).not.toContain(FAKE);
    // The kernel alone judges "no Allow" for a sentence that hides a value (jenica's rule of 4663, merged at its final sha).
  });

  // A word-like value (no look of a key) under a key-like NAME: the name decides, so the value is on no card, as the NEW value and
  // as the OLD one (a ferret that changes one letter of such a variable must not get the owner's old value back in its answer).
  const WORD = 'kettle-sofa';
  for (const [where, make] of [
    ['env', (value: string) => env({ ANTHROPIC_BASE_URL: OLD, MY_TOKEN: value })],
    ['env of a half', (value: string) => login({ claude: { env: { MY_API_KEY: value } } as LoginFile['claude'] })],
    [
      'a query parameter of the Codex provider',
      (value: string) => login({ codexProvider: { id: 'made-up', baseUrl: OLD, queryParams: { api_key: value } } }),
    ],
  ] as const) {
    test(`a word-like value under a key-like name in ${where} is on no card, new or old`, () => {
      const sentences = [
        ...card(make(WORD), make('other-word')),
        ...card(make('other-word'), make(WORD)),
        ...card(make(WORD), undefined),
        ...card(undefined, make(WORD)),
      ];
      expect(sentences.length).toBeGreaterThan(0);
      for (const sentence of sentences) {
        expect(sentence).not.toContain(WORD);
        expect(sentence).not.toContain('other-word');
      }
    });
  }
});
