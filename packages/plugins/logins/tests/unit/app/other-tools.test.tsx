/**
 * Add a login lists every tool the daemon's registry has beyond Claude Code and Codex (`GET /v1/logins/presets` `tools`):
 * a tool that signs in with a login opens the providers it can spend, and a tool whose own CLI holds the machine's one
 * sign-in says there is no login to add. The login of a Copilot token is written under Codex's file kind, never Copilot's.
 */
import { describe, expect, it } from 'bun:test';
import { useEffect } from 'react';
import { AddLoginPanel } from '../../../app/features/add-login-panel.tsx';
import { loginKindOf } from '../../../app/lib/logins-view.ts';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../../contract/testing/index.ts';
import type { ProviderPresetCatalog } from '../../../contract/index.ts';
import { login, loginList } from '../cli/fakes.ts';
import { RouterProvider, WithSlotPanels } from '@ferretry/app/testing';
import { interact, mount, must } from '../support/dom.ts';
import { scripted } from './support/client.ts';

const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const settle = async (): Promise<void> => {
  for (let elapsed = 0; elapsed < 300; elapsed += 10)
    await interact(() => new Promise(resolve => setImmediate(resolve)));
};

const catalog = (): ProviderPresetCatalog => ({
  presets: REAL_PROVIDER_PRESET_CATALOG.presets.map(preset =>
    preset.id === 'github-copilot-api-key'
      ? { ...preset, halves: preset.halves.map(half => ({ ...half, harness: 'copilot' })) }
      : preset,
  ),
  tools: [
    { key: 'claude-code', label: 'Claude Code' },
    { key: 'codex', label: 'Codex' },
    { key: 'copilot', label: 'GitHub Copilot' },
    { key: 'antigravity', label: 'Google Antigravity', machine: true },
    { key: 'opencode', label: 'OpenCode' },
  ],
});

describe('Add a login: the other tools on this machine', () => {
  it('lists each registered tool, Claude Code and Codex first, and says a machine sign-in has no login to add', async () => {
    const client = scripted({
      'GET /v1/logins/presets': catalog(),
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
    });
    const view = await mount(<AddLoginPanel client={client} />);
    await settle();
    const tools = [...view.container.querySelectorAll('[data-other-tool]')].map(node =>
      node.getAttribute('data-other-tool'),
    );
    expect(tools).toEqual(['claude-code', 'codex', 'antigravity', 'opencode', 'copilot']);
    const note = must(view.container.querySelector('[data-other-tool-note="antigravity"]'), 'the Antigravity note');
    expect(note.textContent).toContain('Signs in on this machine, with its own program');
    expect(note.textContent).toContain('no login to add here');
    expect(note.textContent).not.toContain('then sign in with its program');
    // OpenCode spends the provider logins that carry an `opencode:` half (z.ai), so its tile names them.
    expect(view.container.querySelector('[data-other-tool-note="opencode"]')?.textContent).toContain('GLM / Z.ai');
    // The page says in one line what a login is and what a tool is, above every way to add one.
    expect(view.container.querySelector('[data-add-login-explainer]')?.textContent).toContain(
      'A login is how a tool proves who is paying',
    );
    expect(view.container.querySelector('[data-add-login-explainer]')?.textContent).toContain(
      'A tool (Claude Code, Codex, OpenCode…) is the program',
    );
    expect(view.container.querySelector('[data-other-tool-note="copilot"]')?.textContent).toContain(
      'GitHub Copilot token',
    );
    await view.unmount();
  });

  it('opens the providers a tool can spend (the Copilot token and a z.ai key), and the Copilot token tile no longer says Codex only', async () => {
    const client = scripted({
      'GET /v1/logins/presets': catalog(),
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
    });
    const view = await mount(<AddLoginPanel client={client} />);
    await settle();
    const tile = must(
      view.container.querySelector('[data-provider-tile-cell="github-copilot-api-key"]'),
      'the Copilot token tile',
    );
    expect(tile.textContent).not.toContain('Codex');
    await interact(() =>
      must(view.container.querySelector<HTMLElement>('[data-other-tool-button="copilot"]'), 'tile').click(),
    );
    await settle();
    // Two providers spend Copilot now, so the tool opens the list of them instead of one provider's form.
    expect(view.container.querySelector('[data-add-login-preset]')).toBeNull();
    expect(view.container.querySelector('[data-provider-tile-cell="github-copilot-api-key"]')).not.toBeNull();
    expect(view.container.querySelector('[data-provider-tile-cell="zai-glm"]')).not.toBeNull();
    expect(view.container.querySelector('[data-provider-tile-cell="deepseek"]')).toBeNull();
    await view.unmount();
  });

  it('writes a login under the CLI the provider is written for, unless this page signs in to the tool itself', () => {
    const preset = { harness: 'codex' } as const;
    expect(loginKindOf('copilot', preset)).toBe('codex');
    expect(loginKindOf('claude-code', preset)).toBe('claude-code');
  });
});

