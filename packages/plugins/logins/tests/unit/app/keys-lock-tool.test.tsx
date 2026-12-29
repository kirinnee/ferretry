/**
 * A keys-only add-a-login for a tool that is neither Claude Code nor Codex (onboarding's built-in Ferretry row mounts the
 * `add-login` panel with the subject `keys:ferretry-free`): only the key kinds the tool says it accepts, no sign-in press, no
 * tool picker, and the login carries every half. `keys:claude` / `keys:codex` stay as they were.
 */
import { describe, expect, it } from 'bun:test';
import { AddLoginPanel, keysOfSubject } from '../../../app/features/add-login-panel.tsx';
import logins from '../../../app/index.ts';
import { acceptedKeyKinds, presetsSpentBy, toolKeyOfWord } from '../../../app/lib/tool-keys.ts';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../../contract/testing/index.ts';
import type { ProviderPresetCatalog } from '../../../contract/index.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { typeInto } from './support/typing.ts';

const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const settle = async (): Promise<void> => {
  for (let elapsed = 0; elapsed < 300; elapsed += 10)
    await interact(() => new Promise(resolve => setImmediate(resolve)));
};

const SPEC = { presets: REAL_PROVIDER_PRESET_CATALOG.presets };
const catalog = (accepts: ProviderPresetCatalog['tools'] extends infer T ? T : never): ProviderPresetCatalog => ({
  presets: SPEC.presets.map(preset =>
    preset.id === 'github-copilot-api-key'
      ? { ...preset, halves: preset.halves.map(half => ({ ...half, harness: 'copilot' })) }
      : preset,
  ),
  tools: accepts,
});
const FERRETRY = (accepts?: readonly ('anthropic' | 'api-key' | 'proxy' | 'endpoint')[]): ProviderPresetCatalog =>
  catalog([
    { key: 'claude-code', label: 'Claude Code' },
    { key: 'ferretry-free', label: 'Ferretry', ...(accepts === undefined ? {} : { accepts }) },
  ]);

describe('the keys:<tool> subject', () => {
  it('reads claude, codex and a well-shaped tool key; nothing else', () => {
    expect(keysOfSubject('keys:claude')).toBe('claude-code');
    expect(keysOfSubject('keys:codex')).toBe('codex');
    expect(keysOfSubject('keys:ferretry-free')).toBe('ferretry-free');
    expect(keysOfSubject('keys:ferretry-strict')).toBe('ferretry-strict');
    expect(keysOfSubject('keys:')).toBeUndefined();
    expect(keysOfSubject('keys:Not A Key')).toBeUndefined();
    expect(keysOfSubject('keys:claude-code')).toBeUndefined();
    expect(keysOfSubject('harness:ferretry-free')).toBeUndefined();
    expect(keysOfSubject(undefined)).toBeUndefined();
    expect(toolKeyOfWord('codex')).toBeUndefined();
  });

  it('is what the registered add-login panel locks to, with keys only', () => {
    const built = logins.build?.({ client: scripted({}) } as never) as unknown as {
      panels: Record<string, (props: Record<string, unknown>) => { props: { harness?: string; keysOnly?: boolean } }>;
    };
    const panel = built.panels['add-login'] as (props: Record<string, unknown>) => {
      props: { harness?: string; keysOnly?: boolean };
    };
    expect(panel({ subject: 'keys:ferretry-free' }).props).toMatchObject({ harness: 'ferretry-free', keysOnly: true });
    expect(panel({ subject: 'keys:claude' }).props).toMatchObject({ harness: 'claude-code', keysOnly: true });
  });
});

