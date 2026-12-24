import { test } from 'bun:test';
import { ferretId } from '../../../../core/ferrets/contract/testing/index.ts';
import { lineWorld } from '../support/line-world.ts';
test('probe crash', async () => {
  const w = await lineWorld({ projectDayUsd: 2 });
  await w.startHelper();
  for (const id of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9']) await w.member(id, 0.01);
  w.open();
  for (let i = 0; i < 3; i += 1) await w.look();
  const lead = w.f.registry.get(w.f.id)!;
  w.f.registry.put({ ...lead, state: 'stopped', cause: { kind: 'terminal_gone' } });
  console.log('PROBE lead after put', JSON.stringify(w.f.registry.get(w.f.id)?.state), JSON.stringify(w.f.registry.get(w.f.id)?.cause));
  const t0 = w.clock.now;
  for (let n = 0; n < 200 && w.line.has(ferretId('kid1')); n += 1) await w.look();
  console.log('PROBE gone after ms', w.clock.now - t0, 'told', JSON.stringify(w.told), 'stops', (await w.w.store.stops()).length, 'words', w.shown.get('kid1'));
});
