import { afterEach, describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyLabel, QuickKeyForm, quickKeyFields } from '../../../app/features/quick-key-form.tsx';
import type { ProviderPresetView } from '../../../contract/index.ts';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../../contract/testing/index.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { typeInto } from './support/typing.ts';

/** The variable that names the key in the quick form (the full form has none). */
const keyOf = (preset: ProviderPresetView) => quickKeyFields(preset)?.key;

// One key field for every maker: several secret variables filed under the SAME Vault name are ONE key. The presets here
// are the REAL ones (the wire view of the shipped catalog), so a maker added tomorrow is held to the same rows.

const KEY = 'SENTINEL-sk-one-key-made-up';
const LIST = 'GET /v1/logins';
const GRANTS = 'GET /v1/grants';
const STAGE = 'POST /v1/logins/changes';
const APPLY = 'POST /v1/logins/changes/:changeId/apply';
const HELD = 'GET /v1/secrets';
const FILE = 'POST /v1/secrets';
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const NONE_HELD = { v: 1, health: 'ready', secrets: [], references: [] };
const staged = {
  id: 'chg1',
  change: { kind: 'login.add', id: 'x', harness: 'claude-code' },
  summary: 'Add x.',
  consequences: [],
  expiresAt: '2026-11-17T00:10:00.000Z',
  state: 'pending',
};

const PRESETS: readonly ProviderPresetView[] = REAL_PROVIDER_PRESET_CATALOG.presets;
const preset = (id: string): ProviderPresetView =>
  must(
    PRESETS.find(candidate => candidate.id === id),
    id,
  );
const nameOf = (variable: ProviderPresetView['variables'][number]): string => variable.secret ?? variable.name;

const until = async (shown: () => boolean, what: string): Promise<void> => {
  for (let elapsed = 0; elapsed < 2_000 && !shown(); elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!shown()) throw new Error(`never shown: ${what}`);
};

/** The environment the staged login carries. */
const stagedEnv = (calls: readonly Call[]): Record<string, string> =>
  (
    must(
      calls.find(call => call.route === STAGE),
      'the staged login',
    ).body as { env: Record<string, string> }
  ).env;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('which makers get the one key field', () => {
  it('reads the real catalog: the same number of makers as the shipped endpoint files', () => {
    const files = readdirSync(join(import.meta.dir, '../../../daemon/data/endpoints')).filter(name =>
      name.endsWith('.yaml'),
    );
    expect(PRESETS).toHaveLength(files.length);
  });

  // The rule, row by row over EVERY real maker (no list by hand): one Vault name for all its secrets = one field.
  for (const maker of PRESETS) {
    const names = new Set(maker.variables.filter(variable => variable.kind === 'secret').map(nameOf));
    // A value only the person knows keeps the full form, except the address of their own endpoint.
    const typed = maker.variables.some(
      variable =>
        variable.kind === 'plain' &&
        variable.required &&
        !variable.allowEmpty &&
        (variable.value ?? '').trim() === '' &&
        !/(BASE_URL|_RESOURCE)$/u.test(variable.name),
    );
    const one = names.size === 1 && maker.cloudCredential === undefined && !typed;
    it(`${maker.id}: ${one ? 'one field for the key' : 'the full form'} (${[...names].join(', ') || 'no secret'})`, () => {
      expect(keyOf(maker) !== undefined).toBe(one);
    });
  }

  it('the makers Kirin named are all one field, and the endpoints of their own are an address and a key', () => {
    for (const id of ['custom-gateway', 'litellm', 'azure-openai', 'microsoft-foundry-api-key'])
      expect(quickKeyFields(preset(id))?.addresses.length, id).toBe(1);
    for (const id of ['vercel-ai-gateway', 'minimax', 'zai-glm'])
      expect(quickKeyFields(preset(id))?.addresses, id).toEqual([]);
    for (const id of ['minimax', 'deepseek', 'kimi', 'openrouter', 'zai-glm', 'qwen-coding-plan', 'mistral'])
      expect(keyOf(preset(id)), id).toBeDefined();
  });

  it('two different secret names stay the full form', () => {
    const base = preset('minimax');
    const second = {
      name: 'OTHER_KEY',
      kind: 'secret',
      secret: 'OTHER',
      required: true,
      allowEmpty: false,
      harnesses: ['codex'],
    };
    expect(keyOf({ ...base, variables: [...base.variables, second] } as ProviderPresetView)).toBeUndefined();
  });
});

