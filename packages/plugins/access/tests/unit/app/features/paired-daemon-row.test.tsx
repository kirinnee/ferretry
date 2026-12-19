import { describe, expect, it } from 'bun:test';

import { PairedDaemonRow } from '../../../../app/features/pairing/paired-daemon-row.tsx';
import { daemonConnection } from '../../../../app/shell-pairing.ts';
import { interact, mount, must, pressKey } from '../../../support/app/dom.ts';

const beta = daemonConnection({
  daemonId: 'beta',
  baseUrl: 'https://beta.example.test',
  deviceId: 'beta-secret',
  daemonName: 'beta-host',
});

const rowWith = async (removed: string[]) =>
  await mount(
    <ul>
      <PairedDaemonRow
        connection={{ ...beta, pairedAt: 1, lastSelectedAt: 1 }}
        selected={false}
        onSelect={() => {}}
        onRemove={id => removed.push(id)}
      />
    </ul>,
  );

const forgetButton = (container: HTMLElement): HTMLButtonElement =>
  must(container.querySelector<HTMLButtonElement>('button[aria-label="Forget beta-host"]'), 'the Forget trash button');

const cancelButton = (container: HTMLElement): HTMLButtonElement =>
  must(
    Array.from(container.querySelectorAll<HTMLButtonElement>('fieldset button')).find(b => b.textContent === 'Cancel'),
    'the Cancel button',
  );

describe('PairedDaemonRow forget confirmation', () => {
  it('Escape closes the confirmation, keeps the machine, and returns focus to its Forget button', async () => {
    const removed: string[] = [];
    const screen = await rowWith(removed);
    await interact(() => forgetButton(screen.container).click());
    expect(document.activeElement).toBe(cancelButton(screen.container));

    await interact(() => pressKey(cancelButton(screen.container), 'Escape'));
    expect(screen.container.querySelector('fieldset')).toBeNull();
    expect(removed).toEqual([]);
    expect(document.activeElement).toBe(forgetButton(screen.container));
    await screen.unmount();
  });

  it("Cancel returns focus to that machine's Forget button", async () => {
    const removed: string[] = [];
    const screen = await rowWith(removed);
    await interact(() => forgetButton(screen.container).click());
    await interact(() => cancelButton(screen.container).click());
    expect(screen.container.querySelector('fieldset')).toBeNull();
    expect(removed).toEqual([]);
    expect(document.activeElement).toBe(forgetButton(screen.container));
    await screen.unmount();
  });
});
