import { describe, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { sharedForwarder } from '../../../../app/lib/withdrawals.ts';
import { WithdrawalForwarderView } from '../../../../app/views/withdrawal-forwarder.tsx';

const client = { call: async () => ({}) } as never;

describe('the withdrawal forwarder view', () => {
  it('draws nothing, hands its machine to the forwarder while mounted, and lets it go on unmount', async () => {
    const view = await mount(<WithdrawalForwarderView daemon="alpha" client={client} />);
    expect(view.container.textContent).toBe('');
    expect(sharedForwarder().attached()).toEqual(['alpha']);
    const second = await mount(<WithdrawalForwarderView daemon="beta" client={client} />);
    expect(sharedForwarder().attached().toSorted()).toEqual(['alpha', 'beta']);
    await view.unmount();
    expect(sharedForwarder().attached()).toEqual(['beta']);
    await second.unmount();
    expect(sharedForwarder().attached()).toEqual([]);
  });
});
