import { describe, expect, it } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Logins } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { AddLoginPanel } from '../../app/features/add-login-panel.tsx';
import { type LoginFile, LoginsPort, type ProviderPresetCatalog } from '../../contract/index.ts';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../contract/testing/index.ts';
import { deriveLoginChange, type LoginChangeFacts } from '../../daemon/lib/changes/derive.ts';
import daemon from '../../daemon/index.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { login, loginList } from './cli/fakes.ts';
import { type Call, scripted } from './app/support/client.ts';
import { typeInto } from './app/support/typing.ts';
import { emptyVault } from '../support/fake-vault.ts';
import { interact, mount, must } from './support/dom.ts';

// THE KEY PAGE OF GITHUB COPILOT, ONE KEY FOR GLM: on keys:copilot a person takes GLM with ONE field, the page makes ONE
// login, and what the daemon then writes from exactly that request holds the Copilot half (so Copilot can start with it) and
// the OpenCode half (so OpenCode starts at its OWN address, with the one key and nothing of Z.ai's Anthropic address).

const KEY = 'SENTINEL-sk-glm-made-up';
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const CATALOG: ProviderPresetCatalog = {
  ...REAL_PROVIDER_PRESET_CATALOG,
  tools: [{ key: 'copilot', label: 'GitHub Copilot', accepts: ['api-key'] }],
};

const settle = async (): Promise<void> => {
  for (let elapsed = 0; elapsed < 300; elapsed += 10)
    await interact(() => new Promise(resolve => setImmediate(resolve)));
};
const until = async (shown: () => boolean, what: string): Promise<void> => {
  for (let elapsed = 0; elapsed < 3_000 && !shown(); elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!shown()) throw new Error(`never shown: ${what}`);
};

/** The request the one-key page sends for GLM on the Copilot page, and what it filed (for the row's own checks). */
const glmRequest = async (): Promise<{
  readonly body: Record<string, unknown>;
  readonly calls: readonly Call[];
  readonly tiles: readonly (string | null)[];
  readonly inputs: number;
}> => {
  const calls: Call[] = [];
  const client = scripted(
    {
      'GET /v1/logins/presets': CATALOG,
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
      'GET /v1/secrets': { v: 1, health: 'ready', secrets: [], references: [] },
      'POST /v1/secrets': { name: 'ZAI_API_KEY' },
      'POST /v1/logins/changes': {
        id: 'chg1',
        change: { kind: 'login.add', id: 'x', harness: 'claude-code' },
        summary: 'Add x.',
        consequences: [],
        expiresAt: '2026-11-17T00:10:00.000Z',
        state: 'pending',
      },
      'POST /v1/logins/changes/:changeId/apply': { outcome: 'applied' },
    },
    calls,
  );
  const view = await mount(<AddLoginPanel client={client} harness="copilot" keysOnly />);
  await settle();
  const c = view.container;
  const tiles = Array.from(c.querySelectorAll('[data-provider-tile]:not([data-provider-tile="paste"])')).map(tile =>
    tile.getAttribute('data-provider-tile'),
  );
  await interact(() => must(c.querySelector<HTMLElement>('[data-provider-tile="zai-glm"]'), 'the GLM tile').click());
  await settle();
  const inputs = c.querySelectorAll('input').length;
  await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
  await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
  await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
  await until(() => calls.some(call => call.route === 'POST /v1/logins/changes'), 'the staged login');
  await view.unmount();
  return {
    body: calls.find(call => call.route === 'POST /v1/logins/changes')?.body as Record<string, unknown>,
    calls,
    tiles,
    inputs,
  };
};

const facts: LoginChangeFacts = { machineName: 'this machine', presets: builtInPresets(), usedBy: () => [] };
const REFERENCE = '${secret:ZAI_API_KEY}';
const fileOf = (body: Record<string, unknown>): LoginFile => {
  const edit = deriveLoginChange(new Map(), body as never, facts);
  return {
    harness: 'claude-code',
    store: 'environment',
    preset: 'zai-glm',
    ...(edit.writes[0] as { patch: object }).patch,
  } as LoginFile;
};

describe('keys:copilot, GLM taken', () => {
  it('lists GitHub’s token first, then GLM; one field, one filing, one login with no halves sent', async () => {
    const { body, calls, tiles, inputs } = await glmRequest();
    expect(tiles.slice(0, 2)).toEqual(['github-copilot-api-key', 'zai-glm']);
    expect(inputs).toBe(1);
    expect(calls.filter(call => call.route === 'POST /v1/secrets')).toHaveLength(1);
    expect(JSON.stringify(calls.filter(call => call.route !== 'POST /v1/secrets'))).not.toContain(KEY);
    expect(body).not.toHaveProperty('halves');
  });

  it('what the daemon writes from that request holds the Copilot half and the OpenCode half at its own address', async () => {
    const { body } = await glmRequest();
    const patch = (
      deriveLoginChange(new Map(), body as never, facts).writes[0] as {
        patch: Record<string, { env: Record<string, string> }>;
      }
    ).patch;
    // Copilot can start with it: its half carries the one key by reference.
    expect(patch.copilot?.env.COPILOT_PROVIDER_API_KEY).toBe(REFERENCE);
    // OpenCode starts at its OWN address: the key alone, no Z.ai Anthropic address and no other tool's variables.
    expect(patch.opencode?.env).toEqual({ ZHIPU_API_KEY: REFERENCE });
    expect(patch.claude?.env.ANTHROPIC_AUTH_TOKEN).toBe(REFERENCE);
  });

  it('then its address is changed: OpenCode is refused with the sentence, Claude Code goes on', async () => {
    const { body } = await glmRequest();
    const made = fileOf(body) as unknown as { claude: { env: Record<string, string> } };
    const moved = {
      ...made,
      claude: { env: { ...made.claude.env, ANTHROPIC_BASE_URL: 'https://other.example.com/api/anthropic' } },
    };
    const owner = implementDaemon(
      definePlugin({
        id: 'ferrets',
        title: 'Login owner',
        version: '5.0.0',
        api: 5,
        core: true,
        kinds: [],
        hooks: { offers: [{ hook: Logins }] },
      }),
      { build: () => ({}) },
    );
    const host = await testHost({
      plugins: [owner, daemon],
      fakes: { gate: new FakeGate(), vault: emptyVault() },
      config: { logins: { 'glm-made': made as unknown as LoginFile, 'glm-moved': moved as unknown as LoginFile } },
    });
    try {
      const api = host.provided(LoginsPort);
      expect(await api.launchRefusal('glm-made', 'opencode')).toBeUndefined();
      expect(await api.launchRefusal('glm-moved', 'opencode')).toBe(
        "OpenCode uses Z.ai's own address, this login uses another one. To use OpenCode anyway, give its part a key of its own.",
      );
      expect(await api.launchRefusal('glm-moved', 'claude-code')).toBeUndefined();
    } finally {
      await host.stop();
    }
  });
});
