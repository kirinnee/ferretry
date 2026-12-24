/**
 * A LIMITED DEVICE (one that holds no right to change the machine) READS AND CHATS AND ANSWERS NOTHING: a card in a ferret's chat draws the
 * ask, the why and its time, but no option, no Approve or Deny, no answer box; one line stands in their place. A full device and a grant that
 * could not be read keep every control. Made-up content.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { type Mounted, WithAppHooks, interact, mount } from '@ferretry/app/testing';
import { FerretAsksPanel } from '../../../app/features/asks/ferret-asks-panel.tsx';
import { CHOICE, PERMISSION, REPLY, world } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setTimeout(resolve, 5));
  });
};

const LINE = 'This device can read and chat. Answer on another one.';
const grants = (configure: boolean) => ({
  capabilities: [{ capability: 'fleet', configure, configureRefusal: configure ? 'granted' : 'device-not-granted' }],
});

const draw = async (reading: boolean | 'down') => {
  const w = await world();
  await w.raise('f1', CHOICE);
  await w.raise('f1', REPLY);
  await w.raise('f1', PERMISSION);
  const client = {
    ...w.client,
    call: (async (route: string, init?: unknown) => {
      if (route === 'GET /v1/grants') {
        if (reading === 'down') throw Object.assign(new Error('down'), { status: 500 });
        return grants(reading);
      }
      return await (w.client.call as (r: string, i?: unknown) => Promise<unknown>)(route, init);
    }) as typeof w.client.call,
  };
  mounted = await mount(
    <WithAppHooks provided={{}}>
      <FerretAsksPanel client={client} daemon="alpha" ferret="f1" />
    </WithAppHooks>,
  );
  await settle();
  return mounted.container;
};

describe('the cards on a limited device', () => {
  it('draw no option, no Approve or Deny and no answer box, and say the one line on each card', async () => {
    const root = await draw(false);
    const cards = [...root.querySelectorAll('[data-ask]')];
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      expect(card.querySelectorAll('button, textarea')).toHaveLength(0);
      expect(card.querySelector('[data-ask-limited]')?.textContent).toBe(LINE);
    }
    // The question itself is read whole.
    expect(root.textContent).toContain('Which base branch should the release target?');
  });

  for (const [name, reading] of [
    ['a full device', true],
    ['a grant that could not be read', 'down'],
  ] as const)
    it(`keep every control for ${name}`, async () => {
      const root = await draw(reading);
      expect(root.querySelector('[data-ask-limited]')).toBeNull();
      expect(root.querySelector('[data-ask-kind="choice"] button')).not.toBeNull();
      expect(root.querySelector('[data-ask-kind="permission"] button')).not.toBeNull();
      expect(root.querySelector('[data-ask-kind="reply"] textarea')).not.toBeNull();
    });
});
