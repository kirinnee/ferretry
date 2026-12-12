import { afterEach, describe, expect, it } from 'bun:test';
import { AddLoginPanel } from '../../../app/features/add-login-panel.tsx';
import { loginList } from '../cli/fakes.ts';
import { interact, mount } from '../support/dom.ts';
import { scripted } from './support/client.ts';

// The Add a login page leads with the two big tool buttons; the long list of other tools and API keys is one fold
// away, so a phone does not open on a wall of 25 providers (owner batch 5, B5-10).

afterEach(() => {
  document.body.innerHTML = '';
});

const openPanel = async (harness?: 'claude-code') => {
  const client = scripted({
    'GET /v1/logins/presets': { presets: [] },
    'GET /v1/logins': loginList(),
    'GET /v1/grants': { capabilities: [] },
  });
  const view = await mount(<AddLoginPanel client={client} {...(harness === undefined ? {} : { harness })} />);
  await interact(() => new Promise(resolve => setTimeout(resolve, 50)));
  return view;
};

describe('the Add a login page', () => {
  it('keeps other tools and API keys behind one closed fold, under the Claude and Codex choice', async () => {
    const view = await openPanel();
    const fold = view.container.querySelector<HTMLDetailsElement>('[data-add-login-more]');
    expect(fold).not.toBeNull();
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector('summary')?.textContent).toBe('Other tools and API keys');
    // The tool choice is above the fold, not inside it.
    expect(fold?.textContent).not.toContain('Anthropic’s coding agent');
    expect(view.container.textContent).toContain('Anthropic’s coding agent');
    await view.unmount();
  });

  it('draws no fold of its own inside one tool’s panel, which is already folded', async () => {
    const view = await openPanel('claude-code');
    expect(view.container.querySelector('[data-add-login-more]')).toBeNull();
    await view.unmount();
  });
});
