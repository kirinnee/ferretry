import { afterAll } from 'bun:test';
import { asksV2Conformance } from '../../../../contract/testing/v2.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/** The AsksApiV2 conformance suite, against the REAL store: asks.sqlite on a worker thread. */
const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});

asksV2Conformance('asks.sqlite on a worker', async () => {
  const rig = await asksRig();
  rigs.push(rig);
  rig.leads.set('ferret-own', 'lead-1');
  return {
    view: caller => rig.service().view(caller),
    ferret: 's1',
    lineage: { lead: 'lead-1', sub: 'ferret-own', stranger: 'stranger-1' },
    published: () => rig.published.answered,
    restart: async () => await rig.restart(),
  };
});