describe('the one key reaches every variable', () => {
  const mountMaker = async (maker: ProviderPresetView, calls: Call[], added: string[], spenderTool: boolean) => {
    const client = scripted(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [HELD]: NONE_HELD,
        [FILE]: { name: 'MINIMAX_API_KEY' },
        [STAGE]: staged,
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    return mount(
      <QuickKeyForm
        client={client}
        preset={maker}
        variable={must(keyOf(maker), 'the key')}
        onAdded={id => added.push(id)}
        onCancel={() => undefined}
        onMore={() => undefined}
        {...(spenderTool ? { lock: 'ferretry-free', spenderTool } : {})}
      />,
    );
  };

  it('MiniMax on a tool that spends every half: one field, one filing, a reference for both variables', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    const view = await mountMaker(preset('minimax'), calls, added, true);
    const c = view.container;
    expect(c.querySelectorAll('input')).toHaveLength(1);
    expect(c.textContent).not.toContain('ANTHROPIC_API_KEY');
    expect(c.querySelector('label')?.textContent).toStartWith('Paste your MiniMax key');
    await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => added.length > 0, 'the login to be added');
    expect(calls.filter(call => call.route === FILE).map(call => call.body)).toEqual([
      { name: 'MINIMAX_API_KEY', value: KEY, onlyNew: true },
    ]);
    const env = stagedEnv(calls);
    expect(env.ANTHROPIC_API_KEY).toBe(`\${secret:MINIMAX_API_KEY}`);
    expect(env.MINIMAX_API_KEY).toBe(`\${secret:MINIMAX_API_KEY}`);
    expect(env.ANTHROPIC_BASE_URL).toBe('https://api.minimax.io/anthropic');
    // The key is in no login call, no tree, no field.
    expect(JSON.stringify(calls.filter(call => call.route !== FILE))).not.toContain(KEY);
    expect(c.outerHTML).not.toContain(KEY);
    await view.unmount();
  });

  it('OpenRouter keeps its deliberately empty ANTHROPIC_API_KEY: that is no key and no field', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    const view = await mountMaker(preset('openrouter'), calls, added, true);
    const c = view.container;
    expect(c.querySelectorAll('input')).toHaveLength(1);
    await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => added.length > 0, 'the login to be added');
    const env = stagedEnv(calls);
    expect(env.ANTHROPIC_API_KEY).toBe('');
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(`\${secret:OPENROUTER_API_KEY}`);
    expect(env.OPENROUTER_API_KEY).toBe(`\${secret:OPENROUTER_API_KEY}`);
    await view.unmount();
  });

  it('a name the Vault holds is asked once, and nothing is filed before the answer', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [HELD]: {
          v: 1,
          health: 'ready',
          secrets: [
            { name: 'MINIMAX_API_KEY', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' },
          ],
          references: [],
        },
        [FILE]: { name: 'MINIMAX_API_KEY' },
        [STAGE]: staged,
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    const maker = preset('minimax');
    const view = await mount(
      <QuickKeyForm
        client={client}
        preset={maker}
        variable={must(keyOf(maker), 'the key')}
        onAdded={() => undefined}
        onCancel={() => undefined}
        onMore={() => undefined}
        lock="ferretry-free"
        spenderTool
      />,
    );
    const c = view.container;
    await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => c.querySelector('[data-quick-key-held="MINIMAX_API_KEY"]') !== null, 'the question');
    expect(c.querySelectorAll('[data-quick-key-held]')).toHaveLength(1);
    expect(calls.filter(call => call.route === FILE)).toHaveLength(0);
    await view.unmount();
  });
});