describe('the providers a tool spends', () => {
  it('are the key kinds it accepts, never a sign-in kind, and nothing when it accepts none', () => {
    expect(acceptedKeyKinds(FERRETRY(['anthropic', 'api-key', 'proxy', 'endpoint']), 'ferretry-free')).toEqual([
      'api-key',
      'proxy',
      'endpoint',
    ]);
    expect(acceptedKeyKinds(FERRETRY(['anthropic']), 'ferretry-free')).toEqual([]);
    expect(presetsSpentBy(FERRETRY(['anthropic']), 'ferretry-free')).toEqual([]);
    expect(presetsSpentBy(FERRETRY(), 'ferretry-free')).toEqual([]);
    expect(presetsSpentBy(FERRETRY(['api-key']), 'not-registered')).toEqual([]);
  });

  it('leave out a provider only another tool can use (a Copilot token) and a provider that is not offered', () => {
    const all = FERRETRY(['api-key', 'proxy', 'endpoint']);
    const spent = presetsSpentBy(all, 'ferretry-free').map(preset => preset.id);
    expect(spent.length).toBeGreaterThan(3);
    expect(spent).not.toContain('github-copilot-api-key');
    const none = {
      ...all,
      presets: all.presets.map(preset => ({ ...preset, offered: { available: false as const, reason: 'off' } })),
    };
    expect(presetsSpentBy(none, 'ferretry-free')).toEqual([]);
  });
});

describe('the keys-only panel for the Ferretry harness', () => {
  it('shows the key providers, no sign-in press, no Claude/Codex pickers, and adds a login with every half', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        'GET /v1/logins/presets': FERRETRY(['api-key', 'proxy', 'endpoint']),
        'GET /v1/logins': loginList(login()),
        'GET /v1/grants': OPEN,
      },
      calls,
    );
    const view = await mount(<AddLoginPanel client={client} harness="ferretry-free" keysOnly />);
    await settle();
    expect(view.container.querySelector('[data-add-login-locked]')).toBeNull();
    expect(view.container.querySelector('[data-change-submit]')).toBeNull();
    expect(view.container.querySelector('[data-add-login-tools]')).toBeNull();
    expect(view.container.querySelector('input[type="radio"]')).toBeNull();
    expect(view.container.querySelector('[data-provider-grid]')).not.toBeNull();
    expect(view.container.querySelector('[data-provider-tile-cell="github-copilot-api-key"]')).toBeNull();
    expect(calls.some(call => call.route === 'GET /v1/logins/presets')).toBe(true);
    // A both-CLI provider opens its key form with no "Use it with" choice, and the login names no one half.
    const both = REAL_PROVIDER_PRESET_CATALOG.presets.find(
      preset =>
        preset.halves.filter(half => half.offered.available).length > 1 && preset.id !== 'github-copilot-api-key',
    );
    if (both === undefined) throw new Error('the real catalog has a provider with two halves');
    await interact(() =>
      must(view.container.querySelector<HTMLElement>(`[data-provider-tile="${both.id}"]`), 'its tile').click(),
    );
    await settle();
    expect(view.container.querySelector('[data-quick-key-harness]')).toBeNull();
    expect(view.container.querySelector('[data-add-login-form] [role="radiogroup"]')).toBeNull();
    // The full form (More fields…) asks no "Listed under" either.
    const more = view.container.querySelector<HTMLElement>('[data-quick-key-more]');
    if (more !== null) await interact(() => more.click());
    await settle();
    expect(view.container.querySelector('[data-add-login-form]')).not.toBeNull();
    expect(view.container.querySelector('input[type="radio"]')).toBeNull();
    await view.unmount();
  });

  it('offers nothing when the tool accepts no key kind', async () => {
    const client = scripted({
      'GET /v1/logins/presets': FERRETRY(['anthropic']),
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
    });
    const view = await mount(<AddLoginPanel client={client} harness="ferretry-free" keysOnly />);
    await settle();
    expect(view.container.querySelector('[data-provider-tile]:not([data-provider-tile="paste"])')).toBeNull();
    await view.unmount();
  });

  it('shows the daemon’s refusal when the providers cannot be read', async () => {
    const client = scripted({ 'GET /v1/logins/presets': new Error('down') });
    const view = await mount(<AddLoginPanel client={client} harness="ferretry-free" keysOnly />);
    await settle();
    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    await view.unmount();
  });
});

