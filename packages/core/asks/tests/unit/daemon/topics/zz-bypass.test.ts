/** U3, must 2, the same hole in `fy bypass`: real bypass over the real Asks store. Lay it at packages/core/asks/tests/unit/daemon/topics/. */
import { afterEach, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { AskId } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { bypass } from '../../../../../kernel/host/bypass/bypass.ts';
import { scopedLog } from '../../../../../kernel/host/log.ts';
import { jsonResponse } from '../../../../../kernel/contract/http.ts';
import { call, FERRET, refusal } from '../../../../../kernel/tests/unit/host/bypass/world.ts';

let rig: AsksRig;
afterEach(async () => await rig.dispose());

test('the same refused command run again after words puts its question back to the owner', async () => {
  let clock = Date.parse('2026-12-28T20:00:00.000Z');
  const now = (): Instant => new Date(clock).toISOString() as Instant;
  rig = await asksRig({ now, nowMs: () => clock });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: () => 'unavailable',
  });
  let n = 0;
  const way = bypass({
    asks: () => rig.service().view('kernel') as never,
    ferrets: () => ({ callsignOf: () => 'wren', standingOf: () => 'here', leadOf: () => undefined }) as never,
    dispatch: async () => jsonResponse([]),
    binary: 'fy',
    random: () => `${(++n).toString(16).padStart(6, 'a')}-0000`,
    after: () => () => undefined,
    log: scopedLog(() => {}, 'test'),
  });
  /** The ferret runs its command: refused with a line, and it runs that line. */
  const run = async (): Promise<string> => {
    const request = call('POST', '/v1/projects/alpha/archive', { keep: true }, { 'content-type': 'application/json' });
    const answer = await way.offer(
      { request, key: 'POST /v1/projects/:id/archive', owner: 'Projects' },
      FERRET,
      refusal(),
    );
    const { bypass: code } = JSON.parse(answer.body) as { bypass: string };
    return await way.ask({ code, why: 'The project is finished.' }, FERRET, call('POST', '/v1/bypass'));
  };
  const needsThem = async () => (await rig.service().find('agenda', { in: 'me' })).rows.map(each => each.id);

  console.log('FIRST RUN:', await run());
  const [id] = await needsThem();
  expect(id).toBeDefined();
  clock += 60_000;
  const etag = (await topics.readAgenda(id as AskId, { existing: true }))?.etag;
  await topics.addWords('asks', id as AskId, 'Is the shed list still in it?', { requestId: 'w', by: 'device:phone' }, etag);
  console.log('AFTER WORDS, NEEDS YOU:', JSON.stringify(await needsThem()));
  clock += 60_000;
  console.log('SECOND RUN:', await run());
  const row = await rig.service().show(id as AskId);
  console.log('AFTER IT, NEEDS YOU:', JSON.stringify(await needsThem()), 'waiting', row?.waiting, JSON.stringify(row?.reply));
  expect(await needsThem()).toHaveLength(1);
});