describe('an endpoint of their own: an Address and a Key, and nothing else', () => {
  const mountOwn = async (
    maker: ProviderPresetView,
    held: readonly string[],
    calls: Call[],
    added: string[],
    answers: { readonly filed?: unknown; readonly stage?: unknown } = {},
  ) => {
    const client = scripted(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [HELD]: {
          v: 1,
          health: 'ready',
          secrets: held.map(name => ({
            name,
            createdAt: '2026-11-01T00:00:00.000Z',
            updatedAt: '2026-11-01T00:00:00.000Z',
          })),
          references: [],
        },
        [FILE]: answers.filed ?? { name: 'x' },
        [STAGE]: answers.stage ?? staged,
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    const fields = must(quickKeyFields(maker), 'the fields');
    return mount(
      <QuickKeyForm
        client={client}
        preset={maker}
        variable={fields.key}
        addresses={fields.addresses}
        onAdded={id => added.push(id)}
        onCancel={() => undefined}
        onMore={() => undefined}
      />,
    );
  };
  const typeAddress = async (view: { container: HTMLElement }, text: string): Promise<void> =>
    typeInto(
      must(view.container.querySelector<HTMLInputElement>('[data-quick-key-address] input'), 'the address'),
      text,
    );

  it('the custom gateway: two fields, Add waits for the address, the model is not asked, no variable name is drawn', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    const view = await mountOwn(preset('custom-gateway'), [], calls, added);
    const c = view.container;
    expect(c.querySelectorAll('input')).toHaveLength(2);
    expect(c.textContent).toContain('Address');
    expect(c.textContent).not.toMatch(/ANTHROPIC_|GATEWAY_API_KEY|\$\{secret/u);
    await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
    expect((c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled).toBe(true);
    await typeAddress(view, 'https://gw.example.test');
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => added.length > 0, 'the login to be added');
    const env = stagedEnv(calls);
    expect(env.ANTHROPIC_BASE_URL).toBe('https://gw.example.test');
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(`\${secret:GATEWAY_API_KEY}`);
    expect(env.ANTHROPIC_API_KEY).toBe('');
    expect(env).not.toHaveProperty('ANTHROPIC_MODEL');
    expect(JSON.stringify(calls.filter(call => call.route !== FILE))).not.toContain(KEY);
    await view.unmount();
  });

  it('a second gateway gets a Vault name of its own, with no question', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    const view = await mountOwn(preset('custom-gateway'), ['GATEWAY_API_KEY'], calls, added);
    const c = view.container;
    await typeAddress(view, 'https://gw2.example.test');
    await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => added.length > 0, 'the login to be added');
    expect(c.querySelector('[data-quick-key-held]')).toBeNull();
    expect(calls.filter(call => call.route === FILE).map(call => call.body)).toEqual([
      { name: 'GATEWAY_API_KEY_2', value: KEY, onlyNew: true },
    ]);
    expect(stagedEnv(calls).ANTHROPIC_AUTH_TOKEN).toBe(`\${secret:GATEWAY_API_KEY_2}`);
    await view.unmount();
  });

  it('lets the person put the address right after a refused add, and files the key only once', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    let refuse = true;
    const view = await mountOwn(preset('custom-gateway'), [], calls, added, {
      stage: () => (refuse ? new Error('refused for now') : staged),
    });
    const c = view.container;
    await typeAddress(view, 'https://gw.example.test/?key=oops');
    await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => c.querySelector('[data-change-refusal]') !== null, 'the refusal');
    const address = must(c.querySelector<HTMLInputElement>('[data-quick-key-address] input'), 'the address');
    expect(address.disabled).toBe(false);
    refuse = false;
    await typeAddress(view, 'https://gw.example.test');
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add again');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => added.length > 0, 'the login to be added');
    expect(calls.filter(call => call.route === FILE)).toHaveLength(1);
    const last = must(calls.filter(call => call.route === STAGE).at(-1), 'the last staged login');
    expect((last.body as { env: Record<string, string> }).env.ANTHROPIC_BASE_URL).toBe('https://gw.example.test');
    await view.unmount();
  });

  it('takes the next free name when another device took the name in the same moment, with no question', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    let first = true;
    const view = await mountOwn(preset('custom-gateway'), [], calls, added, {
      filed: () => {
        if (!first) return { name: 'GATEWAY_API_KEY_2' };
        first = false;
        return Object.assign(new Error('exists'), { status: 409, code: 'secret_exists' });
      },
    });
    const c = view.container;
    await typeAddress(view, 'https://gw.example.test');
    await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => added.length > 0, 'the login to be added');
    expect(c.querySelector('[data-quick-key-held]')).toBeNull();
    expect(calls.filter(call => call.route === FILE).map(call => (call.body as { name: string }).name)).toEqual([
      'GATEWAY_API_KEY',
      'GATEWAY_API_KEY_2',
    ]);
    expect(stagedEnv(calls).ANTHROPIC_AUTH_TOKEN).toBe(`\${secret:GATEWAY_API_KEY_2}`);
    await view.unmount();
  });

  it('refuses a key that is a reference or the name of a saved secret, and files and replaces nothing', async () => {
    for (const wrong of ['GATEWAY_API_KEY', '${secret:lower_case}']) {
      const calls: Call[] = [];
      const added: string[] = [];
      const view = await mountOwn(preset('custom-gateway'), ['GATEWAY_API_KEY'], calls, added);
      const c = view.container;
      await typeAddress(view, 'https://gw.example.test');
      await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), wrong);
      await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
      await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
      await until(() => c.querySelector('[data-change-refusal]') !== null, 'the refusal');
      expect(calls.filter(call => call.route === FILE || call.route === STAGE)).toHaveLength(0);
      expect(added).toHaveLength(0);
      await view.unmount();
    }
  });

  it('LiteLLM shows its own address as the start of the field, and Azure asks for a resource name', async () => {
    const view = await mountOwn(preset('litellm'), [], [], []);
    expect(
      must(view.container.querySelector<HTMLInputElement>('[data-quick-key-address] input'), 'the address').value,
    ).toBe('http://localhost:4000');
    await view.unmount();
    const azure = await mountOwn(preset('azure-openai'), [], [], []);
    expect(azure.container.textContent).toContain('Resource name');
    expect(azure.container.querySelectorAll('input')).toHaveLength(2);
    await azure.unmount();
  });
});

