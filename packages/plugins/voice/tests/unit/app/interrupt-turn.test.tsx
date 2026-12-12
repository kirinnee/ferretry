import { afterEach, describe, expect, test } from 'bun:test';
import { WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import { CONVERSATION_INTERRUPT_TURN_HOOK } from '@ferretry/plugin-conversation/contract';
import { type InterruptTurn, useInterruptTurn } from '../../../app/lib/voice-mode/interrupt-turn.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const place = { daemon: 'desk', machine: 'Desk' } as never;

/** Draws what `useInterruptTurn` hands back, so a suite reads it through the real hook. */
const seen: { current: InterruptTurn | undefined } = { current: undefined };
function Probe() {
  seen.current = useInterruptTurn();
  return null;
}
const draw = async (provided: Record<string, unknown>): Promise<void> => {
  mounted = await mount(
    <WithAppHooks provided={provided}>
      <WithViewPlace place={place}>
        <Probe />
      </WithViewPlace>
    </WithAppHooks>,
  );
};

describe('voice mode reads the stop from Conversation’s app hook', () => {
  test('a provider with the hook’s shape gives the stop, and that is the function voice mode calls', async () => {
    const interruptTurn: InterruptTurn = async () => ({ interrupted: true }) as never;
    await draw({ [CONVERSATION_INTERRUPT_TURN_HOOK]: { interruptTurn } });
    expect(seen.current).toBe(interruptTurn);
  });

  test('no provider, or a provider of another shape, is no stop', async () => {
    await draw({});
    expect(seen.current).toBeUndefined();
    await mounted?.unmount();
    await draw({ [CONVERSATION_INTERRUPT_TURN_HOOK]: { interruptTurn: 'not a function' } });
    expect(seen.current).toBeUndefined();
  });
});
