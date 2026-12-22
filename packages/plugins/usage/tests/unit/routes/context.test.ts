import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { contextHandler } from '../../../daemon/routes/context.ts';

test('a helper reads the context (and so the command cost) of neither its lead nor a sibling; the lead reads a helper', async () => {
  const ferrets = new FakeFerrets();
  const lead = ferretId('lead');
  const helper = ferretId('helper');
  const sibling = ferretId('sibling');
  ferrets.add({ id: lead, state: 'working' });
  ferrets.add({ id: helper, state: 'working', parent: lead });
  ferrets.add({ id: sibling, state: 'working', parent: lead });
  const handler = contextHandler({ analyze: async () => ({ v: 1 }) as never }, ferrets);
  const as = (target: FerretId, caller: FerretId) =>
    handler({
      request: { query: new Map([['scope', ['self']]]), headers: { get: () => undefined } },
      params: new Map([['ferretId', target]]),
      credential: { tokenClass: 'ferret', ferret: caller },
    } as never);
  await expect(as(lead, helper)).rejects.toMatchObject({ status: 403 });
  await expect(as(sibling, helper)).rejects.toMatchObject({ status: 403 });
  expect((await as(helper, lead)).status).toBe(200);
});
