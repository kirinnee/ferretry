/** In the Requests window the ferret's name stands large above the card; on a page it does not repeat. */
import { describe, expect, it } from 'bun:test';
import { InputCard } from '../../../app/features/input/input-card.tsx';
import { settle } from '../../support/app/dom-form.ts';
import { mount } from '../../support/app/dom.ts';
import { recordingClient, terminalRequest } from '../../support/app/input-fixtures.ts';

const NOW = Date.parse('2026-12-27T00:00:00.000Z');

describe('the ferret name in the window', () => {
  it('stands large above an embedded card that knows the ferret, and is absent without one', async () => {
    const rig = recordingClient(async () => ({}));
    const named = await mount(
      <InputCard
        agentName="Tommye"
        client={rig.client}
        embedded
        now={NOW}
        onDone={() => undefined}
        request={terminalRequest()}
      />,
    );
    await settle();
    const big = named.container.querySelector('[data-input-ferret]');
    expect(big?.textContent).toBe('Tommye');
    expect(big?.className).toContain('text-display');
    await named.unmount();
    const unnamed = await mount(
      <InputCard client={rig.client} embedded now={NOW} onDone={() => undefined} request={terminalRequest()} />,
    );
    await settle();
    expect(unnamed.container.querySelector('[data-input-ferret]')).toBeNull();
    await unnamed.unmount();
  });

  it('is not drawn on a page, which has its own heading', async () => {
    const rig = recordingClient(async () => ({}));
    const page = await mount(
      <InputCard
        agentName="Tommye"
        client={rig.client}
        now={NOW}
        onDone={() => undefined}
        request={terminalRequest()}
      />,
    );
    await settle();
    expect(page.container.querySelector('[data-input-ferret]')).toBeNull();
    await page.unmount();
  });
});
