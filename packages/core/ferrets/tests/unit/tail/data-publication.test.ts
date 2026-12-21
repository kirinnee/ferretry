import { expect, test } from 'bun:test';
import type { BusPayload } from '@ferretry/kernel/contract/bus';
import { line, settle, tailRig } from './support.ts';

test('an old publisher cannot send a row after its replacement published the newer attachment', async () => {
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let delayFirstPage = true;
  const rig = tailRig({}, reader => ({
    ...reader,
    page: async (ferret, epoch, after) => {
      const page = await reader.page(ferret, epoch, after);
      if (delayFirstPage && ferret === 'oak' && after === 0) {
        delayFirstPage = false;
        started.resolve();
        await held.promise;
      }
      return page;
    },
  }));
  const call = (method: string, body: BusPayload) => {
    const handler = rig.host.handlers[method];
    if (handler === undefined) throw new Error('the test host must serve the method');
    return handler(body);
  };
  const old = '/demo/outgoing.jsonl';
  const next = '/demo/incoming.jsonl';
  rig.files.append(old, line('old'));
  await call('tails.attach', { ferretId: 'oak', harness: 'fake', file: old });
  await started.promise;
  await call('tails.detach', { ferretId: 'oak' });
  await call('tails.attach', { ferretId: 'oak', harness: 'fake', file: next });
  rig.files.append(next, line('new'));
  await settle();
  held.resolve();
  await settle();
  const published = rig.host.sources['tails.live']
    ?.read(null, 10)
    .map(item => (item.body as unknown as { record: { recordId: string } }).record.recordId);
  const durable = rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all();
  await rig.host.stop();
  expect(durable).toEqual([{ record_id: 'old' }, { record_id: 'new' }]);
  expect(published).toEqual(['new']);
});
