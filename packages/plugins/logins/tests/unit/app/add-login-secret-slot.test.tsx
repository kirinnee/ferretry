import { afterEach, describe, expect, it } from 'bun:test';
import { AddLoginPanel } from '../../../app/features/add-login-panel.tsx';
import { isSecretReference, keyTextIssue } from '../../../app/lib/secret-slot.ts';
import type { ProviderPresetView } from '../../../contract/index.ts';
import { loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { typeInto } from './support/typing.ts';

// The full preset form's secret slot holds a `${secret:NAME}` reference ONLY. A pasted KEY goes in its own key field (one per
// Vault name, an uncontrolled password input): the key goes to the Vault under that name and the login holds the reference.
// Nothing on screen, in the page's HTML or in a login request repeats the key — not before the press, not after a refusal.

const RAW = 'SENTINEL-sk-or-v1-0123456789abcdef0123456789abcdef';
const LIST = 'GET /v1/logins';
const GRANTS = 'GET /v1/grants';
const STAGE = 'POST /v1/logins/changes';
const APPLY = 'POST /v1/logins/changes/:changeId/apply';
const HELD = 'GET /v1/secrets';
const FILE = 'POST /v1/secrets';
const NONE_HELD = { v: 1, health: 'ready', secrets: [], references: [] };
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const staged = {
  id: 'chg1',
  change: { kind: 'login.add', id: 'claude-zai-glm', harness: 'claude-code' },
  summary: 'Add claude-zai-glm.',
  consequences: [],
  expiresAt: '2026-11-17T00:10:00.000Z',
  state: 'pending',
};

// A model the person must type (nothing fills it in), so the tile opens the full form straight away.
const NEEDY: ProviderPresetView = {
  id: 'zai-glm',
  label: 'GLM / Z.ai',
  harness: 'claude-code',
  summary: 'Claude Code on GLM.',
  docs: 'https://docs.example.test',
  origin: 'built-in',
  variables: [
    {
      name: 'ANTHROPIC_MODEL',
      kind: 'plain',
      required: true,
      allowEmpty: false,
      harnesses: ['claude-code'],
    },
    {
      name: 'ANTHROPIC_AUTH_TOKEN',
      kind: 'secret',
      secret: 'ZAI_API_KEY',
      required: true,
      allowEmpty: false,
      harnesses: ['claude-code'],
    },
  ],
  models: [],
  test: { available: true, spends: 'nothing', note: 'Free.' },
  quota: { source: 'none', note: 'n/a' },
  unverified: [],
  verified: '2026-10-16',
  offered: { available: true },
  halves: [{ harness: 'claude-code', offered: { available: true }, models: [] }],
} as ProviderPresetView;

const until = async (shown: () => boolean, what: string): Promise<void> => {
  for (let elapsed = 0; elapsed < 2_000 && !shown(); elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!shown()) throw new Error(`never shown: ${what}`);
};

const press = async (element: Element | null, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  await until(() => !(target as HTMLButtonElement).disabled, `${what} to be enabled`);
  await interact(() => target.click());
};

const openForm = async (
  calls: Call[],
  held: unknown = NONE_HELD,
  preset: ProviderPresetView = NEEDY,
  filed: unknown = { name: 'ZAI_API_KEY' },
) => {
  const client = scripted(
    {
      'GET /v1/logins/presets': { presets: [preset] },
      [LIST]: loginList(),
      [GRANTS]: OPEN,
      [HELD]: held,
      [FILE]: filed,
      [STAGE]: staged,
      [APPLY]: { outcome: 'applied' },
    },
    calls,
  );
  const view = await mount(<AddLoginPanel client={client} />);
  const c = view.container;
  await until(() => c.querySelector('[data-provider-tile="zai-glm"]') !== null, 'the tile');
  await press(c.querySelector('[data-provider-tile="zai-glm"]'), 'GLM / Z.ai');
  const field = (name: string) =>
    must(
      Array.from(c.querySelectorAll<HTMLLabelElement>('[data-add-login-form="zai-glm"] label'))
        .find(label => label.querySelector('span')?.textContent === name)
        ?.querySelector('input') ?? null,
      name,
    );
  return { view, c, field };
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('what a secret slot accepts', () => {
  it('takes empty and a well-formed reference, and nothing else', () => {
    expect(isSecretReference('ANTHROPIC_AUTH_TOKEN', '')).toBe(true);
    expect(isSecretReference('ANTHROPIC_AUTH_TOKEN', '${secret:ZAI_API_KEY}')).toBe(true);
    expect(isSecretReference('ANTHROPIC_AUTH_TOKEN', 'Bearer ${secret:ZAI_API_KEY}')).toBe(true);
    expect(isSecretReference('ANTHROPIC_AUTH_TOKEN', RAW)).toBe(false);
    expect(isSecretReference('ANTHROPIC_AUTH_TOKEN', 'ZAI_API_KEY')).toBe(false);
    expect(isSecretReference('ANTHROPIC_AUTH_TOKEN', '${secret:lower_case}')).toBe(false);
    expect(isSecretReference('ANTHROPIC_AUTH_TOKEN', `${RAW} \${secret:ZAI_API_KEY}`)).toBe(false);
  });
});

/** The page goes to the background: the secret fields empty themselves (secret-field.tsx). */
const sendToBackground = async (): Promise<void> => {
  await interact(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
};

const keyField = (c: HTMLElement, name = 'ZAI_API_KEY'): HTMLInputElement =>
  must(c.querySelector<HTMLInputElement>(`[data-add-login-key="${name}"] input`), `the key field of ${name}`);

/** Types a key the way a person does: into the uncontrolled field's own value (no React state, no attribute). */
const paste = async (input: HTMLInputElement, text: string): Promise<void> => {
  await interact(() => {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('the full form’s secret slot', () => {
  it('takes a key with a space around it, none with a space in it, and the whole header a preset of their own asks for', () => {
    const held = new Set<string>();
    expect(keyTextIssue(` ${RAW}\n`, held)).toBeUndefined();
    for (const text of [`${RAW} ${RAW}`, `${RAW}\n${RAW}`, `Bearer\t${RAW}`]) {
      expect(keyTextIssue(text, held)).toBe('There is a space or a line break in it. Paste the key alone.');
      expect(keyTextIssue(text, held, true)).toBeUndefined();
    }
  });

  it('files a pasted key in the Vault under the slot’s name, and the login holds the reference only', async () => {
    const calls: Call[] = [];
    const { view, c, field } = await openForm(calls);
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    const slot = field('ANTHROPIC_AUTH_TOKEN');
    expect(slot.type).toBe('text');
    expect(slot.value).toBe('${secret:ZAI_API_KEY}');
    const key = keyField(c);
    expect(key.type).toBe('password');
    await paste(key, RAW);
    // BEFORE the press: the page's own HTML holds no copy of the key, and the slot still holds the reference.
    expect(c.innerHTML).not.toContain(RAW);
    expect(slot.value).toBe('${secret:ZAI_API_KEY}');
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => calls.some(call => call.route === STAGE), 'the staging request');
    expect(calls.filter(call => call.route === FILE).map(call => call.body)).toEqual([
      { name: 'ZAI_API_KEY', value: RAW, onlyNew: true },
    ]);
    expect(calls.find(call => call.route === STAGE)?.body).toMatchObject({
      env: { ANTHROPIC_MODEL: 'glm-5.4', ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' },
    });
    expect(JSON.stringify(calls.filter(call => call.route !== FILE))).not.toContain(RAW);
    expect(c.innerHTML).not.toContain(RAW);
    expect(c.textContent).not.toContain(RAW);
    await view.unmount();
  });

  it('keeps the key out of the page after a refused save, and in its field only', async () => {
    const calls: Call[] = [];
    const { view, c, field } = await openForm(calls, new Error('the secret store cannot be read'));
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    await paste(keyField(c), RAW);
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => c.querySelector('[data-change-refusal]') !== null, 'the refusal');
    expect(calls.filter(call => call.route === FILE)).toHaveLength(0);
    expect(c.innerHTML).not.toContain(RAW);
    expect(c.textContent).not.toContain(RAW);
    expect(keyField(c).value).toBe(RAW);
    await view.unmount();
  });

  it('refuses a slot that holds a key or a mistyped reference, and files nothing', async () => {
    for (const wrong of [RAW, 'ZAI_API_KEY', '${secret:lower_case}']) {
      const calls: Call[] = [];
      const { view, c, field } = await openForm(calls);
      await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
      const slot = field('ANTHROPIC_AUTH_TOKEN');
      await typeInto(slot, wrong);
      // Anything that is no reference is drawn as dots.
      expect(slot.type).toBe('password');
      await press(c.querySelector('[data-change-submit]'), 'Add');
      await until(() => c.querySelector('[data-change-refusal]') !== null, 'the refusal');
      expect(c.querySelector('[data-change-refusal]')?.textContent).toContain('paste it in the key field');
      expect(calls.filter(call => call.route === FILE || call.route === STAGE)).toHaveLength(0);
      // The slot goes back to its reference at once: the page holds no copy of what was typed, in its HTML or its field.
      expect(field('ANTHROPIC_AUTH_TOKEN').value).toBe('${secret:ZAI_API_KEY}');
      expect(field('ANTHROPIC_AUTH_TOKEN').type).toBe('text');
      // No field of the page carries it (its name stands in labels, so the check is on a value attribute).
      expect(c.innerHTML).not.toContain(`value="${wrong}"`);
      if (wrong === RAW) expect(c.innerHTML).not.toContain(RAW);
      await view.unmount();
    }
  });

  it('refuses a pasted key that is a reference or the name of a saved secret, and replaces nothing', async () => {
    const held = {
      v: 1,
      health: 'ready',
      secrets: [{ name: 'ZAI_API_KEY', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }],
      references: [],
    };
    for (const wrong of ['ZAI_API_KEY', '${secret:lower_case}', 'made-up-words for-a-key']) {
      const calls: Call[] = [];
      const { view, c, field } = await openForm(calls, held);
      await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
      await paste(keyField(c), wrong);
      await press(c.querySelector('[data-change-submit]'), 'Add');
      await until(() => c.querySelector('[data-change-refusal]') !== null, 'the refusal');
      expect(c.querySelector('[data-add-login-held]')).toBeNull();
      expect(calls.filter(call => call.route === FILE || call.route === STAGE)).toHaveLength(0);
      await view.unmount();
    }
  });

  it('asks once when the Vault already holds that name, and files nothing before the answer', async () => {
    const calls: Call[] = [];
    const held = {
      v: 1,
      health: 'ready',
      secrets: [{ name: 'ZAI_API_KEY', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }],
      references: [],
    };
    const { view, c, field } = await openForm(calls, held);
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    await paste(keyField(c), RAW);
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => c.querySelector('[data-add-login-held]') !== null, 'the question');
    expect(calls.filter(call => call.route === FILE)).toHaveLength(0);
    expect(c.innerHTML).not.toContain(RAW);
    await press(c.querySelector('[data-add-login-keep]'), 'keep');
    await until(() => calls.some(call => call.route === STAGE), 'the staging request');
    expect(calls.filter(call => call.route === FILE)).toHaveLength(0);
    expect(calls.find(call => call.route === STAGE)?.body).toMatchObject({
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' },
    });
    expect(JSON.stringify(calls)).not.toContain(RAW);
    await view.unmount();
  });

  it('replaces the key that is there only when the person says so, then holds no copy', async () => {
    const calls: Call[] = [];
    const held = {
      v: 1,
      health: 'ready',
      secrets: [{ name: 'ZAI_API_KEY', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }],
      references: [],
    };
    const { view, c, field } = await openForm(calls, held);
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    await paste(keyField(c), RAW);
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => c.querySelector('[data-add-login-held]') !== null, 'the question');
    await press(c.querySelector('[data-add-login-replace]'), 'replace');
    await until(() => calls.some(call => call.route === STAGE), 'the staging request');
    expect(calls.filter(call => call.route === FILE).map(call => call.body)).toEqual([
      { name: 'ZAI_API_KEY', value: RAW },
    ]);
    expect(c.innerHTML).not.toContain(RAW);
    await view.unmount();
  });

  it('says the field was emptied, and files and adds nothing, when the page was in the background during the question', async () => {
    const calls: Call[] = [];
    const held = {
      v: 1,
      health: 'ready',
      secrets: [{ name: 'ZAI_API_KEY', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }],
      references: [],
    };
    const { view, c, field } = await openForm(calls, held);
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    await paste(keyField(c), RAW);
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => c.querySelector('[data-add-login-held]') !== null, 'the question');
    await sendToBackground();
    expect(keyField(c).value).toBe('');
    await press(c.querySelector('[data-add-login-replace]'), 'replace');
    await until(() => c.querySelector('[data-change-refusal]') !== null, 'the sentence');
    expect(c.querySelector('[data-change-refusal]')?.textContent).toContain(
      'The key field was emptied while this page was in the background. Paste the key again.',
    );
    expect(c.querySelector('[data-add-login-held]')).toBeNull();
    expect(calls.filter(call => call.route === FILE || call.route === STAGE)).toHaveLength(0);
    await view.unmount();
  });

  it('asks again when the name was taken in the same moment by another device', async () => {
    const calls: Call[] = [];
    const taken = Object.assign(new Error('exists'), { status: 409, code: 'secret_exists' });
    const { view, c, field } = await openForm(calls, NONE_HELD, NEEDY, taken);
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    await paste(keyField(c), RAW);
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => c.querySelector('[data-add-login-held]') !== null, 'the question');
    expect(calls.some(call => call.route === STAGE)).toBe(false);
    expect(c.innerHTML).not.toContain(RAW);
    await view.unmount();
  });

  it('gives the key of an endpoint of their own a name of its own instead of asking', async () => {
    const calls: Call[] = [];
    const held = {
      v: 1,
      health: 'ready',
      secrets: [{ name: 'ZAI_API_KEY', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }],
      references: [],
    };
    const own = {
      ...NEEDY,
      variables: [
        {
          name: 'ANTHROPIC_BASE_URL',
          kind: 'plain',
          required: true,
          allowEmpty: false,
          description: 'the address',
          harnesses: ['claude-code'],
        },
        { name: 'ANTHROPIC_MODEL', kind: 'plain', required: true, allowEmpty: false, harnesses: ['claude-code'] },
        ...NEEDY.variables.filter(variable => variable.kind === 'secret'),
      ],
    } as ProviderPresetView;
    const { view, c, field } = await openForm(calls, held, own);
    await typeInto(field('ANTHROPIC_BASE_URL'), 'https://gw.example.test');
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    await paste(keyField(c), RAW);
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => calls.some(call => call.route === STAGE), 'the staging request');
    expect(c.querySelector('[data-add-login-held]')).toBeNull();
    expect(calls.filter(call => call.route === FILE).map(call => call.body)).toEqual([
      { name: 'ZAI_API_KEY_2', value: RAW, onlyNew: true },
    ]);
    expect(calls.find(call => call.route === STAGE)?.body).toMatchObject({
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY_2}' },
    });
    await view.unmount();
  });

  it('takes the next free name for an endpoint of their own when the name is taken in the same moment', async () => {
    const calls: Call[] = [];
    let first = true;
    const taken = Object.assign(new Error('exists'), { status: 409, code: 'secret_exists' });
    const own = {
      ...NEEDY,
      variables: [
        {
          name: 'ANTHROPIC_BASE_URL',
          kind: 'plain',
          required: true,
          allowEmpty: false,
          description: 'the address',
          harnesses: ['claude-code'],
        },
        { name: 'ANTHROPIC_MODEL', kind: 'plain', required: true, allowEmpty: false, harnesses: ['claude-code'] },
        ...NEEDY.variables.filter(variable => variable.kind === 'secret'),
      ],
    } as ProviderPresetView;
    const answer = () => {
      if (!first) return { name: 'ZAI_API_KEY_2' };
      first = false;
      return taken;
    };
    const { view, c, field } = await openForm(calls, NONE_HELD, own, answer);
    await typeInto(field('ANTHROPIC_BASE_URL'), 'https://gw.example.test');
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    await paste(keyField(c), RAW);
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => calls.some(call => call.route === STAGE), 'the staging request');
    expect(c.querySelector('[data-add-login-held]')).toBeNull();
    expect(calls.filter(call => call.route === FILE).map(call => (call.body as { name: string }).name)).toEqual([
      'ZAI_API_KEY',
      'ZAI_API_KEY_2',
    ]);
    expect(calls.find(call => call.route === STAGE)?.body).toMatchObject({
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY_2}' },
    });
    await view.unmount();
  });

  it('sends a valid reference unchanged, as text', async () => {
    const calls: Call[] = [];
    const { view, c, field } = await openForm(calls);
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    const slot = field('ANTHROPIC_AUTH_TOKEN');
    await typeInto(slot, '${secret:WORK_KEY}');
    expect(slot.type).toBe('text');
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => calls.some(call => call.route === STAGE), 'the staging request');
    expect(calls.find(call => call.route === STAGE)?.body).toMatchObject({
      kind: 'login.add',
      store: 'environment',
      preset: 'zai-glm',
      env: { ANTHROPIC_MODEL: 'glm-5.4', ANTHROPIC_AUTH_TOKEN: '${secret:WORK_KEY}' },
    });
    await view.unmount();
  });
});

