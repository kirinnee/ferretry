import { describe, expect, test } from 'bun:test';
import type { AskFull } from '@ferretry/core-asks/contract/v2';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { WAITS } from '../../../contract/index.ts';
import { StateWaitsStore } from '../../../daemon/adapters/state-stores.ts';
import { boardWaits } from '../../../daemon/adapters/wait-sources.ts';
import { ItemWaits } from '../../../daemon/lib/waits.ts';

/** A wait over the agenda's own state folder: the computer is stopped and started while an item waits, and nothing is lost by it. */
const START = '2027-03-01T17:00:00.000Z';
const LAST = '2027-03-08T17:00:00.000Z';

function computer(
  folder = new MemoryStateFolder(),
  stage = { is: 'building' },
  item = { until: undefined as string | undefined },
) {
  const back: string[] = [];
  const store = new StateWaitsStore(folder.port([WAITS]));
  const waits = new ItemWaits({
    store,
    sources: [
      boardWaits(() => ({
        card: async id => ({
          id,
          title: 'Water the garden',
          dropped: null,
          work: { stage: stage.is },
          links: { prs: [] },
        }),
      })),
    ],
    show: async id =>
      ({
        id,
        type: 'agenda',
        state: 'open',
        about: { kind: 'task', ref: 'F12' },
        ...(item.until === undefined ? {} : { snoozedUntil: item.until }),
      }) as unknown as AskFull,
    bringBack: async ask => {
      back.push(ask.id);
      item.until = undefined;
    },
    now: () => START,
    warn: () => undefined,
  });
  return { folder, stage, item, waits, store, back };
}

describe('an item that waits while the computer is off', () => {
  test('its task is done in the meantime: the started computer brings it back, once, and still says why after one more start', async () => {
    const before = computer();
    await before.waits.put('A1', { kind: 'task-done', ref: 'F12' }, LAST, []);
    before.item.until = LAST;
    await before.waits.look();
    before.stage.is = 'done';

    const after = computer(before.folder, before.stage, before.item);
    expect((await after.waits.list()).waits.map(each => each.on.words)).toEqual(['“Water the garden” is done']);
    await after.waits.look();
    await after.waits.look();
    expect(after.back).toEqual(['A1']);

    const again = computer(before.folder, before.stage, before.item);
    await again.waits.look();
    expect(again.back).toEqual([]);
    expect(await again.waits.list()).toMatchObject({
      waits: [],
      backs: [{ ask: 'A1', said: 'Back: “Water the garden” is done.' }],
    });
  });

  test('stopped in the middle of a write, the wait stands as it was', async () => {
    const before = computer();
    await before.waits.put('A1', { kind: 'task-done', ref: 'F12' }, LAST, []);
    before.item.until = LAST;
    before.stage.is = 'done';
    before.folder.armCrash();
    await before.waits.look();
    before.folder.revive();

    const after = computer(before.folder, before.stage, before.item);
    await after.waits.look();
    expect(after.back).toEqual(['A1']);
    expect((await after.waits.list()).waits).toEqual([]);
  });
});