describe('Add a login: every tool stands on the page in the one tool order, none behind the fold', () => {
  it('draws Antigravity, OpenCode and Copilot under Claude Code and Codex in tool order, while the fold keeps only keys and providers', async () => {
    const client = scripted({
      'GET /v1/logins/presets': catalog(),
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
    });
    const view = await mount(<AddLoginPanel client={client} />);
    await settle();
    const fold = must(view.container.querySelector('details[data-add-login-more]'), 'the fold');
    const tiles = [...view.container.querySelectorAll('[data-add-login-tools] > [data-other-tool]')];
    expect(tiles.map(tile => tile.getAttribute('data-other-tool'))).toEqual([
      'claude-code',
      'codex',
      'antigravity',
      'opencode',
      'copilot',
    ]);
    for (const tile of tiles) expect(fold.contains(tile), 'no tool is inside the fold').toBe(false);
    expect(fold.querySelector('summary')?.textContent).toBe('API keys and providers');
    expect(view.container.textContent).not.toContain('Other tools on this machine');
    // Claude Code and Codex stand IN the list, first, each with its own sign-in; there is no separate tool choice above it.
    expect(view.container.querySelector('[role="radiogroup"], [data-choice-cards]')).toBeNull();
    for (const key of ['claude-code', 'codex'])
      expect(view.container.querySelector(`[data-other-tool="${key}"] [data-add-login-sign-in]`), key).not.toBeNull();
    await view.unmount();
  });
});

describe('Add a login: a tool that signs in once for the machine', () => {
  it('opens its runtime setup on the same machine (Settings › Runtimes, the tool picked), not the general page', async () => {
    window.history.pushState({}, '', '/d/box/settings/logins');
    const client = scripted({
      'GET /v1/logins/presets': catalog(),
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
    });
    const view = await mount(
      <RouterProvider>
        <AddLoginPanel client={client} />
      </RouterProvider>,
    );
    await settle();
    const tile = must(
      view.container.querySelector<HTMLAnchorElement>('a[data-other-tool-action="antigravity"]'),
      'the Antigravity runtime link',
    );
    expect(tile.getAttribute('href')).toBe('/d/box/settings/runtimes/runtimes#machines/box/runtimes/add%3Aantigravity');
    expect(tile.getAttribute('aria-disabled')).toBeNull();
    expect(tile.textContent).toBe('Set up the Google Antigravity runtime');
    await interact(() => tile.click());
    expect(window.location.pathname).toBe('/d/box/settings/runtimes/runtimes');
    expect(window.location.hash).toBe('#machines/box/runtimes/add%3Aantigravity');
    await view.unmount();
  });
});

/** Antigravity's own sign-in panel as its plugin places it in the settings slot: a stand-in that reports what it was handed. */
const agyPanel = (state: string) => ({
  plugin: 'antigravity',
  id: 'sign-in',
  view: () => (
    <p data-fake-agy-panel={state}>{state === 'signed-in' ? 'Signed in with Google.' : 'Sign in with Google'}</p>
  ),
});

