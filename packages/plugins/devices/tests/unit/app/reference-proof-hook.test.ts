/**
 * What Devices provides to a text's `%phone:<key>` (`conversation.reference-proof.phone`, docs/reference-standard.md §6): a phone a linked
 * worker lists is a link, one that is not listed stays text (it is never called gone), and a press asks again before it shows the phone's tab.
 */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders, PanelRevealEvent, ReferenceProof } from '@ferretry/app';
import app from '../../../app/index.ts';
import { phoneProof } from '../../../app/reference-proof-hooks.ts';
import type { PhoneView } from '../../../contract/index.ts';
import { phoneClient, phoneView, refusal } from '../../support/app-client.ts';

const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;
const ferret = { ferret: 'f1' };
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

/** A daemon whose list of phones the test changes; a refusal when there is none. */
const world = (phones: readonly PhoneView[] | undefined) => {
  const held = { phones };
  const fake = phoneClient(() => (held.phones === undefined ? refusal(403) : { phones: held.phones }));
  return { ...fake, held };
};

describe('conversation.reference-proof.phone', () => {
  it('is provided by Devices as a per-ferret proof that opens a tab', () => {
    const { client } = world([]);
    const proof = hooks['conversation.reference-proof.phone']?.({ client, daemon: 'studio' }) as ReferenceProof;
    expect(proof.scope).toBe('ferret');
    expect(typeof proof.open).toBe('function');
  });

  it('reads the list once for a text that names a phone, and proves the listed one', async () => {
    const { client, calls } = world([phoneView('emu-1', { name: 'Pixel 8' })]);
    const proof = phoneProof(client, 'studio');
    expect(calls).toHaveLength(0);
    proof.watch(ferret);
    proof.want?.(['pixel-8', 'pixel-9'], ferret);
    await settle();
    expect(calls.map(call => call.route)).toEqual(['GET /v1/devices']);
    expect(proof.prove('pixel-8', ferret)).toEqual({ key: 'pixel-8', state: 'open' });
    // Not listed is "not running now", never "gone": no struck-through word.
    expect(proof.prove('pixel-9', ferret)).toBeUndefined();
    expect(proof.prove('pixel-8', {})).toBeUndefined();
  });

  it('a refused list proves nothing', async () => {
    const proof = phoneProof(world(undefined).client, 'studio');
    proof.watch(ferret);
    proof.want?.(['pixel-8'], ferret);
    await settle();
    expect(proof.prove('pixel-8', ferret)).toBeUndefined();
  });

  it('a text that only shows a phone asks quietly; a press after the passkey’s time is over asks for it, and shows the phone once it is given', async () => {
    let passkey = true;
    const asked: (boolean | undefined)[] = [];
    const { client, quiets } = phoneClient(() => {
      const quiet = quiets.at(-1);
      asked.push(quiet);
      // A press may ask for the passkey, and the person gives it; a quiet read is refused.
      if (!passkey && quiet !== false) return refusal(403);
      passkey = true;
      return { phones: [phoneView('emu-1', { name: 'Pixel 8' })] };
    });
    const shown: PanelRevealEvent[] = [];
    const proof = phoneProof(client, 'studio', event => shown.push(event));
    proof.watch(ferret);
    proof.want?.(['pixel-8'], ferret);
    await settle();
    passkey = false;
    proof.open?.('pixel-8', ferret);
    await settle();
    expect(asked).toEqual([true, false]);
    expect(shown.map(event => event.page)).toEqual(['w1/emu-1']);
  });

  it('a press asks again, then shows that phone’s tab; one that went away, or a text of no ferret, shows nothing', async () => {
    const { client, held } = world([phoneView('emu-1', { name: 'Pixel 8' })]);
    const shown: PanelRevealEvent[] = [];
    const proof = phoneProof(client, 'studio', event => shown.push(event));
    proof.watch(ferret);
    await settle();
    proof.open?.('pixel-8', ferret);
    await settle();
    expect(shown).toEqual([
      { daemon: 'studio', ferret: 'f1', panel: 'devices.phones', page: 'w1/emu-1', action: 'show-phone' },
    ]);
    held.phones = [];
    proof.open?.('pixel-8', ferret);
    proof.open?.('pixel-8', {});
    held.phones = undefined;
    proof.open?.('pixel-8', ferret);
    await settle();
    expect(shown).toHaveLength(1);
  });
});
