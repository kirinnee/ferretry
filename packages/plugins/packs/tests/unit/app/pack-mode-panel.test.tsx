import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import manifest from '../../../manifest.ts';
import { createPanel as createHelpers } from '../../../app/views/helpers-panel.tsx';
import { createPanel } from '../../../app/views/pack-mode-panel.tsx';
import { type Mounted, mount, must } from '../support/dom.ts';
import { click, waitFor } from '../support/learning-dom.ts';

/** The panels are drawn as plain function components (the shell's `AppComponent` is wider than JSX accepts). */
type Draw = (props: { readonly subject?: string }) => ReactNode;

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const scripted = () => {
  const calls: string[] = [];
  return {
    calls,
    client: {
      call: async (key: string) => {
        calls.push(key);
        if (key === 'GET /v1/ferrets/:ferretId/pack') return { rows: [] };
        return { restartRequired: true, note: 'Pack mode is off. It takes effect when the ferret restarts.' };
      },
    } as never,
  };
};

describe('Pack mode in the ferret’s Modes menu', () => {
  test('the manifest offers a pack-mode panel in conversation.modes, with the other modes', () => {
    const slots = manifest.ui?.panels?.filter(panel => panel.id === 'pack-mode').map(panel => panel.slot);
    expect(slots).toEqual(['conversation.modes']);
  });

  test('it is one Pack mode switch for this ferret, and pressing it asks the machine', async () => {
    const api = scripted();
    const Panel = createPanel(api.client) as unknown as Draw;
    view = await mount(<Panel subject="hadi-1" />);
    const input = must(view.container.querySelector<HTMLInputElement>('[data-pack-ferret-switch] input'), 'switch');
    expect(input.getAttribute('role')).toBe('switch');
    await click(input);
    await waitFor(() => api.calls.includes('PATCH /v1/ferrets/:ferretId/pack'), 'the switch to reach the machine');
  });

  test('without a ferret it draws nothing', async () => {
    const Panel = createPanel(scripted().client) as unknown as Draw;
    view = await mount(<Panel />);
    expect(view.container.querySelector('[data-pack-ferret-switch]')).toBeNull();
  });

  test('the Helpers tab no longer carries a second copy of the switch', async () => {
    const Helpers = createHelpers(scripted().client) as unknown as Draw;
    view = await mount(<Helpers subject="hadi-1" />);
    expect(view.container.querySelector('[data-pack-ferret-switch]')).toBeNull();
  });
});
