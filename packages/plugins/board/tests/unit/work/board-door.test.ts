import { describe, it } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { BOARD_KINDS, boardDoor } from '../../../daemon/board-door.ts';
import type { RoadEnd, RoadWord } from '../../../daemon/lib/work/one-road.ts';

const item = { agenda: { title: 'x' }, urgency: 1 } as never;
const word = (key: string): RoadWord => ({
  ...{ task: 'F1' as never, key, since: '2026-10-30T10:00:00.000Z', ferret: 'nova', what: 'x', line: 'x' },
  leadLine: async () => 'x',
  settled: async () => false,
  leave: async () => undefined,
});
const world = (ends: readonly RoadEnd[] = ['left']) => {
  const raised: unknown[][] = [];
  let step = 0;
  const door = boardDoor({
    asks: { raiseAgenda: async (...call: unknown[]) => void raised.push(call) } as never,
    above: async ferret => {
      if (ferret === 'unread') throw new Error('not all ferrets are read');
      return ferret === 'nova' ? ['lumen'] : [];
    },
    road: {
      look: async words => {
        const end = ends[Math.min(step, ends.length - 1)] ?? 'left';
        step += 1;
        return new Map(words.map(each => [each.key, end]));
      },
      begun: async () => true,
    },
  });
  return { door, raised, steps: () => step };
};

describe('the one door between the Board and the agenda', () => {
  it('should be the only place of the Board that can raise anything', async () => {
    const root = join(import.meta.dir, '../../../daemon');
    const files = (readdirSync(root, { recursive: true }) as string[]).filter(path => path.endsWith('.ts'));
    should(files.length).be.above(100);
    const raising: string[] = [];
    for (const path of files)
      if (/\braiseAgenda\b|\braiseRequest\b|\boneOff\b|\basks\??\.(?:raise|notify)\(/u.test(await Bun.file(join(root, path)).text()))
        raising.push(path);
    // The design's own port is called asks too, and ends at this door.
    should(raising.toSorted()).eql(['board-door.ts', 'lib/work/design-service.ts']);
  });

  it('should raise the one question about money as it is, on nobody’s behalf', async () => {
    const { door, raised } = world();
    await door.raise('day-limit', { entry: 'day-limit:2026-10-30:n1', item });
    should(raised).eql([
      [item, { requestId: (raised[0]?.[1] as { requestId: string }).requestId, raiseKey: 'board.day-limit:2026-10-30:n1' }, undefined],
    ]);
    should(Object.entries(BOARD_KINDS).flatMap(([kind, way]) => (way === 'money' ? [kind] : []))).eql(['day-limit']);
  });

  it('should let a question for a yes be seen on an item only, whoever leads the task, a person too', async () => {
    const { door, raised } = world();
    for (const ferret of ['nova', 'unread', 'device:phone', undefined])
      await door.raise('spec', { entry: `spec:F1:v1`, item, ferret });
    should(raised.map(call => call[1])).containDeep([
      { onItemOnly: true, alsoOn: ['lumen'] },
      { onItemOnly: true },
      { onItemOnly: true },
      { onItemOnly: true },
    ]);
    should(raised.map(call => call[2])).eql(['nova', 'unread', 'device:phone', 'nobody']);
    // The same entry is the same request: a retry is no second question.
    should(new Set(raised.map(call => (call[1] as { requestId: string }).requestId)).size).equal(1);
  });

  it('should refuse a key of another kind, and say so where there is no agenda', async () => {
    const { door } = world();
    await should(door.raise('spec', { entry: 'result:F1:1', item, ferret: 'nova' })).be.rejectedWith(/no key of the Board's spec/u);
    await should(door.look('result', [word('said:F1:a1')])).be.rejectedWith(/no key/u);
    const none = boardDoor({ asks: {}, above: async () => [], road: {} as never });
    await should(none.raise('day-limit', { entry: 'day-limit:x', item })).be.rejectedWith(/no agenda/u);
  });

  it('should go to the end of the road with words that are only to be read, and give them back when nobody has them', async () => {
    const through = world(['waiting', 'waiting', 'settled']);
    await through.door.hand('said', word('said:F1:a1'));
    should(through.steps()).equal(3);
    await should(world(['waiting']).door.hand('said', word('said:F1:a1'))).be.rejectedWith(/could not be handed on yet/u);
    should(await through.door.begun({ task: 'F1' as never, what: 'x', since: '' })).be.true();
  });
});
