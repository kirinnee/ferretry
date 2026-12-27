import { describe, expect, it } from 'bun:test';
import { AddLoginPanel } from '../../app/features/add-login-panel.tsx';
import type { ProviderPresetCatalog } from '../../contract/index.ts';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../contract/testing/index.ts';
import { deriveLoginChange, type LoginChangeFacts } from '../../daemon/lib/changes/derive.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { login, loginList } from './cli/fakes.ts';
import { type Call, scripted } from './app/support/client.ts';
import { typeInto } from './app/support/typing.ts';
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

describe('keys:copilot, GLM taken', () => {
  it('lists GitHub’s token first, then GLM; one field, one filing, one login', async () => {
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
    expect(tiles.slice(0, 2)).toEqual(['github-copilot-api-key', 'zai-glm']);
    await interact(() => must(c.querySelector<HTMLElement>('[data-provider-tile="zai-glm"]'), 'the GLM tile').click());
    await settle();
    expect(c.querySelectorAll('input')).toHaveLength(1);
    await typeInto(must(c.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field'), KEY);
    await until(() => !(c.querySelector('[data-change-submit]') as HTMLButtonElement).disabled, 'Add');
    await interact(() => (c.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await until(() => calls.some(call => call.route === 'POST /v1/logins/changes'), 'the staged login');
    expect(calls.filter(call => call.route === 'POST /v1/secrets')).toHaveLength(1);
    const body = calls.find(call => call.route === 'POST /v1/logins/changes')?.body as Record<string, unknown>;
    expect(JSON.stringify(calls.filter(call => call.route !== 'POST /v1/secrets'))).not.toContain(KEY);
    expect(body).not.toHaveProperty('halves');
    await view.unmount();

    // What the daemon writes from exactly that request.
    const facts: LoginChangeFacts = { machineName: 'this machine', presets: builtInPresets(), usedBy: () => [] };
    const edit = deriveLoginChange(new Map(), body as never, facts);
    const patch = (edit.writes[0] as { patch: Record<string, { env: Record<string, string> }> }).patch;
    const reference = '${secret:ZAI_API_KEY}';
    // Copilot can start with it: its half carries the one key by reference.
    expect(patch.copilot?.env.COPILOT_PROVIDER_API_KEY).toBe(reference);
    // OpenCode starts at its OWN address: the key alone, no Z.ai Anthropic address and no other tool's variables.
    expect(patch.opencode?.env).toEqual({ ZHIPU_API_KEY: reference });
    expect(patch.claude?.env.ANTHROPIC_AUTH_TOKEN).toBe(reference);
  });
});