describe('Add a login: the Antigravity tile draws the tool’s own sign-in panel', () => {
  const mountTile = async (panels: readonly ReturnType<typeof agyPanel>[]) => {
    window.history.pushState({}, '', '/d/box/settings/logins');
    const client = scripted({
      'GET /v1/logins/presets': catalog(),
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
    });
    const view = await mount(
      <WithSlotPanels slots={{ settings: panels }}>
        <RouterProvider>
          <AddLoginPanel client={client} />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await settle();
    return view;
  };

  it('shows the panel inside the tile, never in another tool’s', async () => {
    const view = await mountTile([agyPanel('idle')]);
    const slot = must(view.container.querySelector('[data-other-tool-sign-in="antigravity"]'), 'the panel place');
    expect(slot.querySelector('[data-fake-agy-panel="idle"]')?.textContent).toBe('Sign in with Google');
    expect(view.container.querySelector('[data-other-tool="copilot"] [data-fake-agy-panel]')).toBeNull();
    expect(view.container.querySelector('[data-other-tool="opencode"] [data-fake-agy-panel]')).toBeNull();
    await view.unmount();
  });

  it('shows what the panel says when it is signed in', async () => {
    const view = await mountTile([agyPanel('signed-in')]);
    expect(view.container.querySelector('[data-other-tool-sign-in="antigravity"]')?.textContent).toBe(
      'Signed in with Google.',
    );
    await view.unmount();
  });

  it('draws nothing extra when no plugin places the panel, and keeps the runtime link', async () => {
    const view = await mountTile([]);
    expect(view.container.querySelector('[data-fake-agy-panel]')).toBeNull();
    expect(view.container.querySelector('a[data-other-tool-action="antigravity"]')).not.toBeNull();
    await view.unmount();
  });
});

describe('Add a login: dsh, a tool of DeepSeek’s shared key', () => {
  const withDsh = (): ProviderPresetCatalog => ({
    ...catalog(),
    tools: [...(catalog().tools ?? []), { key: 'dsh', label: 'DeepSeek dsh' }],
  });

  it('is a tile that says it signs in with DeepSeek, and opens the DeepSeek provider', async () => {
    const client = scripted({
      'GET /v1/logins/presets': withDsh(),
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
    });
    const view = await mount(<AddLoginPanel client={client} />);
    await settle();
    expect(view.container.querySelector('[data-other-tool-note="dsh"]')?.textContent).toBe(
      'Needs an account: DeepSeek.',
    );
    await interact(() =>
      must(view.container.querySelector<HTMLElement>('[data-other-tool-button="dsh"]'), 'the dsh tile').click(),
    );
    await settle();
    expect(view.container.querySelector('[data-add-login-preset="deepseek"]')).not.toBeNull();
    await view.unmount();
  });
});

/** The install card as Runtimes places it in `logins.missing-tool`: a stand-in that reports what it found, and whether it was told to be quiet. */
const cardThatFinds = (found: boolean | undefined) => ({
  plugin: 'runtimes',
  id: 'missing-tool',
  view: (props: { onChecked?: (here: boolean | undefined) => void; quiet?: boolean }) => {
    const { onChecked } = props;
    useEffect(() => onChecked?.(found), [onChecked]);
    return <p data-fake-install-card={String(found)} data-quiet={String(props.quiet === true)} />;
  },
});

describe('Add a login: the Antigravity sign-in waits for the install card, unless the card could not look', () => {
  const mountWith = async (found: boolean | undefined) => {
    window.history.pushState({}, '', '/d/box/settings/logins');
    const client = scripted({
      'GET /v1/logins/presets': catalog(),
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
    });
    const view = await mount(
      <WithSlotPanels slots={{ settings: [agyPanel('idle')], 'logins.missing-tool': [cardThatFinds(found)] }}>
        <RouterProvider>
          <AddLoginPanel client={client} />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await settle();
    return view;
  };
  const signIn = (view: Awaited<ReturnType<typeof mountWith>>) =>
    view.container.querySelector('[data-other-tool-sign-in="antigravity"]');

  it('a tool the card found missing keeps its own sign-in hidden', async () => {
    const view = await mountWith(false);
    expect(signIn(view)).toBeNull();
    await view.unmount();
  });

  it('a machine the card could not look at is not a machine without the tool: the sign-in is shown as before', async () => {
    const view = await mountWith(undefined);
    expect(signIn(view)).not.toBeNull();
    await view.unmount();
  });

  it('a tool that is here shows its sign-in', async () => {
    const view = await mountWith(true);
    expect(signIn(view)).not.toBeNull();
    await view.unmount();
  });

  it('every card in the list is told to be quiet: the page has no second primary button', async () => {
    const view = await mountWith(false);
    const cards = [...view.container.querySelectorAll('[data-fake-install-card]')];
    expect(cards.length).toBeGreaterThan(0);
    for (const item of cards) expect(item.getAttribute('data-quiet')).toBe('true');
    await view.unmount();
  });
});

describe('Add a login: a tool whose own plugin signs in and that takes a key too (Kiro)', () => {
  it('draws that plugin’s panel first; "Use a key instead" in it opens the Kiro key, and no runtime link is needed', async () => {
    window.history.pushState({}, '', '/d/box/settings/logins');
    const base = catalog();
    const client = scripted({
      'GET /v1/logins/presets': {
        ...base,
        tools: [...(base.tools ?? []), { key: 'kiro', label: 'Kiro', ownSignIn: true, accepts: ['api-key'] }],
      },
      'GET /v1/logins': loginList(login()),
      'GET /v1/grants': OPEN,
    });
    const panel = {
      plugin: 'kiro',
      id: 'sign-in',
      view: (given: Readonly<Record<string, unknown>>) => (
        <button type="button" data-fake-kiro-key="" onClick={given.onUseKey as () => void} />
      ),
    };
    const view = await mount(
      <WithSlotPanels slots={{ settings: [panel] }}>
        <RouterProvider>
          <AddLoginPanel client={client} />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await settle();
    expect(view.container.querySelector('[data-other-tool-note="kiro"]')?.textContent).toBe(
      'Signs in with your own account, or uses an API key.',
    );
    expect(view.container.querySelector('a[data-other-tool-action="kiro"]')).toBeNull();
    await interact(() =>
      must(
        view.container.querySelector<HTMLElement>('[data-other-tool-sign-in="kiro"] [data-fake-kiro-key]'),
        'key',
      ).click(),
    );
    await settle();
    expect(view.container.innerHTML).toContain('kiro-api-key');
    await view.unmount();
  });
});
