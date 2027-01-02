import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { groupByFerret, syncStuckItems } from '../../daemon/lib/stuck-sync.ts';
import type { StuckRow } from '../../daemon/lib/stuck-work.ts';
import { wardenAsks } from '../support/asks.ts';

const row = (key: string, ferret?: string): StuckRow => ({
  key,
  title: `“${key}” waits`,
  name: key,
  line: `${key} is stuck.`,
  since: '2026-07-31T00:00:00.000Z',
  ...(ferret === undefined ? {} : { ferret }),
});

const adaTask = row('task:F1', 'ada');
const adaItem = row('item:a1', 'ada');
const cyTask = row('task:F2', 'cy');
const nobody = row('idle:x');
const all = [adaTask, adaItem, cyTask, nobody];

const there = (ferret: string): boolean => ferret === 'ada' || ferret === 'cy';

/** The Warden's items for one place: a ferret's, or the machine's. */
const itemsOn = async (asks: AsksApiV2, ferret?: string) =>
  ferret === undefined
    ? (await findAll(asks, { in: 'machine', state: ['open'] })).filter(ask => ask.about.kind === 'machine')
    : await findAll(asks, { in: `ferret:${ferret}`, state: ['open'] });

const world = () => {
  const { asks } = wardenAsks();
  const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
  const sync = async (rows: readonly StuckRow[], joined: readonly StuckRow[], alive = there) =>
    await syncStuckItems(rows, joined, {
      there: alive,
      standing: async () => await agenda.stuckFerrets(),
      keep: async (ferret, item, announce) => await agenda.standingStuck(ferret, item, announce),
    });
  /** What an item says of its rows, as the owner reads it. */
  const textOf = async (ferret?: string): Promise<string> => {
    const [ask] = await itemsOn(asks, ferret);
    const full = ask === undefined ? undefined : await asks.show(ask.id);
    return `${full?.title ?? ''}\n${full?.howToResolve ?? ''}\n${full?.why ?? ''}\n${full?.context ?? ''}`;
  };
  return { asks, sync, textOf };
};

describe('rows grouped by the ferret they stand on', () => {
  it('should put each row with its ferret, and every row no ferret can be named for on the machine', () => {
    // Act
    const groups = groupByFerret([...all, row('task:F3', 'gone'), row('task:F4', 'not a key!')], there);

    // Assert
    should([...groups.ferrets].map(([ferret, rows]) => [ferret, rows.map(each => each.key)])).eql([
      ['ada', ['task:F1', 'item:a1']],
      ['cy', ['task:F2']],
    ]);
    should(groups.machine.map(each => each.key)).eql(['idle:x', 'task:F3', 'task:F4']);
  });
});

describe('the "Stuck work" items of several ferrets', () => {
  it('should keep one item for each ferret with only its own rows, and the rest on the machine item', async () => {
    // Arrange
    const { asks, sync, textOf } = world();

    // Act
    await sync(all, all);

    // Assert
    should(await itemsOn(asks, 'ada')).have.length(1);
    should(await itemsOn(asks, 'cy')).have.length(1);
    should(await itemsOn(asks)).have.length(1);
    const ada = await textOf('ada');
    should(ada).containEql('task:F1 is stuck.');
    should(ada).containEql('item:a1 is stuck.');
    should(ada).not.containEql('task:F2');
    should(ada).not.containEql('idle:x');
    const cy = await textOf('cy');
    should(cy).containEql('task:F2 is stuck.');
    should(cy).not.containEql('task:F1');
    const machine = await textOf();
    should(machine).containEql('idle:x is stuck.');
    should(machine).not.containEql('task:F');
  });

  it('should close the item of a ferret that has no rows left, and the machine item when it has none', async () => {
    // Arrange
    const { asks, sync } = world();
    await sync(all, all);

    // Act
    await sync([cyTask], []);

    // Assert
    should(await itemsOn(asks, 'ada')).be.empty();
    should(await itemsOn(asks, 'cy')).have.length(1);
    should(await itemsOn(asks)).be.empty();
  });

  it('should close the item of a ferret that is gone for good, and list its rows on the machine item', async () => {
    // Arrange
    const { asks, sync, textOf } = world();
    await sync([adaTask], [adaTask]);

    // Act: ada is gone, and its row can name nobody
    await sync([adaTask], [], ferret => ferret === 'cy');

    // Assert
    should(await itemsOn(asks, 'ada')).be.empty();
    should(await textOf()).containEql('task:F1 is stuck.');
  });

  it('should not raise a ferret’s item again after the owner closed it, unless a row of that ferret joined', async () => {
    // Arrange
    const { asks, sync } = world();
    await sync(all, all);
    const [ada] = await itemsOn(asks, 'ada');
    const [cy] = await itemsOn(asks, 'cy');
    await asks.close(ada!.id, { reason: 'dismissed' }, { requestId: 'owner-close-ada' });
    await asks.close(cy!.id, { reason: 'dismissed' }, { requestId: 'owner-close-cy' });

    // Act: nothing joined, then a row of cy joined (and a row of nobody, which is no news for ada)
    await sync(all, []);
    const quiet = [await itemsOn(asks, 'ada'), await itemsOn(asks, 'cy')];
    await sync([...all, row('task:F5', 'cy')], [row('task:F5', 'cy'), nobody]);

    // Assert
    should(quiet.flat()).be.empty();
    should(await itemsOn(asks, 'ada')).be.empty();
    should(await itemsOn(asks, 'cy')).have.length(1);
  });

  it('should try every item and say the first refusal afterwards', async () => {
    // Arrange
    const tried: (string | undefined)[] = [];

    // Act
    const result = syncStuckItems(all, all, {
      there,
      standing: async () => [],
      keep: async ferret => {
        tried.push(ferret);
        if (ferret === 'ada') throw new Error('the board is full');
      },
    });

    // Assert
    await should(result).be.rejectedWith('the board is full');
    should(tried).eql([undefined, 'ada', 'cy']);
  });
});
