import { describe, it } from 'bun:test';
import should from 'should';
import { TerminalViewSchema } from '../../../../../contract/index.ts';
import { FERRET, jsonBody, mountHalf } from './support.ts';

/**
 * A terminal that is really created is announced, whoever created it: a chat that shows `%terminal:app` next to an older shell
 * learns of the new one from `terminals.changed` (change `opened`), not by guessing from a list it read before. Every creator
 * goes through the one `create` of the half (the route for a person or the CLI, the agent tool for a ferret).
 */

const BASE = `/v1/ferrets/${FERRET}/terminals`;
const changes = (published: readonly { readonly event: string; readonly payload: unknown }[]) =>
  published.filter(entry => entry.event === 'terminals.changed').map(entry => entry.payload);

describe('the terminals.changed event when a terminal opens', () => {
  it('should say opened, once, with the new terminal, after a create the route accepted', async () => {
    const half = await mountHalf();
    const created = await half.call('POST', BASE, { name: 'app' });
    should(created.status).equal(201);
    const view = TerminalViewSchema.parse(jsonBody(created));
    should(changes(half.host.published)).deepEqual([{ ferret: FERRET, terminal: view.id, change: 'opened' }]);
  });

  it('should say nothing for a create that was refused', async () => {
    const half = await mountHalf();
    const refused = await half.call('POST', '/v1/ferrets/f-nobody/terminals', {});
    should(refused.status).not.equal(201);
    should(changes(half.host.published)).deepEqual([]);
  });
});
