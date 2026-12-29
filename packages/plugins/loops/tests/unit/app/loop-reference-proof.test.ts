/** What Loops provides to a text's `~L4` (`conversation.reference-proof.loop`): proved by one read of the loop, and it leads to the loop's page. */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders } from '@ferretry/app';
import app from '../../../../rounds/app/index.ts';
import { loopProof } from '../../../../rounds/app/reference-proof-hooks.ts';
import { loopClient, loopRow } from '../../support/loop-page-world.ts';

const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('conversation.reference-proof.loop', () => {
  it('is given by the Loops half, for a whole machine', () => {
    const { client } = loopClient([]);
    expect(hooks['conversation.reference-proof.loop']?.({ client, daemon: 'd1' })).toMatchObject({ scope: 'machine' });
  });

  it('proves a loop this machine has by one read; a press shows it beside the chat, and its address is its page', async () => {
    const { client, world } = loopClient([loopRow()]);
    const shown: unknown[] = [];
    const proof = loopProof(client, 'd1', at => shown.push(at) > 0);
    proof.watch({});
    expect(proof.prove('L4', {})).toBeUndefined();
    proof.want?.(['L4', 'L5', 'L4'], {});
    await settle();
    expect(world.reads.sort()).toEqual(['loop L4', 'loop L5']);
    expect(proof.prove('L4', {})).toEqual({ key: 'L4', title: 'Look at the boat prices', state: 'open' });
    expect(proof.href?.('L4', {})).toBe('/d/d1/loop/L4');
    expect(proof.here?.('L4', {}, null)).toBe(true);
    expect(proof.here?.('L5', {}, null)).toBe(false);
    expect(shown).toEqual([{ daemon: 'd1', loop: 'L4' }]);
    expect(proof.prove('L5', {})).toBeUndefined();
    expect(proof.href?.('L5', {})).toBeUndefined();
  });
});
