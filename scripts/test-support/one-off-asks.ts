/** System-test seam: real Asks SQLite and Topics behind the same contract the Vault adapter receives. */
import type { AsksApiV2 } from '../../packages/core/asks/contract/v2/index.ts';
import { TopicsService } from '../../packages/core/asks/daemon/lib/topics/service.ts';
import { asksRig } from '../../packages/core/asks/tests/support/daemon/asks-db-rig.ts';
import { write } from '../../packages/core/asks/tests/support/daemon/find-rig.ts';

export async function oneOffAsksRig() {
  const rig = await asksRig();
  let failAgenda = false;
  const connect = () => {
    const topics = new TopicsService({
      store: rig.store(),
      asks: rig.service(),
      clock: { now: () => new Date().toISOString() },
      publish: { changed: () => undefined },
      activity: ((key: string) =>
        key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] }) as never,
    });
    const create = topics.createAgenda.bind(topics);
    topics.createAgenda = async (...args) => {
      if (failAgenda) throw new Error('agenda write interrupted');
      return await create(...args);
    };
    const view = rig.service().view('vault');
    const asks = {
      raise: view.raise.bind(view),
      close: view.close.bind(view),
      show: view.show.bind(view),
      find: view.find.bind(view),
      oneOff: async input => await topics.oneOff('vault', input),
    } satisfies Pick<AsksApiV2, 'raise' | 'close' | 'show' | 'find' | 'oneOff'>;
    return { asks, topics };
  };
  return {
    rig,
    connect,
    reopen: async (id: string) =>
      await write(rig, [
        {
          sql: "UPDATE asks SET state = 'open', closed_at = NULL, close_reason = NULL, version = version + 1 WHERE id = ?",
          params: [Number(id.slice(1))],
        },
      ]),
    failAgenda: (fail: boolean) => {
      failAgenda = fail;
    },
  };
}