describe('the field’s words', () => {
  for (const maker of PRESETS)
    it(`${maker.id}: the word key or token once, no brackets`, () => {
      const said = keyLabel(maker.label);
      expect(said, maker.id).toStartWith('Paste your ');
      expect(said, maker.id).not.toMatch(/\b(key|token)\s+(key|token)\b|[()]/iu);
      expect(said, maker.id).toMatch(/\b(key|token)$/iu);
    });

  it('keeps the maker’s own word', () => {
    expect(keyLabel('OpenAI API key')).toBe('Paste your OpenAI API key');
    expect(keyLabel('GitHub Copilot token')).toBe('Paste your GitHub Copilot token');
    expect(keyLabel('MiniMax (Token Plan)')).toBe('Paste your MiniMax key');
    expect(keyLabel('Amazon Bedrock (API key)')).toBe('Paste your Amazon Bedrock API key');
  });
});

describe('with no tool chosen: one key, one login, every half', () => {
  for (const id of ['minimax', 'deepseek', 'kimi', 'openrouter'])
    it(`${id}: one input, no choice, both names in one login, no halves sent`, async () => {
      const maker = preset(id);
      const calls: Call[] = [];
      const added: string[] = [];
      const client = scripted(
        {
          [LIST]: loginList(login()),
          [GRANTS]: OPEN,
          [HELD]: NONE_HELD,
          [FILE]: { name: 'x' },
          [STAGE]: staged,
          [APPLY]: { outcome: 'applied' },
        },
        calls,
      );
      const view = await mount(
        <QuickKeyForm
          client={client}
          preset={maker}
          variable={must(keyOf(maker), 'the key')}
          onAdded={i => added.push(i)}
          onCancel={() => undefined}
          onMore={() => undefined}
        />,
      );
      const c = view.container;
      expect(c.querySelectorAll('input')).toHaveLength(1);
      expect(c.querySelector('input[type="radio"]')).toBeNull();
      await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
      await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
      await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
      await until(() => added.length > 0, 'the login to be added');
      const body = calls.find(call => call.route === STAGE)?.body as { env: Record<string, string> };
      expect(body).not.toHaveProperty('halves');
      const secrets = maker.variables.filter(variable => variable.kind === 'secret').map(variable => variable.name);
      expect(secrets.length).toBeGreaterThan(1);
      for (const name of secrets) expect(body.env[name], name).toStartWith('${secret:');
      await view.unmount();
    });

  it('locked to Claude Code: only its own name and its own half, as today', async () => {
    const maker = preset('minimax');
    const calls: Call[] = [];
    const added: string[] = [];
    const client = scripted(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [HELD]: NONE_HELD,
        [FILE]: { name: 'x' },
        [STAGE]: staged,
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    const view = await mount(
      <QuickKeyForm
        client={client}
        preset={maker}
        variable={must(keyOf(maker), 'the key')}
        lock="claude-code"
        onAdded={i => added.push(i)}
        onCancel={() => undefined}
        onMore={() => undefined}
      />,
    );
    const c = view.container;
    await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => added.length > 0, 'the login to be added');
    const body = calls.find(call => call.route === STAGE)?.body as { halves: string[]; env: Record<string, string> };
    expect(body.halves).toEqual(['claude-code']);
    expect(Object.keys(body.env).sort()).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL']);
    await view.unmount();
  });
});

describe('a page speaks of the key, never of a tool', () => {
  it('no shipped summary names Claude Code or Codex', () => {
    const dir = join(import.meta.dir, '../../../daemon/data/endpoints');
    for (const file of readdirSync(dir).filter(name => name.endsWith('.yaml'))) {
      const parsed = Bun.YAML.parse(readFileSync(join(dir, file), 'utf8')) as { summary: string };
      expect(parsed.summary, file).not.toMatch(/Claude Code|Codex|OpenCode|Copilot CLI/u);
    }
  });
});
