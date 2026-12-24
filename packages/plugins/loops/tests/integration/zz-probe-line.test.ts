import { test } from 'bun:test';
import { ferretId } from '../../../../core/ferrets/contract/testing/index.ts';
import { lineWorld } from '../support/line-world.ts';
for (const crash of [true, false])
  test('probe crash ' + String(crash), async () => {
    const w = await lineWorld({ projectDayUsd: 2 });
    await w.startHelper();
    for (const id of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9']) await w.member(id, 0.01);
    w.open();
    for (let i = 0; i < 3; i += 1) await w.look();
    if (crash) {
      const lead = w.f.registry.get(w.f.id)!;
      w.f.registry.put({ ...lead, state: 'stopped', cause: { kind: 'terminal_gone' } });
    }
    const t0 = w.clock.now;
    for (let n = 0; n < 400 && w.line.has(ferretId('kid1')); n += 1) await w.look();
    const stops = await w.w.store.stops();
    console.log('PROBE', crash, 'gone after ms', w.clock.now - t0, 'told', JSON.stringify(w.told), 'stops', JSON.stringify(stops.map(x => x.sentence)), 'words', w.shown.get('kid1'));
  });