describe('another address than the maker’s own', () => {
  const BOTH_TOOLS = {
    ...NEEDY,
    variables: [
      {
        name: 'ANTHROPIC_BASE_URL',
        kind: 'plain',
        value: 'https://api.z.ai/api/anthropic',
        required: true,
        allowEmpty: false,
        harnesses: ['claude-code'],
      },
      {
        name: 'OPENAI_BASE_URL',
        kind: 'plain',
        value: 'https://api.z.ai/api/v1',
        required: true,
        allowEmpty: false,
        harnesses: ['codex'],
      },
      { name: 'ANTHROPIC_MODEL', kind: 'plain', required: true, allowEmpty: false, harnesses: ['claude-code'] },
      {
        name: 'ZAI_KEY_CLAUDE',
        kind: 'secret',
        secret: 'ZAI_API_KEY',
        required: true,
        allowEmpty: false,
        harnesses: ['claude-code'],
      },
      {
        name: 'ZAI_KEY_CODEX',
        kind: 'secret',
        secret: 'ZAI_API_KEY',
        required: true,
        allowEmpty: false,
        harnesses: ['codex'],
      },
    ],
    halves: [
      { harness: 'claude-code', offered: { available: true }, models: [] },
      { harness: 'codex', offered: { available: true }, models: [] },
    ],
  } as ProviderPresetView;

  it('makes the login for the one tool the address belongs to, and one line says so', async () => {
    const calls: Call[] = [];
    const { view, c, field } = await openForm(calls, NONE_HELD, BOTH_TOOLS);
    expect(c.querySelector('[data-add-login-another-address]')).toBeNull();
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    await typeInto(field('ANTHROPIC_BASE_URL'), 'https://proxy.example.test/anthropic');
    await until(() => c.querySelector('[data-add-login-another-address]') !== null, 'the line');
    expect(c.querySelector('[data-add-login-another-address]')?.textContent).toBe(
      'Another address: this login works with Claude Code only.',
    );
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => calls.some(call => call.route === STAGE), 'the staging request');
    const body = calls.find(call => call.route === STAGE)?.body as { halves: string[]; env: Record<string, string> };
    expect(body.halves).toEqual(['claude-code']);
    expect(Object.keys(body.env).sort()).toEqual(['ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'ZAI_KEY_CLAUDE']);
    await view.unmount();
  });

  it('keeps every half while every address is the maker’s own', async () => {
    const calls: Call[] = [];
    const { view, c, field } = await openForm(calls, NONE_HELD, BOTH_TOOLS);
    await typeInto(field('ANTHROPIC_MODEL'), 'glm-5.4');
    await press(c.querySelector('[data-change-submit]'), 'Add');
    await until(() => calls.some(call => call.route === STAGE), 'the staging request');
    expect(calls.find(call => call.route === STAGE)?.body).not.toHaveProperty('halves');
    await view.unmount();
  });
});