describe('the makers a tool with halves of its own is offered (keys:kiro, keys:copilot, keys:opencode)', () => {
  const TOOLS = catalog([
    { key: 'kiro', label: 'Kiro', accepts: ['api-key'] },
    { key: 'copilot', label: 'GitHub Copilot', accepts: ['api-key'] },
    { key: 'opencode', label: 'OpenCode', accepts: ['api-key', 'proxy', 'endpoint'] },
    { key: 'ferretry-free', label: 'Ferretry', accepts: ['api-key', 'proxy', 'endpoint'] },
    { key: 'kiro-host', label: 'Kiro on the machine', accepts: [] },
  ]);
  const ids = (key: string) => presetsSpentBy(TOOLS, key).map(preset => preset.id);

  it('keys:kiro is the Kiro key, and nothing else', () => {
    expect(ids('kiro')).toEqual(['kiro-api-key']);
  });

  it('keys:copilot is GitHub’s token first, then every maker with a Copilot half', () => {
    const withHalf = SPEC.presets
      .filter(preset => preset.id !== 'github-copilot-api-key')
      .filter(preset => preset.halves.some(half => half.harness === 'copilot' && half.offered.available))
      .map(preset => preset.id);
    expect(ids('copilot')).toEqual(['github-copilot-api-key', ...withHalf]);
    expect(withHalf).toContain('zai-glm');
  });

  it('keys:opencode lists only makers that have an opencode half', () => {
    const listed = presetsSpentBy(TOOLS, 'opencode');
    expect(listed.length).toBeGreaterThan(0);
    for (const preset of listed)
      expect(
        preset.halves.map(half => half.harness),
        preset.id,
      ).toContain('opencode');
    // MiniMax and DeepSeek keep an opencode half now: their keys are listed on the OpenCode page; the Kiro key is not OpenCode's.
    expect(ids('opencode')).toContain('minimax');
    expect(ids('opencode')).toContain('deepseek');
    expect(ids('opencode')).not.toContain('kiro-api-key');
  });

  it('Ferretry Free and Strict list the makers a CLI half is written for, as before', () => {
    expect(ids('ferretry-free')).toContain('minimax');
    expect(ids('ferretry-free')).not.toContain('kiro-api-key');
    expect(ids('ferretry-free')).not.toContain('github-copilot-api-key');
    expect(ids('kiro-host')).toEqual([]);
  });

  it('a login made on the Kiro page gives the Kiro key to Kiro: the Kiro preset, a reference to its key', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        'GET /v1/logins/presets': TOOLS,
        'GET /v1/logins': loginList(login()),
        'GET /v1/grants': OPEN,
        'GET /v1/secrets': { v: 1, health: 'ready', secrets: [], references: [] },
        'POST /v1/secrets': { name: 'KIRO_API_KEY' },
        'POST /v1/logins/changes': {
          id: 'chg1',
          change: { kind: 'login.add', id: 'x', harness: 'codex' },
          summary: 'Add x.',
          consequences: [],
          expiresAt: '2026-11-17T00:10:00.000Z',
          state: 'pending',
        },
        'POST /v1/logins/changes/:changeId/apply': { outcome: 'applied' },
      },
      calls,
    );
    const view = await mount(<AddLoginPanel client={client} harness="kiro" keysOnly />);
    await settle();
    const tiles = Array.from(view.container.querySelectorAll('[data-provider-tile]:not([data-provider-tile="paste"])'));
    expect(tiles.map(tile => tile.getAttribute('data-provider-tile'))).toEqual(['kiro-api-key']);
    await interact(() => (tiles[0] as HTMLElement).click());
    await settle();
    const field = must(view.container.querySelector<HTMLInputElement>('[data-quick-key-input]'), 'the key field');
    expect(view.container.querySelectorAll('input')).toHaveLength(1);
    await typeInto(field, 'made-up-kiro-key');
    await interact(() => (view.container.querySelector('[data-change-submit]') as HTMLButtonElement).click());
    await settle();
    const staged = calls.find(call => call.route === 'POST /v1/logins/changes')?.body as {
      preset: string;
      env: Record<string, string>;
    };
    expect(staged.preset).toBe('kiro-api-key');
    expect(staged.env).toEqual({ KIRO_API_KEY: `\${secret:KIRO_API_KEY}` });
    expect(JSON.stringify(calls.filter(call => call.route !== 'POST /v1/secrets'))).not.toContain('made-up-kiro-key');
    await view.unmount();
  });
});
