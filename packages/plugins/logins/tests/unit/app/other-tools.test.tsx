/**
 * Add a login lists every tool the daemon's registry has beyond Claude Code and Codex (`GET /v1/logins/presets` `tools`):
 * a tool that signs in with a login opens the providers it can spend, and a tool whose own CLI holds the machine's one
 * sign-in says there is no login to add. The login of a Copilot token is written under Codex's file kind, never Copilot's.
 */
import { describe, expect, it } from 'bun:test';
import { AddLoginPanel } from '../../../app/features/add-login-panel.tsx';
import { loginKindOf } from '../../../app/lib/logins-view.ts';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../../contract/testing/index.ts';
import type { ProviderPresetCatalog } from '../../../contract/index.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { scripted } from './support/client.ts';

const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const settle = async (): Promise<void> => {
  for (let elapsed = 0; elapsed < 300; elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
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
    // No provider is made for it (it takes any key login): nothing to say, so it is not listed.
    { key: 'opencode', label: 'OpenCode' },
  ],
});

describe('Add a login: the other tools on this machine', () => {
  it('lists each registered tool beyond Claude Code and Codex, and says a machine sign-in has no login to add', async () => {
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
    expect(tools).toEqual(['copilot', 'antigravity']);
    const note = must(view.container.querySelector('[data-other-tool-note="antigravity"]'), 'the Antigravity note');
    expect(note.textContent).toContain('Google Antigravity signs in once for the whole machine');
    expect(note.textContent).toContain('no login to add here');
    expect(view.container.querySelector('[data-other-tool-note="copilot"]')?.textContent).toContain(
      'GitHub Copilot token',
    );
    await view.unmount();
  });

  it('opens the one provider a tool can spend, and the Copilot token tile no longer says Codex only', async () => {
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
    expect(view.container.querySelector('[data-add-login-preset="github-copilot-api-key"]')).not.toBeNull();
    await view.unmount();
  });

  it('writes a login under the CLI the provider is written for, unless this page signs in to the tool itself', () => {
    const preset = { harness: 'codex' } as const;
    expect(loginKindOf('copilot', preset)).toBe('codex');
    expect(loginKindOf('claude-code', preset)).toBe('claude-code');
  });
});
